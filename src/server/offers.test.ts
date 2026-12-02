import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { JobDeletion, OfferItem, OffersResponse } from '../shared/api.js';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import { job, offer, offerWeigh, status } from './db/schema.js';
import { createSecretStore } from './secrets.js';
import { keyA, tempDb } from './test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2027, 0, 16, 3, 30); // 22:30 on the 15th in New York

async function setup(opts: { key?: boolean; points?: unknown } = {}) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	if (opts.key !== false) secrets.set('anthropic_api_key', 'sk-test');
	const prompts: string[] = [];
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config,
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate: async (a) => {
			prompts.push(a.prompt);
			return { output: { points: opts.points ?? [] }, inputTokens: 1, outputTokens: 1 };
		},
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
	const mkJob = async (title = 'Engineer') =>
		(
			(await (await send('POST', '/api/jobs', { company: 'Datadog', title })).json()) as {
				id: number;
			}
		).id;
	const list = async () => (await (await send('GET', '/api/offers')).json()) as OffersResponse;
	return { db, send, mkJob, list, prompts };
}

describe('offers routes', () => {
	it('creates, lists, edits and deletes an offer', async () => {
		const { send, mkJob, list } = await setup();
		const jobId = await mkJob();
		const res = await send('POST', '/api/offers', {
			kind: 'offer',
			jobId,
			baseSalary: 150000,
			answerBy: '2027-01-30',
		});
		expect(res.status).toBe(201);
		const created = (await res.json()) as OfferItem;
		expect(created).toMatchObject({ kind: 'offer', jobId, baseSalary: 150000, vestYears: 4 });

		const got = await list();
		expect(got.today).toBe('2027-01-15');
		expect(got.weigh).toBeNull();
		expect(got.offers).toHaveLength(1);
		expect(got.offers[0]).toMatchObject({
			id: created.id,
			job: { id: jobId, company: 'Datadog', title: 'Engineer', past: false },
		});

		const patched = await send('PATCH', `/api/offers/${created.id}`, { baseSalary: 160000 });
		expect(patched.status).toBe(200);
		expect(await patched.json()).toMatchObject({ baseSalary: 160000, updatedAt: NOW });

		expect((await send('DELETE', `/api/offers/${created.id}`)).status).toBe(204);
		expect((await send('DELETE', `/api/offers/${created.id}`)).status).toBe(404);
		expect((await send('PATCH', `/api/offers/${created.id}`, {})).status).toBe(404);
		expect((await list()).offers).toEqual([]);
	});

	it('lists past offers after current ones', async () => {
		const { db, send, mkJob, list } = await setup();
		const a = await mkJob('A');
		const b = await mkJob('B');
		// A answers sooner, but its job is rejected, so it goes last.
		await send('POST', '/api/offers', { kind: 'offer', jobId: a, answerBy: '2027-01-20' });
		await send('POST', '/api/offers', { kind: 'offer', jobId: b, answerBy: '2027-02-20' });
		const rejected = db.select().from(status).where(eq(status.role, 'rejected')).get();
		expect(rejected).toBeDefined();
		db.update(job)
			.set({ statusId: rejected?.id ?? 0 })
			.where(eq(job.id, a))
			.run();
		const { offers } = await list();
		expect(offers.map((o) => [o.job?.title, o.job?.past])).toEqual([
			['B', false],
			['A', true],
		]);
	});

	it('adding an offer moves its job forward to Offer, never back and never out of an end status', async () => {
		const { db, send, mkJob } = await setup();
		const role = (id: number) => {
			const statusId = db.select().from(job).where(eq(job.id, id)).get()?.statusId;
			return db
				.select()
				.from(status)
				.where(eq(status.id, statusId ?? -1))
				.get()?.role;
		};
		const roleId = (r: string) =>
			db.select().from(status).where(eq(status.role, r)).get()?.id ?? -1;
		const saved = await mkJob('Saved');
		const accepted = await mkJob('Accepted');
		const rejected = await mkJob('Rejected');
		db.update(job)
			.set({ statusId: roleId('accepted') })
			.where(eq(job.id, accepted))
			.run();
		db.update(job)
			.set({ statusId: roleId('rejected') })
			.where(eq(job.id, rejected))
			.run();
		for (const jobId of [saved, accepted, rejected])
			expect((await send('POST', '/api/offers', { kind: 'offer', jobId })).status).toBe(201);
		expect(role(saved)).toBe('offer');
		expect(role(accepted)).toBe('accepted');
		expect(role(rejected)).toBe('rejected');
	});

	it('one offer per job and one baseline: 409', async () => {
		const { send, mkJob } = await setup();
		const jobId = await mkJob();
		expect((await send('POST', '/api/offers', { kind: 'offer', jobId })).status).toBe(201);
		const again = await send('POST', '/api/offers', { kind: 'offer', jobId });
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'exists' });
		expect((await send('POST', '/api/offers', { kind: 'baseline', label: 'Now' })).status).toBe(
			201,
		);
		const second = await send('POST', '/api/offers', { kind: 'baseline', label: 'Again' });
		expect(second.status).toBe(409);
		expect(await second.json()).toEqual({ error: 'exists' });
	});

	it('validation: negative money, percent over 100, unknown job, label on an offer → 400', async () => {
		const { send, mkJob } = await setup();
		const jobId = await mkJob();
		const bad = async (body: unknown) => (await send('POST', '/api/offers', body)).status;
		expect(await bad({ kind: 'offer', jobId, baseSalary: -1 })).toBe(400);
		expect(await bad({ kind: 'offer', jobId, matchPct: 101 })).toBe(400);
		expect(await bad({ kind: 'offer', jobId: 9999 })).toBe(400);
		expect(await bad({ kind: 'offer', jobId, vestYears: null })).toBe(400);
		expect(await bad({ kind: 'offer', jobId, cliffMonths: null })).toBe(400);
		expect(await bad({ kind: 'baseline' })).toBe(400);
		expect(await bad({ kind: 'baseline', label: '  ' })).toBe(400);
		const created = (await (
			await send('POST', '/api/offers', { kind: 'offer', jobId })
		).json()) as OfferItem;
		expect((await send('PATCH', `/api/offers/${created.id}`, { label: 'x' })).status).toBe(400);
		expect((await send('PATCH', `/api/offers/${created.id}`, { vestYears: null })).status).toBe(
			400,
		);
	});

	it('baseline has no dates; money over 1e10 → 400', async () => {
		const { send, mkJob } = await setup();
		const jobId = await mkJob();
		const bad = async (body: unknown) => (await send('POST', '/api/offers', body)).status;
		expect(await bad({ kind: 'baseline', label: 'Now', startDate: '2027-01-01' })).toBe(400);
		expect(await bad({ kind: 'baseline', label: 'Now', answerBy: '2027-01-01' })).toBe(400);
		expect(await bad({ kind: 'offer', jobId, baseSalary: 1e10 + 1 })).toBe(400);
		const base = (await (
			await send('POST', '/api/offers', { kind: 'baseline', label: 'Now' })
		).json()) as OfferItem;
		const patch = async (body: unknown) =>
			(await send('PATCH', `/api/offers/${base.id}`, body)).status;
		expect(await patch({ startDate: '2027-01-01' })).toBe(400);
		expect(await patch({ answerBy: null })).toBe(400);
		expect(await patch({ baseSalary: 1e10 + 1 })).toBe(400);
		expect(await patch({ baseSalary: 1e10 })).toBe(200);
	});

	it('the baseline is returned apart from the offers', async () => {
		const { send, mkJob, list } = await setup();
		const jobId = await mkJob();
		await send('POST', '/api/offers', { kind: 'offer', jobId });
		const base = (await (
			await send('POST', '/api/offers', { kind: 'baseline', label: 'Current job', baseSalary: 1 })
		).json()) as OfferItem;
		const got = await list();
		expect(got.offers).toHaveLength(1);
		expect(got.offers.every((o) => o.kind === 'offer')).toBe(true);
		expect(got.baseline).toMatchObject({ id: base.id, label: 'Current job', job: null });
		expect((await send('PATCH', `/api/offers/${base.id}`, { label: 'Renamed' })).status).toBe(200);
		expect((await send('PATCH', `/api/offers/${base.id}`, { label: '' })).status).toBe(400);
	});

	it('deleting the job deletes its offer, and the deletion summary says so', async () => {
		const { db, send, mkJob } = await setup();
		const jobId = await mkJob();
		const none = (await (await send('GET', `/api/jobs/${jobId}/deletion`)).json()) as JobDeletion;
		expect(none.offer).toBe(false);
		await send('POST', '/api/offers', { kind: 'offer', jobId });
		const what = (await (await send('GET', `/api/jobs/${jobId}/deletion`)).json()) as JobDeletion;
		expect(what.offer).toBe(true);
		expect((await send('DELETE', `/api/jobs/${jobId}`)).status).toBe(204);
		expect(db.select().from(offer).all()).toEqual([]);
	});

	it('job detail carries offerId', async () => {
		const { send, mkJob } = await setup();
		const jobId = await mkJob();
		const detail = async () =>
			(await (await send('GET', `/api/jobs/${jobId}`)).json()) as { offerId: number | null };
		expect((await detail()).offerId).toBeNull();
		const created = (await (
			await send('POST', '/api/offers', { kind: 'offer', jobId })
		).json()) as OfferItem;
		expect((await detail()).offerId).toBe(created.id);
	});

	it('weigh stores kept points and counts dropped ones', async () => {
		const kept = { text: 'Northwind pays $30,000 more in base', offerIds: [] as number[] };
		const { db, send, mkJob, list, prompts } = await setup({
			points: [
				kept,
				{ text: 'Northwind pays $45,000 more', offerIds: [] },
				{ text: 'You should take Northwind', offerIds: [] },
			],
		});
		const a = await mkJob('A');
		const b = await mkJob('B');
		await send('POST', '/api/offers', { kind: 'offer', jobId: a, baseSalary: 180000 });
		await send('POST', '/api/offers', { kind: 'offer', jobId: b, baseSalary: 150000 });
		const res = await send('POST', '/api/offers/weigh');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ at: NOW, points: [kept], dropped: 2, stale: false });
		expect(prompts).toHaveLength(1);
		expect(db.select().from(offerWeigh).all()).toHaveLength(1);
		expect((await list()).weigh).toEqual({ at: NOW, points: [kept], dropped: 2, stale: false });
		// Tapping again replaces the one stored row.
		expect((await send('POST', '/api/offers/weigh')).status).toBe(200);
		expect(db.select().from(offerWeigh).all()).toHaveLength(1);
	});

	it('weigh is stale after an offer changes', async () => {
		const { send, mkJob, list } = await setup();
		const created = (await (
			await send('POST', '/api/offers', { kind: 'offer', jobId: await mkJob(), baseSalary: 1 })
		).json()) as OfferItem;
		await send('POST', '/api/offers/weigh');
		expect((await list()).weigh?.stale).toBe(false);
		await send('PATCH', `/api/offers/${created.id}`, { baseSalary: 2 });
		expect((await list()).weigh?.stale).toBe(true);
		await send('PATCH', `/api/offers/${created.id}`, { baseSalary: 1 });
		expect((await list()).weigh?.stale).toBe(false);
		await send('POST', '/api/offers', { kind: 'baseline', label: 'Now', baseSalary: 5 });
		expect((await list()).weigh?.stale).toBe(true);
	});

	it('weigh with no key → 409 ai_no_key, stored result unchanged', async () => {
		const { db, send, mkJob, list } = await setup({ key: false });
		await send('POST', '/api/offers', { kind: 'offer', jobId: await mkJob() });
		const stored = {
			id: 1,
			at: 5,
			points: [{ text: 'Old', offerIds: [] }],
			dropped: 0,
			inputsHash: 'x',
		};
		db.insert(offerWeigh).values(stored).run();
		const res = await send('POST', '/api/offers/weigh');
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'ai_no_key', provider: 'anthropic' });
		expect(db.select().from(offerWeigh).all()).toEqual([stored]);
		expect((await list()).weigh).toMatchObject({ at: 5, stale: true });
	});

	it('weigh with no current offers → 400', async () => {
		const { db, send, mkJob, prompts } = await setup();
		const res = await send('POST', '/api/offers/weigh');
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'no_offers' });
		// A past offer and a baseline don't count.
		const a = await mkJob();
		await send('POST', '/api/offers', { kind: 'offer', jobId: a });
		await send('POST', '/api/offers', { kind: 'baseline', label: 'Now' });
		const rejected = db.select().from(status).where(eq(status.role, 'rejected')).get();
		db.update(job)
			.set({ statusId: rejected?.id ?? 0 })
			.where(eq(job.id, a))
			.run();
		expect((await send('POST', '/api/offers/weigh')).status).toBe(400);
		expect(prompts).toEqual([]);
	});
});
