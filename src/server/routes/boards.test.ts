import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { WatchedBoardItem } from '../../shared/matches.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { match, setting, watchedBoard } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { JOB, registerJobs } from '../schedule/jobs.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 11, 12);

const json = (body: unknown) =>
	new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const ashbyFeed = {
	jobs: [
		{
			id: 'a1',
			title: 'Staff Software Engineer',
			location: 'Remote',
			isRemote: true,
			workplaceType: 'Remote',
			publishedAt: '2026-10-05T10:00:00.000+00:00',
			jobUrl: 'https://jobs.ashbyhq.com/linear/a1',
			descriptionPlain: 'Build things.',
			isListed: true,
		},
	],
};

async function setup(boardFetch: (url: string) => Promise<Response | number>) {
	const db = tempDb();
	db.insert(setting)
		.values({
			key: 'google',
			value: JSON.stringify({ targetTitles: ['Staff Software Engineer'] }),
			updatedAt: NOW,
		})
		.run();
	await createUser(db, 'casey', 'correct-horse-battery');
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		boardFetch: (async (url: string) => {
			const r = await boardFetch(url);
			return typeof r === 'number' ? new Response('x', { status: r }) : r;
		}) as unknown as typeof fetch,
	};
	const app = createApp(deps);
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	return { db, send, deps };
}

describe('/api/boards', () => {
	it('adds a board from its link and stores its matches', async () => {
		const { db, send } = await setup(async () => json(ashbyFeed));
		const res = await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear/abc' });
		expect(res.status).toBe(201);
		const b = (await res.json()) as WatchedBoardItem;
		expect(b).toMatchObject({ kind: 'ashby', slug: 'linear', company: 'Linear', openRoles: 1 });
		expect(db.select().from(match).all()).toHaveLength(1);
		const list = (await (await send('GET', '/api/boards')).json()) as {
			boards: WatchedBoardItem[];
		};
		expect(list.boards.map((x) => x.slug)).toEqual(['linear']);
		const renamed = await send('PATCH', `/api/boards/${b.id}`, { company: 'Linear App' });
		expect(((await renamed.json()) as WatchedBoardItem).company).toBe('Linear App');
		expect((await send('PATCH', `/api/boards/${b.id}`, { company: '' })).status).toBe(400);
		expect((await send('PATCH', '/api/boards/999', { company: 'X' })).status).toBe(404);
	});

	it('names a Greenhouse board from its record, falling back to the slug', async () => {
		const { send } = await setup(async (url) =>
			url.endsWith('/boards/acme-co')
				? json({ name: 'Acme Co.' })
				: url.includes('/jobs')
					? json({ jobs: [] })
					: 500,
		);
		const a = await send('POST', '/api/boards', { url: 'boards.greenhouse.io/acme-co' });
		expect(((await a.json()) as WatchedBoardItem).company).toBe('Acme Co.');
		const b = await send('POST', '/api/boards', { url: 'boards.greenhouse.io/other-one' });
		expect(((await b.json()) as WatchedBoardItem).company).toBe('Other One');
	});

	it('answers a careers page with the fallback copy', async () => {
		const { send } = await setup(async () => json(ashbyFeed));
		const res = await send('POST', '/api/boards', { url: 'vercel.com/careers' });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: 'not_a_board',
			message: 'Paste the Greenhouse, Lever or Ashby link instead',
		});
	});

	it('refuses the same board twice', async () => {
		const { send } = await setup(async () => json(ashbyFeed));
		await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear' });
		const res = await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear/x' });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'exists' });
	});

	it('a failing feed is 422 and stores nothing', async () => {
		const { db, send } = await setup(async () => 404);
		const res = await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear' });
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({ error: 'unreadable', code: 'http_404' });
		expect(db.select().from(watchedBoard).all()).toEqual([]);
	});

	it('delete removes new matches and keeps later ones', async () => {
		const feed = {
			jobs: [
				...ashbyFeed.jobs,
				{ ...ashbyFeed.jobs[0], id: 'a2', jobUrl: 'https://jobs.ashbyhq.com/linear/a2' },
			],
		};
		const { db, send } = await setup(async () => json(feed));
		const b = (await (
			await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear' })
		).json()) as WatchedBoardItem;
		expect(db.select().from(match).all()).toHaveLength(2);
		db.update(match).set({ state: 'later' }).where(eq(match.boardId, 'a1')).run();
		expect((await send('DELETE', `/api/boards/${b.id}`)).status).toBe(200);
		const left = db.select().from(match).all();
		expect(left).toHaveLength(1);
		expect(left[0]).toMatchObject({ state: 'later', watchedBoardId: null });
		expect((await send('DELETE', `/api/boards/${b.id}`)).status).toBe(404);
	});

	it('a second check while one runs is 409 busy', async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let hold = false;
		const { db, send } = await setup(async () => {
			if (hold) await gate;
			return json(ashbyFeed);
		});
		await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear' });
		hold = true;
		const first = send('POST', '/api/boards/check');
		await new Promise((r) => setTimeout(r, 20));
		const second = await send('POST', '/api/boards/check');
		expect(second.status).toBe(409);
		expect(await second.json()).toEqual({ error: 'busy' });
		release();
		const done = await first;
		expect(done.status).toBe(200);
		expect(await done.json()).toMatchObject({ boards: 1 });
		expect(db.select().from(watchedBoard).all()).toHaveLength(1);
	});

	it('the boards job skips while paused, and Check now is 409 matches_paused', async () => {
		let fetched = 0;
		const { db, send, deps } = await setup(async () => {
			fetched++;
			return json(ashbyFeed);
		});
		await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear' });
		db.delete(match).run();
		fetched = 0;
		expect((await send('PUT', '/api/settings', { matches: { paused: true } })).status).toBe(200);
		const boards = registerJobs(deps).find((j) => j.name === JOB.boards);
		expect(await boards?.run()).toEqual({ skipped: 1 });
		const res = await send('POST', '/api/boards/check');
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'matches_paused' });
		expect(fetched).toBe(0);
		expect(db.select().from(match).all()).toEqual([]);
	});

	it('adding a board while paused stores it (201) and adds no matches', async () => {
		const { db, send } = await setup(async () => json(ashbyFeed));
		expect((await send('PUT', '/api/settings', { matches: { paused: true } })).status).toBe(200);
		const res = await send('POST', '/api/boards', { url: 'https://jobs.ashbyhq.com/linear' });
		expect(res.status).toBe(201);
		expect(await res.json()).toMatchObject({ kind: 'ashby', slug: 'linear', company: 'Linear' });
		expect(db.select().from(watchedBoard).all()).toHaveLength(1);
		expect(db.select().from(match).all()).toEqual([]);
	});
});
