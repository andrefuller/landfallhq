import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { WrapUpApplyResponse, WrapUpResponse } from '../../shared/api.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { dolActivity, draft, jobStatusEvent, status, wrapUp } from '../db/schema.js';
import { createJob, statusByRole } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { readSettings } from '../settings.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 9, 12);

async function setup(o: { dol?: boolean } = {}) {
	const db = tempDb();
	enableDol(db, o.dol ?? true);
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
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
	const mk = (title: string, role?: string) => {
		const j = createJob(db, { title, company: 'Acme' }, NOW);
		if (role) {
			db.update(jobTable)
				.set({ statusId: statusByRole(db, role).id })
				.where(eq(jobTable.id, j.id))
				.run();
		}
		return j.id;
	};
	const accept = async (id: number) =>
		send('POST', `/api/jobs/${id}/status`, { statusId: statusByRole(db, 'accepted').id });
	const list = async () =>
		((await (await send('GET', '/api/wrapup')).json()) as WrapUpResponse).items;
	return { db, send, mk, accept, list };
}

import { job as jobTable } from '../db/schema.js';

describe('/api/wrapup', () => {
	it('accepting creates one row, and again does not duplicate', async () => {
		const { db, mk, accept } = await setup();
		const a = mk('A');
		await accept(a);
		await accept(a);
		expect(db.select().from(wrapUp).all()).toHaveLength(1);
	});

	it('open lists other non-end jobs, Saved included', async () => {
		const { mk, accept, list } = await setup();
		const a = mk('A');
		const saved = mk('Saved one');
		const applied = mk('Applied one', 'applied');
		mk('Rejected one', 'rejected');
		await accept(a);
		const [item] = await list();
		expect(item?.job.id).toBe(a);
		expect(item?.open.map((o) => o.id)).toEqual([saved, applied]);
		expect(item?.open[0]?.status).toBe('Saved');
		expect(item?.weekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('apply withdraws only listed jobs and skips changed ones', async () => {
		const { db, send, mk, accept, list } = await setup();
		const a = mk('A');
		const w1 = mk('W1');
		const w2 = mk('W2');
		const keep = mk('Keep');
		await accept(a);
		const [item] = await list();
		const sent = (id: number) => item?.open.find((o) => o.id === id)?.statusId ?? 0;
		const sentW2 = sent(w2);
		db.update(jobTable)
			.set({ statusId: statusByRole(db, 'applied').id })
			.where(eq(jobTable.id, w2))
			.run();
		db.insert(draft)
			.values({
				kind: 'follow_up',
				jobId: w1,
				state: 'needs_contact',
				subject: 's',
				body: 'b',
				createdAt: NOW,
				updatedAt: NOW,
			})
			.run();
		const res = await send('POST', `/api/wrapup/${item?.id}/apply`, {
			withdraw: [
				{ jobId: w1, statusId: sent(w1) },
				{ jobId: w2, statusId: sentW2 },
			],
		});
		expect(res.status).toBe(200);
		const out = (await res.json()) as WrapUpApplyResponse;
		expect(out.withdrew).toBe(1);
		expect(out.skipped).toEqual([{ jobId: w2, title: 'W2' }]);
		// W2 was skipped and is still open, so Withdraw waits for a later Wrap up (R9).
		expect(out.done).toEqual([]);
		const withdrawn = statusByRole(db, 'withdrawn').id;
		expect(db.select().from(jobTable).where(eq(jobTable.id, w1)).get()?.statusId).toBe(withdrawn);
		expect(db.select().from(jobTable).where(eq(jobTable.id, keep)).get()?.statusId).not.toBe(
			withdrawn,
		);
		const ev = db.select().from(jobStatusEvent).where(eq(jobStatusEvent.jobId, w1)).all();
		expect(ev.some((e) => e.toStatusId === withdrawn && e.reason === 'manual')).toBe(true);
		expect(db.select().from(draft).where(eq(draft.jobId, w1)).get()?.state).toBe('dismissed');
	});

	describe('withdraw counts as done', () => {
		async function twoOpen() {
			const t = await setup();
			const a = t.mk('A');
			const w1 = t.mk('W1');
			const w2 = t.mk('W2');
			await t.accept(a);
			const [item] = await t.list();
			const sid = (id: number) =>
				t.db.select().from(jobTable).where(eq(jobTable.id, id)).get()?.statusId ?? 0;
			const apply = async (withdraw: { jobId: number; statusId: number }[]) =>
				(await (
					await t.send('POST', `/api/wrapup/${item?.id}/apply`, { withdraw })
				).json()) as WrapUpApplyResponse;
			return { ...t, item, w1, w2, sid, apply };
		}

		it('not when every job was skipped', async () => {
			const { w1, w2, sid, apply, list } = await twoOpen();
			const out = await apply([
				{ jobId: w1, statusId: sid(w1) + 100 },
				{ jobId: w2, statusId: sid(w2) + 100 },
			]);
			expect(out.withdrew).toBe(0);
			expect(out.done).toEqual([]);
			expect(out.closed).toBe(false);
			expect((await list())[0]?.done).toEqual([]);
		});

		it('not when one was withdrawn and a skipped one is still open', async () => {
			const { w1, w2, sid, apply, list } = await twoOpen();
			const out = await apply([
				{ jobId: w1, statusId: sid(w1) },
				{ jobId: w2, statusId: sid(w2) + 100 },
			]);
			expect(out.withdrew).toBe(1);
			expect(out.done).toEqual([]);
			// The skipped job can still be withdrawn on a later Wrap up.
			const [again] = await list();
			expect(again?.open.map((o) => o.id)).toEqual([w2]);
			const next = await apply([{ jobId: w2, statusId: sid(w2) }]);
			expect(next.withdrew).toBe(1);
			expect(next.done).toEqual(['withdraw']);
		});

		it('when one was withdrawn and the skipped one is now in an end status', async () => {
			const { db, w1, w2, sid, apply } = await twoOpen();
			const sentW2 = sid(w2);
			db.update(jobTable)
				.set({ statusId: statusByRole(db, 'rejected').id })
				.where(eq(jobTable.id, w2))
				.run();
			const out = await apply([
				{ jobId: w1, statusId: sid(w1) },
				{ jobId: w2, statusId: sentW2 },
			]);
			expect(out.withdrew).toBe(1);
			expect(out.skipped).toEqual([{ jobId: w2, title: 'W2' }]);
			expect(out.done).toEqual(['withdraw']);
		});
	});

	it('closed is true once every applicable item is done', async () => {
		const { send, mk, accept, list } = await setup();
		await accept(mk('A'));
		const [item] = await list();
		const first = (await (
			await send('POST', `/api/wrapup/${item?.id}/apply`, { pause: true })
		).json()) as WrapUpApplyResponse;
		expect(first.closed).toBe(false);
		const second = (await (
			await send('POST', `/api/wrapup/${item?.id}/apply`, { dol: true })
		).json()) as WrapUpApplyResponse;
		expect(second.closed).toBe(true);
		expect(await list()).toEqual([]);
	});

	it('pause sets the setting', async () => {
		const { db, send, mk, accept, list } = await setup();
		await accept(mk('A'));
		const [item] = await list();
		const res = await send('POST', `/api/wrapup/${item?.id}/apply`, { pause: true });
		expect(((await res.json()) as WrapUpApplyResponse).paused).toBe(true);
		expect(readSettings(db).matches.paused).toBe(true);
	});

	it('an empty body is nothing_to_do', async () => {
		const { send, mk, accept, list } = await setup();
		await accept(mk('A'));
		const [item] = await list();
		const res = await send('POST', `/api/wrapup/${item?.id}/apply`, {});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'nothing_to_do' });
	});

	it('409 when no withdrawn status exists', async () => {
		const { db, send, mk, accept, list } = await setup();
		const w = mk('W');
		await accept(mk('A'));
		const [item] = await list();
		db.update(status).set({ role: null }).where(eq(status.role, 'withdrawn')).run();
		const res = await send('POST', `/api/wrapup/${item?.id}/apply`, {
			withdraw: [{ jobId: w, statusId: item?.open[0]?.statusId ?? 0 }],
		});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'no_withdrawn_status' });
	});

	it('dismiss hides the row; an all-done row is not returned', async () => {
		const { send, mk, accept, list } = await setup();
		await accept(mk('A'));
		await accept(mk('B'));
		const [first, second] = await list();
		expect((await send('POST', `/api/wrapup/${first?.id}/dismiss`)).status).toBe(204);
		expect((await list()).map((i) => i.id)).toEqual([second?.id]);
		// Both jobs are Accepted (an end status), so B's row has no open jobs and no Withdraw item.
		await send('POST', `/api/wrapup/${second?.id}/apply`, { pause: true, dol: true });
		expect(await list()).toEqual([]);
	});

	it('a finished row stays gone when a job is added later', async () => {
		const { send, mk, accept, list } = await setup();
		await accept(mk('A'));
		const [item] = await list();
		await send('POST', `/api/wrapup/${item?.id}/apply`, { pause: true, dol: true });
		expect(await list()).toEqual([]);
		mk('New job');
		expect(await list()).toEqual([]);
	});

	it('skips the accepted job, end-status jobs and unknown ids', async () => {
		const { db, send, mk, accept, list } = await setup();
		const a = mk('A');
		const rej = mk('Rej', 'rejected');
		await accept(a);
		mk('Open');
		const [item] = await list();
		const sid = (id: number) =>
			db.select().from(jobTable).where(eq(jobTable.id, id)).get()?.statusId ?? 0;
		const res = await send('POST', `/api/wrapup/${item?.id}/apply`, {
			withdraw: [
				{ jobId: a, statusId: sid(a) },
				{ jobId: rej, statusId: sid(rej) },
				{ jobId: 9999, statusId: 1 },
			],
		});
		const out = (await res.json()) as WrapUpApplyResponse;
		expect(out.withdrew).toBe(0);
		expect(out.skipped).toEqual([
			{ jobId: a, title: 'A' },
			{ jobId: rej, title: 'Rej' },
			{ jobId: 9999, title: '' },
		]);
		expect(sid(a)).toBe(statusByRole(db, 'accepted').id);
		expect(sid(rej)).toBe(statusByRole(db, 'rejected').id);
	});

	it('409 dismissed for a dismissed row and for a closed one, changing nothing', async () => {
		const { db, send, mk, accept, list } = await setup();
		await accept(mk('A'));
		await accept(mk('B'));
		const [first, second] = await list();
		await send('POST', `/api/wrapup/${first?.id}/dismiss`);
		const res = await send('POST', `/api/wrapup/${first?.id}/apply`, { pause: true });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'dismissed' });
		expect(readSettings(db).matches.paused).toBe(false);
		await send('POST', `/api/wrapup/${second?.id}/apply`, { pause: true, dol: true });
		const again = await send('POST', `/api/wrapup/${second?.id}/apply`, { dol: true });
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'dismissed' });
	});

	it('the same job twice in one apply is one withdrawal, not a skip', async () => {
		const { db, send, mk, accept, list } = await setup();
		const w = mk('W');
		await accept(mk('A'));
		const [item] = await list();
		const statusId = item?.open[0]?.statusId ?? 0;
		const res = await send('POST', `/api/wrapup/${item?.id}/apply`, {
			withdraw: [
				{ jobId: w, statusId },
				{ jobId: w, statusId },
			],
		});
		const out = (await res.json()) as WrapUpApplyResponse;
		expect(out.withdrew).toBe(1);
		expect(out.skipped).toEqual([]);
		expect(out.done).toEqual(['withdraw']);
		const events = db.select().from(jobStatusEvent).where(eq(jobStatusEvent.jobId, w)).all();
		expect(events.filter((e) => e.toStatusId === statusByRole(db, 'withdrawn').id)).toHaveLength(1);
	});

	it('the list no longer carries paused', async () => {
		const { mk, accept, list } = await setup();
		await accept(mk('A'));
		const [item] = await list();
		expect(item).not.toHaveProperty('paused');
	});

	it('unknown id is 404', async () => {
		const { send } = await setup();
		expect((await send('POST', '/api/wrapup/999/apply', { pause: true })).status).toBe(404);
		expect((await send('POST', '/api/wrapup/999/dismiss')).status).toBe(404);
	});

	describe('while DOL is off', () => {
		it('the list does not wait on the dol item, which stays offered while on', async () => {
			for (const dol of [false, true]) {
				const { send, mk, accept, list } = await setup({ dol });
				await accept(mk('A'));
				const [item] = await list();
				await send('POST', `/api/wrapup/${item?.id}/apply`, { pause: true });
				// Off: pause was the last item. On: the dol item is still to do.
				expect(await list()).toHaveLength(dol ? 1 : 0);
			}
		});

		it('{ dol: true, pause: true } pauses, records no dol and answers 200', async () => {
			const { db, send, mk, accept, list } = await setup({ dol: false });
			await accept(mk('A'));
			const [item] = await list();
			const res = await send('POST', `/api/wrapup/${item?.id}/apply`, { dol: true, pause: true });
			expect(res.status).toBe(200);
			const out = (await res.json()) as WrapUpApplyResponse;
			expect(out.paused).toBe(true);
			expect(out.done).toEqual(['pause']);
			expect(readSettings(db).matches.paused).toBe(true);
			expect(db.select().from(dolActivity).all()).toEqual([]);
		});

		it('{ dol: true } alone is nothing_to_do', async () => {
			const { send, mk, accept, list } = await setup({ dol: false });
			await accept(mk('A'));
			const [item] = await list();
			const res = await send('POST', `/api/wrapup/${item?.id}/apply`, { dol: true });
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: 'nothing_to_do' });
		});

		it('closes once withdraw and pause are done, without dol', async () => {
			const { send, mk, accept, list } = await setup({ dol: false });
			await accept(mk('A'));
			const [item] = await list();
			const out = (await (
				await send('POST', `/api/wrapup/${item?.id}/apply`, { pause: true })
			).json()) as WrapUpApplyResponse;
			// No other open job, so withdraw does not apply and pause is the last item.
			expect(out.closed).toBe(true);
			expect(await list()).toEqual([]);
		});
	});
});
