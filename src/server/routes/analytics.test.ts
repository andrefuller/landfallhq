import { describe, expect, it } from 'vitest';
import type { AnalyticsResponse } from '../../shared/analytics.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { contact, dolActivity, jobContact } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2026-11-12T17:00:00Z');

async function setup(generate?: Deps['generate']) {
	const db = tempDb();
	enableDol(db);
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
		DATABASE_PATH: ':memory:',
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config,
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate,
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const get = (path: string) => app.request(path, { headers: { cookie } });
	return { db, app, cookie, get };
}

describe('analytics routes', () => {
	it('GET returns the numbers for the range', async () => {
		const { get } = await setup();
		const res = await get('/api/analytics?range=8w');
		expect(res.status).toBe(200);
		expect(((await res.json()) as AnalyticsResponse).weeks).toHaveLength(8);
	});

	it('needs a session', async () => {
		const { app } = await setup();
		for (const path of ['/api/analytics?range=8w', '/api/analytics/export.csv?range=8w']) {
			const res = await app.request(path);
			expect(res.status).toBe(401);
		}
		const post = await app.request('/api/analytics/summary', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ range: '8w' }),
		});
		expect(post.status).toBe(401);
	});

	it('an unknown range is a 400', async () => {
		const { get } = await setup();
		for (const path of ['/api/analytics?range=1y', '/api/analytics', '/api/analytics/export.csv']) {
			const res = await get(path);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: 'bad_request' });
		}
	});

	it('the CSV downloads with its name and no company or person names', async () => {
		const { db, get } = await setup();
		const j = createJob(db, { company: 'Acme', title: 'Engineer' }, NOW);
		const c = db.insert(contact).values({ name: 'Pat', createdAt: NOW }).returning().get();
		db.insert(jobContact).values({ jobId: j.id, contactId: c.id }).run();
		const res = await get('/api/analytics/export.csv?range=8w');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
		expect(res.headers.get('content-disposition')).toContain(
			'landfallhq-analytics-2026-09-21-to-2026-11-15.csv',
		);
		// Bytes, not res.text(): decoding would quietly drop the BOM that tells Excel it's UTF-8.
		const bytes = new Uint8Array(await res.arrayBuffer());
		expect(bytes.subarray(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
		const body = new TextDecoder().decode(bytes);
		expect(body).not.toContain('Acme');
		expect(body).not.toContain('Pat');
		expect(body.startsWith('week_start,')).toBe(true);
	});
});

describe('analytics summary', () => {
	const paragraph = 'You logged no DOL activities this week.';
	const withOutput =
		(paragraphs: string[]): Deps['generate'] =>
		async () => ({
			output: { paragraphs },
			inputTokens: 1,
			outputTokens: 1,
		});
	const withAi = async (generate: Deps['generate']) => {
		const s = await setup(generate);
		const post = () =>
			s.app.request('/api/analytics/summary', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: s.cookie },
				body: JSON.stringify({ range: '4w' }),
			});
		return { ...s, post };
	};

	it('POST stores the summary and GET returns it, stale after the numbers change', async () => {
		const { db, get, post } = await withAi(async () => ({
			output: { paragraphs: [paragraph, 'You logged 412 activities.'] },
			inputTokens: 1,
			outputTokens: 1,
		}));
		const res = await post();
		expect(res.status).toBe(200);
		const view = { at: NOW, paragraphs: [paragraph], dropped: 1, stale: false };
		expect(await res.json()).toEqual(view);
		const got = (await (await get('/api/analytics?range=4w')).json()) as AnalyticsResponse;
		expect(got.summary).toEqual(view);
		db.insert(dolActivity)
			.values({
				type: 'other',
				state: 'logged',
				date: '2026-11-10',
				origin: 'manual',
				createdAt: NOW,
				updatedAt: NOW,
			})
			.run();
		const after = (await (await get('/api/analytics?range=4w')).json()) as AnalyticsResponse;
		expect(after.summary?.stale).toBe(true);
	});

	it('a summary written while DOL was on is not shown while it is off, and each mode keeps its own', async () => {
		const { db, get, post } = await withAi(withOutput([paragraph]));
		await post();
		enableDol(db, false);
		const off = (await (await get('/api/analytics?range=4w')).json()) as AnalyticsResponse;
		expect(off.summary).toBeNull();
		await post();
		const fresh = (await (await get('/api/analytics?range=4w')).json()) as AnalyticsResponse;
		expect(fresh.summary).toMatchObject({ stale: false });
		enableDol(db, true);
		const on = (await (await get('/api/analytics?range=4w')).json()) as AnalyticsResponse;
		expect(on.summary).toMatchObject({ stale: false });
	});

	it('an AI outage returns the AI error and GET still returns the numbers', async () => {
		const { get, post } = await withAi(async () => {
			throw new Error('down');
		});
		expect((await post()).status).toBe(502);
		const res = await get('/api/analytics?range=4w');
		expect(res.status).toBe(200);
		expect(((await res.json()) as AnalyticsResponse).summary).toBeNull();
	});

	it('the summary stays fresh a day later when no number changed', async () => {
		const { db, app, cookie, post } = await withAi(withOutput([paragraph]));
		await post();
		const { createApp: mk } = await import('../app.js');
		const later = mk({
			db,
			config: loadConfig({
				LANDFALL_SECRET_KEY: keyA.toString('base64'),
				PUBLIC_ORIGIN: ORIGIN,
				DATABASE_PATH: ':memory:',
			}),
			secrets: createSecretStore(db, keyA),
			limiter: createLoginLimiter(),
			now: () => NOW + 86_400_000,
		});
		void app;
		const login = await later.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const ck = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		void cookie;
		const res = await later.request('/api/analytics?range=4w', { headers: { cookie: ck } });
		expect(((await res.json()) as AnalyticsResponse).summary?.stale).toBe(false);
	});

	it('every paragraph dropped stores an empty summary', async () => {
		const { get, post } = await withAi(withOutput(['You logged 412 activities.', 'Keep it up.']));
		const res = await post();
		expect(await res.json()).toEqual({ at: NOW, paragraphs: [], dropped: 2, stale: false });
		const got = (await (await get('/api/analytics?range=4w')).json()) as AnalyticsResponse;
		expect(got.summary).toMatchObject({ paragraphs: [], dropped: 2 });
	});
});
