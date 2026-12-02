import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	type Facet,
	type MatchesResponse,
	type MatchItem,
	REVIEW_MAX_CHIPS,
	type ReviewResponse,
} from '../../shared/matches.js';
import { storePostings } from '../alerts/matches.js';
import { encodeCursor } from '../alerts/review.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { application, dolActivity, mailMessage, match } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { pipelineOf } from '../jobs/paste.js';
import { createJob, setStatus, statusByRole } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 9, 12);

const extracted = {
	title: 'Staff Engineer',
	company: 'Acme',
	mustHaves: ['React'],
	niceToHaves: [],
};
const page = `<html><body><p>${'Join Acme as a Staff Engineer. '.repeat(20)}</p></body></html>`;

async function setup(extra: Partial<Deps> = {}) {
	const db = tempDb();
	enableDol(db);
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	const prompts: string[] = [];
	const fetched: string[] = [];
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate: async (a) => {
			prompts.push(a.prompt);
			return { output: extracted, inputTokens: 1, outputTokens: 1 };
		},
		fetch: async (url) => {
			fetched.push(url);
			return {
				ok: true,
				url,
				status: 200,
				contentType: 'text/html',
				bytes: new TextEncoder().encode(page),
			};
		},
		...extra,
	});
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
	const mailId = db
		.insert(mailMessage)
		.values({
			gmailId: 'g1',
			threadId: 't',
			kind: 'alert',
			fromEmail: 'jobalerts-noreply@linkedin.com',
			date: NOW,
			state: 'done',
			createdAt: NOW,
		})
		.returning()
		.get().id;
	return { db, send, mailId, prompts, fetched };
}

const posting = (title: string, boardId: string, company = 'Acme') => ({
	title,
	company,
	location: 'Remote',
	url: `https://www.linkedin.com/jobs/view/${boardId}`,
	boardId,
	source: 'linkedin' as const,
});

describe('/api/matches', () => {
	it('decided_at is set on dismiss and save, cleared on later and undo', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '1')], mailId, NOW);
		const id = db.select().from(match).get()?.id ?? 0;
		const decided = () => db.select().from(match).where(eq(match.id, id)).get()?.decidedAt;
		expect(decided()).toBeNull();
		await send('POST', `/api/matches/${id}/dismiss`);
		expect(decided()).toBe(NOW);
		await send('POST', `/api/matches/${id}/new`);
		expect(decided()).toBeNull();
		const made = createJob(
			db,
			{ title: 'Chef', company: 'Acme', sourceUrl: 'https://www.linkedin.com/jobs/view/1' },
			NOW,
		);
		const saved = await send('POST', `/api/matches/${id}/saved`, { jobId: made.id });
		expect(saved.status).toBe(200);
		expect(decided()).toBe(NOW);
		db.update(match).set({ state: 'dismissed' }).where(eq(match.id, id)).run();
		await send('POST', `/api/matches/${id}/later`);
		expect(decided()).toBeNull();
	});

	it("tally counts today's saves and dismissals in the DOL time zone", async () => {
		const clock = { now: Date.UTC(2026, 10, 10, 12) };
		const { db, send, mailId } = await setup({ now: () => clock.now });
		await send('PUT', '/api/settings', { dol: { timeZone: 'America/New_York' } });
		enableDol(db);
		storePostings(
			db,
			[posting('A', '1'), posting('B', '2'), posting('C', '3'), posting('D', '4')],
			mailId,
			NOW,
		);
		const ids = db
			.select()
			.from(match)
			.all()
			.map((m) => m.id);
		// Nov 10 is EST (UTC-5): 23:59 local on the 9th, 00:01 on the 10th.
		const at = (h: number, m: number, d: number) => Date.UTC(2026, 10, d, h, m);
		clock.now = at(4, 59, 10);
		await send('POST', `/api/matches/${ids[0]}/dismiss`);
		clock.now = at(5, 1, 10);
		await send('POST', `/api/matches/${ids[1]}/dismiss`);
		db.update(match)
			.set({ state: 'saved', decidedAt: at(6, 0, 10) })
			.where(eq(match.id, ids[2] ?? 0))
			.run();
		// Decided before the migration: dismissed with no decision time.
		db.update(match)
			.set({ state: 'dismissed' })
			.where(eq(match.id, ids[3] ?? 0))
			.run();
		clock.now = at(12, 0, 10);
		const res = await send('GET', '/api/matches/tally');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ saved: 1, dismissed: 1 });
	});

	it('with DOL tracking off, dismissing a match suggests nothing', async () => {
		const { db, send, mailId } = await setup();
		enableDol(db, false);
		storePostings(db, [posting('A', '1')], mailId, NOW);
		const id = db.select().from(match).get()?.id ?? 0;
		expect((await send('POST', `/api/matches/${id}/dismiss`)).status).toBe(200);
		expect(db.select().from(dolActivity).all()).toEqual([]);
	});

	it('reviewing matches suggests one "Searched for jobs" DOL entry a day, in step with the decisions', async () => {
		const clock = { now: Date.UTC(2026, 10, 10, 15) };
		const { db, send, mailId } = await setup({ now: () => clock.now });
		await send('PUT', '/api/settings', { dol: { timeZone: 'America/New_York' } });
		enableDol(db);
		storePostings(db, [posting('A', '1'), posting('B', '2'), posting('C', '3')], mailId, NOW);
		const ids = db
			.select()
			.from(match)
			.all()
			.map((m) => m.id);
		const reviews = () =>
			db
				.select()
				.from(dolActivity)
				.all()
				.filter((r) => r.origin === 'review');

		await send('POST', `/api/matches/${ids[0]}/dismiss`);
		expect(reviews()).toMatchObject([
			{
				type: 'other',
				state: 'suggested',
				section: 'job_search',
				date: '2026-11-10',
				activity:
					'Searched job alerts and company job boards for leads in landfallhq: reviewed 1 job match, none a fit to apply to',
			},
		]);
		await send('POST', `/api/matches/${ids[1]}/dismiss`);
		expect(reviews()).toHaveLength(1);
		expect(reviews()[0]?.activity).toContain('reviewed 2 job matches, none a fit');

		// Undo puts it back to one; undoing both removes the suggestion.
		await send('POST', `/api/matches/${ids[1]}/new`);
		expect(reviews()[0]?.activity).toContain('reviewed 1 job match,');
		await send('POST', `/api/matches/${ids[0]}/new`);
		expect(reviews()).toEqual([]);

		// Marked not applicable: that day gets no new one.
		await send('POST', `/api/matches/${ids[0]}/dismiss`);
		const id = reviews()[0]?.id;
		expect((await send('POST', `/api/dol/${id}/dismiss`)).status).toBe(204);
		await send('POST', `/api/matches/${ids[1]}/dismiss`);
		expect(reviews()).toEqual([]);

		// The next day is a new day; once logged, more decisions leave the record alone.
		clock.now = Date.UTC(2026, 10, 11, 15);
		await send('POST', `/api/matches/${ids[2]}/dismiss`);
		const next = reviews();
		expect(next).toMatchObject([{ date: '2026-11-11', state: 'suggested' }]);
		expect((await send('POST', `/api/dol/${next[0]?.id}/confirm`)).status).toBe(200);
		await send('POST', `/api/matches/${ids[2]}/new`);
		expect(reviews()).toMatchObject([
			{
				date: '2026-11-11',
				state: 'logged',
				activity: expect.stringContaining('reviewed 1 job match,'),
			},
		]);
	});

	it('lists new matches by quick fit, with the pipeline job they duplicate', async () => {
		const { db, send, mailId } = await setup();
		const dup = createJob(
			db,
			{ title: 'Staff Engineer', company: 'Acme', location: 'Remote' },
			NOW,
		);
		db.insert(application).values({ jobId: dup.id, date: '2026-10-14', createdAt: NOW }).run();
		setStatus(db, dup.id, statusByRole(db, 'applied').id, 'applied', NOW);
		storePostings(
			db,
			[posting('Chef', '1', 'Other Co'), posting('Staff Engineer', '2')],
			mailId,
			NOW,
		);
		const res = await send('GET', '/api/matches?state=new&limit=10');
		expect(res.status).toBe(200);
		const { matches } = (await res.json()) as { matches: MatchItem[] };
		expect(matches.map((m) => m.title)).toEqual(['Staff Engineer', 'Chef']);
		expect(matches[0]?.duplicate).toEqual({
			jobId: dup.id,
			status: statusByRole(db, 'applied').label,
			date: '2026-10-14',
		});
		expect(matches[1]?.duplicate).toBeNull();
		expect(matches[0]).not.toHaveProperty('key');

		const one = (await (await send('GET', '/api/matches?limit=1')).json()) as {
			matches: MatchItem[];
		};
		expect(one.matches).toHaveLength(1);
		expect((await send('GET', '/api/matches?state=bogus')).status).toBe(400);
	});

	it('dismiss keeps the row, so the match never comes back', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '1')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		const res = await send('POST', `/api/matches/${id}/dismiss`);
		expect(res.status).toBe(200);
		expect(((await res.json()) as MatchItem).state).toBe('dismissed');
		const list = (await (await send('GET', '/api/matches')).json()) as { matches: MatchItem[] };
		expect(list.matches).toEqual([]);
		const dismissed = (await (await send('GET', '/api/matches?state=dismissed')).json()) as {
			matches: MatchItem[];
		};
		expect(dismissed.matches).toHaveLength(1);
		expect((await send('POST', '/api/matches/999/dismiss')).status).toBe(404);
		expect((await send('POST', '/api/matches/x/dismiss')).status).toBe(404);
	});

	it('says which matches came in today, with the daily list size and how long they are kept', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Old Role', '1')], mailId, NOW - 3 * 86_400_000);
		storePostings(db, [posting('New Role', '2')], mailId, NOW);
		const body = (await (await send('GET', '/api/matches')).json()) as {
			matches: MatchItem[];
			today: string;
			topMatches: number;
			keepDays: number;
		};
		expect(body.today).toBe('2026-11-09');
		expect(body.topMatches).toBe(15);
		expect(body.keepDays).toBe(30);
		expect(body.matches.map((m) => [m.title, m.seenOn])).toEqual([
			['New Role', '2026-11-09'],
			['Old Role', '2026-11-06'],
		]);
	});

	it('dates a duplicate by when its current status was set', async () => {
		const { db, send, mailId } = await setup();
		const created = Date.UTC(2026, 9, 1, 15);
		const dup = createJob(
			db,
			{ title: 'Staff Engineer', company: 'Acme', location: 'Remote' },
			created,
		);
		storePostings(db, [posting('Staff Engineer', '2')], mailId, NOW);
		const date = async () =>
			((await (await send('GET', '/api/matches')).json()) as { matches: MatchItem[] }).matches[0]
				?.duplicate?.date;
		// Never moved: the day it was saved.
		expect(await date()).toBe('2026-10-01');
		// Applied with no application row: the day the status was set.
		setStatus(db, dup.id, statusByRole(db, 'applied').id, 'manual', Date.UTC(2026, 10, 2, 15));
		expect(await date()).toBe('2026-11-02');
	});
});

describe('POST /api/matches/:id/save', () => {
	it('answers 409 with the pipeline job when the posting is a duplicate, without reading it', async () => {
		const { db, send, mailId, prompts, fetched } = await setup();
		const dup = createJob(
			db,
			{ title: 'Staff Engineer', company: 'Acme', location: 'Remote' },
			NOW,
		);
		storePostings(db, [posting('Staff Engineer', '2')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		const res = await send('POST', `/api/matches/${id}/save`, {});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({
			error: 'conflict',
			duplicates: [
				{
					id: dup.id,
					title: 'Staff Engineer',
					company: 'Acme',
					status: expect.any(String),
					date: '2026-11-09',
				},
			],
		});
		expect(fetched).toEqual([]);
		expect(prompts).toEqual([]);
	});

	it('reads the posting into a draft when forced, or when there is no duplicate', async () => {
		const { db, send, mailId, fetched } = await setup();
		createJob(db, { title: 'Staff Engineer', company: 'Acme', location: 'Remote' }, NOW);
		storePostings(db, [posting('Staff Engineer', '2'), posting('Chef', '3', 'Other')], mailId, NOW);
		const [dupId, freshId] = db
			.select()
			.from(match)
			.all()
			.map((m) => m.id);
		const forced = await send('POST', `/api/matches/${dupId}/save`, { force: true });
		expect(forced.status).toBe(200);
		const body = await forced.json();
		expect(body).toMatchObject({
			matchId: dupId,
			needText: false,
			sourceUrl: 'https://www.linkedin.com/jobs/view/2',
			draft: {
				title: 'Staff Engineer',
				company: 'Acme',
				sourceUrl: 'https://www.linkedin.com/jobs/view/2',
			},
		});
		const fresh = await send('POST', `/api/matches/${freshId}/save`, {});
		expect(fresh.status).toBe(200);
		expect(fetched).toEqual([
			'https://www.linkedin.com/jobs/view/2',
			'https://www.linkedin.com/jobs/view/3',
		]);
		// Reading saves nothing: the match stays new until the job is saved.
		expect(
			db
				.select()
				.from(match)
				.all()
				.map((m) => m.state),
		).toEqual(['new', 'new']);
	});

	it('asks for the text when the page cannot be read', async () => {
		const { db, send, mailId } = await setup({
			fetch: async (url) => ({
				ok: false,
				url,
				status: 403,
				contentType: 'text/html',
				bytes: new Uint8Array(),
			}),
		});
		storePostings(db, [posting('Chef', '3', 'Other')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		const res = await send('POST', `/api/matches/${id}/save`, {});
		expect(await res.json()).toEqual({
			matchId: id,
			needText: true,
			sourceUrl: 'https://www.linkedin.com/jobs/view/3',
		});
	});

	it('404s an unknown match and 400s a bad body', async () => {
		const { db, send, mailId } = await setup();
		expect((await send('POST', '/api/matches/999/save', {})).status).toBe(404);
		storePostings(db, [posting('Chef', '3', 'Other')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		expect((await send('POST', `/api/matches/${id}/save`, { force: 'yes' })).status).toBe(400);
	});
});

describe('POST /api/matches/:id/saved', () => {
	it('marks the match saved with the job made from it', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '3', 'Other')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		const made = createJob(
			db,
			{
				title: 'Chef',
				company: 'Other',
				sourceUrl: 'https://www.linkedin.com/jobs/view/3/?utm_source=x',
			},
			NOW,
		);
		const res = await send('POST', `/api/matches/${id}/saved`, { jobId: made.id });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ id, state: 'saved', jobId: made.id });
		const list = (await (await send('GET', '/api/matches')).json()) as { matches: MatchItem[] };
		expect(list.matches).toEqual([]);
		expect((await send('POST', `/api/matches/${id}/saved`, { jobId: 999 })).status).toBe(400);
		expect((await send('POST', `/api/matches/${id}/saved`, {})).status).toBe(400);
		expect((await send('POST', '/api/matches/999/saved', { jobId: made.id })).status).toBe(404);
	});

	it('only a new match can be marked saved, and only by the job made from its posting', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '3', 'Other'), posting('Cook', '4', 'Other')], mailId, NOW);
		const [chefId, cookId] = db
			.select()
			.from(match)
			.all()
			.map((m) => m.id);
		const chef = createJob(
			db,
			{ title: 'Chef', company: 'Other', sourceUrl: 'https://www.linkedin.com/jobs/view/3' },
			NOW,
		);
		const again = createJob(
			db,
			{ title: 'Chef 2', company: 'Other', sourceUrl: 'https://www.linkedin.com/jobs/view/3' },
			NOW,
		);
		const cook = createJob(
			db,
			{ title: 'Cook', company: 'Other', sourceUrl: 'https://www.linkedin.com/jobs/view/4' },
			NOW,
		);
		const elsewhere = createJob(
			db,
			{ title: 'Chef', company: 'Other', sourceUrl: 'https://other.test/jobs/3' },
			NOW,
		);
		const stateOf = (id: number | undefined) =>
			db
				.select()
				.from(match)
				.all()
				.find((m) => m.id === id);

		// A job from another posting: refused, the match stays new.
		expect(
			(await send('POST', `/api/matches/${chefId}/saved`, { jobId: elsewhere.id })).status,
		).toBe(400);
		expect(stateOf(chefId)).toMatchObject({ state: 'new', jobId: null });

		expect((await send('POST', `/api/matches/${chefId}/saved`, { jobId: chef.id })).status).toBe(
			200,
		);
		// A second call doesn't move it to another job.
		const second = await send('POST', `/api/matches/${chefId}/saved`, { jobId: again.id });
		expect(second.status).toBe(409);
		expect(await second.json()).toEqual({ error: 'conflict' });
		expect(stateOf(chefId)).toMatchObject({ state: 'saved', jobId: chef.id });

		// A dismissed match stays dismissed.
		await send('POST', `/api/matches/${cookId}/dismiss`);
		expect((await send('POST', `/api/matches/${cookId}/saved`, { jobId: cook.id })).status).toBe(
			409,
		);
		expect(stateOf(cookId)).toMatchObject({ state: 'dismissed', jobId: null });
	});
});

describe('Look at later', () => {
	it('sorts outside-of-area matches last, whatever their fit', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '1'), posting('Staff Engineer', '2')], mailId, NOW);
		db.update(match).set({ quickFit: 90, outside: true }).where(eq(match.boardId, '1')).run();
		db.update(match).set({ quickFit: 50, outside: false }).where(eq(match.boardId, '2')).run();
		const list = (await (await send('GET', '/api/matches')).json()) as { matches: MatchItem[] };
		expect(list.matches.map((m) => m.boardId)).toEqual(['2', '1']);
	});

	it('later moves a new match, and new undoes later and dismissed', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '1')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		const later = await send('POST', `/api/matches/${id}/later`);
		expect(((await later.json()) as MatchItem).state).toBe('later');
		const listed = (await (await send('GET', '/api/matches?state=later')).json()) as {
			matches: MatchItem[];
		};
		expect(listed.matches).toHaveLength(1);
		expect((await send('POST', `/api/matches/${id}/later`)).status).toBe(409);
		expect(((await (await send('POST', `/api/matches/${id}/new`)).json()) as MatchItem).state).toBe(
			'new',
		);
		expect((await send('POST', `/api/matches/${id}/new`)).status).toBe(409);
		await send('POST', `/api/matches/${id}/dismiss`);
		expect(((await (await send('POST', `/api/matches/${id}/new`)).json()) as MatchItem).state).toBe(
			'new',
		);
		await send('POST', `/api/matches/${id}/later`);
		expect(
			((await (await send('POST', `/api/matches/${id}/dismiss`)).json()) as MatchItem).state,
		).toBe('dismissed');
		expect((await send('POST', '/api/matches/999/later')).status).toBe(404);
	});

	it('later moves a dismissed match back, but not a saved one', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '3', 'Other')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		await send('POST', `/api/matches/${id}/dismiss`);
		const res = await send('POST', `/api/matches/${id}/later`);
		expect(((await res.json()) as MatchItem).state).toBe('later');
		const made = createJob(
			db,
			{ title: 'Chef', company: 'Other', sourceUrl: 'https://www.linkedin.com/jobs/view/3' },
			NOW,
		);
		await send('POST', `/api/matches/${id}/saved`, { jobId: made.id });
		expect((await send('POST', `/api/matches/${id}/later`)).status).toBe(409);
	});

	it('reads the feed description, never the page', async () => {
		const { db, send, mailId, prompts, fetched } = await setup();
		storePostings(db, [posting('Chef', '3', 'Other')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		db.update(match)
			.set({ description: 'Feed text about the role. '.repeat(10) })
			.where(eq(match.id, id as number))
			.run();
		const res = await send('POST', `/api/matches/${id}/save`, {});
		expect(res.status).toBe(200);
		expect(fetched).toEqual([]);
		expect(prompts.join('')).toContain('Feed text about the role.');
	});

	it('a board match with no description asks for text and never fetches the page', async () => {
		const { db, send, mailId, fetched } = await setup();
		storePostings(db, [posting('Chef', '3', 'Other')], mailId, NOW);
		const id = db.select().from(match).get()?.id as number;
		db.update(match).set({ source: 'greenhouse', description: '' }).where(eq(match.id, id)).run();
		const res = await send('POST', `/api/matches/${id}/save`, {});
		expect(await res.json()).toEqual({
			matchId: id,
			needText: true,
			sourceUrl: 'https://www.linkedin.com/jobs/view/3',
		});
		expect(fetched).toEqual([]);
	});

	it('saving from Look at later works', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '3', 'Other')], mailId, NOW);
		const id = db.select().from(match).get()?.id;
		const made = createJob(
			db,
			{ title: 'Chef', company: 'Other', sourceUrl: 'https://www.linkedin.com/jobs/view/3' },
			NOW,
		);
		await send('POST', `/api/matches/${id}/later`);
		const res = await send('POST', `/api/matches/${id}/saved`, { jobId: made.id });
		expect(res.status).toBe(200);
		expect(((await res.json()) as MatchItem).state).toBe('saved');
	});
});

describe('pipelineOf', () => {
	it('returns one entry per job, even when an id repeats, from one set of moves', () => {
		const db = tempDb();
		const a = createJob(db, { title: 'Chef', company: 'Other' }, NOW);
		const b = createJob(db, { title: 'Cook', company: 'Other' }, NOW);
		setStatus(db, a.id, statusByRole(db, 'applied').id, 'applied', NOW);
		db.insert(application).values({ jobId: a.id, date: '2026-10-20', createdAt: NOW }).run();
		const out = pipelineOf(db, [a.id, a.id, b.id], 'UTC');
		expect([...out.keys()].sort()).toEqual([a.id, b.id].sort());
		expect(out.get(a.id)?.date).toBe('2026-10-20');
	});
});

const chips = (kind: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${kind}=v${i}`).join('&');
const cursor = (key: number[]) => Buffer.from(JSON.stringify(key)).toString('base64url');

describe('Review routes', () => {
	it('serves sections, pages and facets, with repeated chips', async () => {
		const { db, send, mailId } = await setup();
		storePostings(
			db,
			[
				posting('Chef', '1', 'Stripe'),
				posting('Cook', '2', 'GitLab'),
				posting('Baker', '3', 'Other'),
			],
			mailId,
			NOW,
		);
		const res = await send('GET', '/api/matches/review?company=Stripe&company=GitLab');
		expect(res.status).toBe(200);
		const body = (await res.json()) as ReviewResponse;
		expect(body.total).toBe(3);
		expect(body.matched).toBe(2);
		expect(body.today).toBe('2026-11-09');
		expect(body.topMatches).toBe(15);
		expect(body.keepDays).toBe(30);
		expect(Object.keys(body.sections).sort()).toEqual(['earlier', 'later', 'today', 'watched']);
		expect(body.sections.today.items.map((m) => m.company).sort()).toEqual(['GitLab', 'Stripe']);
		expect(body.sections.today.items[0]).not.toHaveProperty('key');
		expect(body.sections.today.items[0]?.seenOn).toBe('2026-11-09');
		expect(body.sections.earlier).toEqual({ items: [], matched: 0, next: null });

		const after = encodeCursor({ outside: false, quickFit: 1000, firstSeenAt: NOW, id: 0 });
		const page = await send('GET', `/api/matches/review/page?section=later&after=${after}`);
		expect(page.status).toBe(200);
		expect(await page.json()).toEqual({ items: [], next: null });

		const facets = await send('GET', '/api/matches/facets?company=Stripe');
		expect(facets.status).toBe(200);
		const f = ((await facets.json()) as { facets: Facet[] }).facets;
		expect(f).toContainEqual({
			kind: 'board',
			value: 'linkedin',
			label: 'LinkedIn alerts',
			count: 1,
		});
		expect(f).toContainEqual({ kind: 'company', value: 'Other', label: 'Other', count: 1 });
	});

	it('answers 400 for a bad section, a bad or missing cursor, or text too long', async () => {
		const { send } = await setup();
		const ok = Buffer.from(JSON.stringify([0, 1, 2, 3])).toString('base64url');
		for (const path of [
			`/api/matches/review/page?section=bogus&after=${ok}`,
			'/api/matches/review/page?section=earlier&after=garbage',
			'/api/matches/review/page?section=earlier',
			`/api/matches/review/page?section=earlier&after=${ok}&skip=abc`,
			`/api/matches/review/page?section=earlier&after=${ok}&skip=1.5`,
			`/api/matches/review/page?section=earlier&after=${ok}&skip=0`,
			`/api/matches/review/page?section=earlier&after=${ok}${'&skip=1'.repeat(101)}`,
			`/api/matches/review?q=${'x'.repeat(201)}`,
			`/api/matches/facets?q=${'x'.repeat(201)}`,
			// More chips of one kind than REVIEW_MAX_CHIPS.
			`/api/matches/review?${chips('company', REVIEW_MAX_CHIPS + 1)}`,
			`/api/matches/facets?${chips('board', REVIEW_MAX_CHIPS + 1)}`,
			`/api/matches/review/page?section=earlier&after=${ok}&${chips('title', REVIEW_MAX_CHIPS + 1)}`,
			// A cursor with a negative or fractional number.
			`/api/matches/review/page?section=earlier&after=${cursor([0, -1, 2, 3])}`,
			`/api/matches/review/page?section=earlier&after=${cursor([0, 1, 2.5, 3])}`,
		]) {
			const res = await send('GET', path);
			expect(res.status, path).toBe(400);
			expect(await res.json()).toEqual({ error: 'bad_request' });
		}
		expect((await send('GET', `/api/matches/review/page?section=earlier&after=${ok}`)).status).toBe(
			200,
		);
	});

	it('takes up to REVIEW_MAX_CHIPS of every kind with a full skip list, well under SQLite parameter limits', async () => {
		const { send } = await setup();
		const all = ['board', 'company', 'title'].map((k) => chips(k, REVIEW_MAX_CHIPS)).join('&');
		const skip = Array.from({ length: 100 }, (_, i) => `skip=${i + 1}`).join('&');
		const ok = cursor([0, 1, 2, 3]);
		for (const path of [
			`/api/matches/review?${all}&q=x`,
			`/api/matches/facets?${all}&q=x`,
			`/api/matches/review/page?section=earlier&after=${ok}&${all}&q=x&${skip}`,
		])
			expect((await send('GET', path)).status, path).toBe(200);
	});

	it('leaves GET /api/matches as it was', async () => {
		const { db, send, mailId } = await setup();
		storePostings(db, [posting('Chef', '1')], mailId, NOW);
		const body = (await (await send('GET', '/api/matches')).json()) as MatchesResponse;
		expect(Object.keys(body).sort()).toEqual(['keepDays', 'matches', 'today', 'topMatches']);
		expect(body.matches).toHaveLength(1);
	});
});
