import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { application, auditLog, dolActivity, job, status } from '../db/schema.js';
import { statusByRole } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';
import { recordDol, suggestEmail } from './record.js';

const ORIGIN = 'http://localhost:8090';
const NOW = 1_800_000_000_000; // 2027-01-15 UTC

async function setup() {
	const db = tempDb();
	enableDol(db);
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config,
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
	const mk = async (extra: object = {}) =>
		(await (
			await send('POST', '/api/jobs', { company: 'Datadog', title: 'Engineer', ...extra })
		).json()) as { id: number };
	return { db, send, mk };
}

describe('POST /api/jobs/:id/applied', () => {
	it('creates application, moves to Applied, logs one DOL row with WS5 values', async () => {
		const { db, send, mk } = await setup();
		const j = await mk({ applyTarget: 'https://jobs.example.com/1' });
		const res = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-14',
			method: 'Web site',
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { job: { statusId: number }; application: { id: number } };
		expect(body.job.statusId).toBe(statusByRole(db, 'applied').id);
		const apps = db.select().from(application).all();
		expect(apps).toHaveLength(1);
		expect(apps[0]).toMatchObject({ jobId: j.id, date: '2027-01-14', method: 'Web site' });
		const rows = db.select().from(dolActivity).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			type: 'employer_contact',
			state: 'logged',
			date: '2027-01-14',
			position: 'Engineer',
			employer: 'Datadog',
			personNameTitle: '',
			method: 'Web site',
			contactInfo: 'https://jobs.example.com/1',
			result: 'Waiting for response',
			activity: '',
			origin: 'application',
			originId: apps[0]?.id,
			jobId: j.id,
			loggedAt: NOW,
		});
		const audit = db.select().from(auditLog).where(eq(auditLog.action, 'dol.create')).all();
		expect(audit).toHaveLength(1);
		expect(JSON.parse(audit[0]?.detail ?? '')).toEqual({ id: rows[0]?.id, origin: 'application' });
	});

	it('explicit contactInfo wins; none at all stays empty', async () => {
		const { db, send, mk } = await setup();
		const a = await mk();
		await send('POST', `/api/jobs/${a.id}/applied`, { date: '2027-01-14', method: 'Email' });
		const b = await mk({ title: 'Other' });
		await send('POST', `/api/jobs/${b.id}/applied`, {
			date: '2027-01-14',
			method: 'Email',
			contactInfo: 'hr@x.com',
		});
		const rows = db.select().from(dolActivity).all();
		expect(rows.map((r) => r.contactInfo)).toEqual(['', 'hr@x.com']);
	});

	it('second applied (double click) → 409 and still exactly one DOL row', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		const body = { date: '2027-01-14', method: 'Web site' };
		const results = await Promise.all([
			send('POST', `/api/jobs/${j.id}/applied`, body),
			send('POST', `/api/jobs/${j.id}/applied`, body),
		]);
		expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
		const loser = results.find((r) => r.status === 409);
		expect(await loser?.json()).toEqual({ error: 'already_applied' });
		expect(db.select().from(application).all()).toHaveLength(1);
		expect(db.select().from(dolActivity).all()).toHaveLength(1);
		expect(db.select().from(auditLog).where(eq(auditLog.action, 'dol.create')).all()).toHaveLength(
			1,
		);
	});

	it('leaving Applied and coming back moves the status without a second DOL row', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		await send('POST', `/api/jobs/${j.id}/applied`, { date: '2027-01-14', method: 'Web site' });
		const applied = statusByRole(db, 'applied').id;
		await send('POST', `/api/jobs/${j.id}/status`, { statusId: statusByRole(db, 'saved').id });
		const back = await send('POST', `/api/jobs/${j.id}/status`, { statusId: applied });
		expect(back.status).toBe(200);
		expect(((await back.json()) as { statusId: number }).statusId).toBe(applied);
		expect(db.select().from(application).all()).toHaveLength(1);
		expect(db.select().from(dolActivity).all()).toHaveLength(1);
	});

	it('a job applied for while DOL was off stays applied once DOL is switched on', async () => {
		const { db, send, mk } = await setup();
		enableDol(db, false);
		const j = await mk();
		const first = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-10',
			method: 'Web site',
		});
		expect(first.status).toBe(200);
		expect(db.select().from(dolActivity).all()).toHaveLength(0);
		const before = db.select().from(application).get();
		enableDol(db, true);

		const pkg = await (await send('GET', `/api/jobs/${j.id}/apply`)).json();
		expect((pkg as { application: unknown }).application).not.toBeNull();
		const again = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-14',
			method: 'Email',
		});
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'already_applied' });
		expect(db.select().from(application).get()).toEqual(before);
		const back = await send('POST', `/api/jobs/${j.id}/status`, {
			statusId: statusByRole(db, 'saved').id,
		});
		expect(back.status).toBe(200);
		const moved = await send('POST', `/api/jobs/${j.id}/status`, {
			statusId: statusByRole(db, 'applied').id,
		});
		expect(moved.status).toBe(200);
	});

	it('after its DOL row is deleted, applying again replaces the application and logs anew', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		await send('POST', `/api/jobs/${j.id}/applied`, { date: '2027-01-10', method: 'Web site' });
		const [mistake] = db.select().from(dolActivity).all();
		expect((await send('DELETE', `/api/dol/${mistake?.id}`)).status).toBe(204);
		await send('POST', `/api/jobs/${j.id}/status`, { statusId: statusByRole(db, 'saved').id });

		// No DOL row backs the old application, so a plain status move must go through the flow.
		const plain = await send('POST', `/api/jobs/${j.id}/status`, {
			statusId: statusByRole(db, 'applied').id,
		});
		expect(plain.status).toBe(409);
		expect(await plain.json()).toEqual({ error: 'use_applied_flow' });

		const res = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-14',
			method: 'Email',
		});
		expect(res.status).toBe(200);
		const apps = db.select().from(application).all();
		expect(apps).toHaveLength(1);
		expect(apps[0]).toMatchObject({ date: '2027-01-14', method: 'Email' });
		const rows = db.select().from(dolActivity).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			date: '2027-01-14',
			method: 'Email',
			origin: 'application',
			originId: apps[0]?.id,
		});
		expect(db.select().from(job).where(eq(job.id, j.id)).get()?.statusId).toBe(
			statusByRole(db, 'applied').id,
		);
	});

	it('future date → 400, nothing written', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		const res = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-16',
			method: 'Web site',
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'bad_request' });
		expect(db.select().from(application).all()).toHaveLength(0);
		expect(db.select().from(dolActivity).all()).toHaveLength(0);
	});

	it('impossible calendar date → 400', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		const res = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-02-30',
			method: 'Email',
		});
		expect(res.status).toBe(400);
		expect(db.select().from(dolActivity).all()).toHaveLength(0);
	});

	it('bad method or date → 400; unknown job → 404', async () => {
		const { send, mk } = await setup();
		const j = await mk();
		const bad = (b: object) => send('POST', `/api/jobs/${j.id}/applied`, b);
		expect((await bad({ date: '2027-01-14', method: 'Carrier pigeon' })).status).toBe(400);
		expect((await bad({ date: 'yesterday', method: 'Email' })).status).toBe(400);
		const res = await send('POST', '/api/jobs/9999/applied', {
			date: '2027-01-14',
			method: 'Email',
		});
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: 'not_found' });
	});

	it("applied still finds the status after 'Applied' is renamed to 'Submitted'", async () => {
		const { db, send, mk } = await setup();
		const appliedId = statusByRole(db, 'applied').id;
		db.update(status)
			.set({ label: 'Submitted', position: 99 })
			.where(eq(status.id, appliedId))
			.run();
		const j = await mk();
		const res = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-14',
			method: 'Email',
		});
		expect(res.status).toBe(200);
		expect(db.select().from(job).where(eq(job.id, j.id)).get()?.statusId).toBe(appliedId);
	});
});

describe('DOL tracking off', () => {
	const input = {
		type: 'employer_contact' as const,
		state: 'suggested' as const,
		date: '2026-11-17',
		employer: 'Larkspur',
		origin: 'email' as const,
	};

	it('recordDol returns null and writes neither a row nor an audit entry', () => {
		const db = tempDb();
		expect(recordDol(db, input, NOW)).toBeNull();
		expect(db.select().from(dolActivity).all()).toEqual([]);
		expect(db.select().from(auditLog).all()).toEqual([]);
	});

	it('suggestEmail writes nothing', () => {
		const db = tempDb();
		suggestEmail(
			db,
			input,
			{ note: 'Thank-you sent', week: { start: '2026-11-16', end: '2026-11-22' } },
			NOW,
		);
		expect(db.select().from(dolActivity).all()).toEqual([]);
	});

	it('records again once it is switched on', () => {
		const db = tempDb();
		enableDol(db);
		expect(recordDol(db, input, NOW)).toMatchObject({ employer: 'Larkspur' });
	});

	it('POST /api/jobs/:id/applied still applies, with no DOL row and dol null', async () => {
		const { db, send, mk } = await setup();
		enableDol(db, false);
		const j = await mk();
		const res = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-14',
			method: 'Web site',
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as { dol: unknown }).dol).toBeNull();
		expect(db.select().from(application).all()).toHaveLength(1);
		expect(db.select().from(dolActivity).all()).toEqual([]);
	});

	it('a second POST /applied is refused as already applied, leaving the application as it was', async () => {
		const { db, send, mk } = await setup();
		enableDol(db, false);
		const j = await mk();
		const first = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-14',
			method: 'Web site',
		});
		expect(first.status).toBe(200);
		const before = db.select().from(application).all();
		const again = await send('POST', `/api/jobs/${j.id}/applied`, {
			date: '2027-01-13',
			method: 'Email',
		});
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'already_applied' });
		expect(db.select().from(application).all()).toEqual(before);
	});
});

describe('suggestEmail: one entry per employer per day, one email suggestion per week', () => {
	const week = { start: '2026-11-16', end: '2026-11-22' };
	const rows = (db: ReturnType<typeof tempDb>) =>
		db.select().from(dolActivity).orderBy(dolActivity.id).all();
	const email = (date: string, originId: number, employer = 'Larkspur') => ({
		type: 'employer_contact' as const,
		state: 'suggested' as const,
		date,
		employer,
		position: 'Engineer',
		method: 'Email',
		contactInfo: 'kim@larkspur.com',
		origin: 'email' as const,
		originId,
		sourceMessageId: `m${originId}`,
	});
	const interviewOn = (
		db: ReturnType<typeof tempDb>,
		date: string,
		state: 'logged' | 'suggested',
		employer = 'Larkspur',
	) =>
		recordDol(
			db,
			{
				type: 'employer_contact',
				state,
				date,
				employer,
				result: 'Interview',
				origin: 'interview',
				originId: 1,
			},
			NOW,
		);

	it('the real sequence: interview logged today, then a thank-you the same day: no new suggestion and the logged entry is untouched', () => {
		const db = tempDb();
		enableDol(db);
		const logged = interviewOn(db, '2026-11-17', 'logged');
		suggestEmail(db, email('2026-11-17', 10), { note: 'thank-you sent', week }, NOW + 1);
		expect(rows(db)).toEqual([logged]);
	});

	it('a suggested entry that day gets the note on its result, once; employer matched trimmed and case-insensitively', () => {
		const db = tempDb();
		enableDol(db);
		const sug = interviewOn(db, '2026-11-17', 'suggested', ' larkspur ');
		suggestEmail(db, email('2026-11-17', 10), { note: 'thank-you sent', week }, NOW + 1);
		suggestEmail(db, email('2026-11-17', 11), { note: 'thank-you sent', week }, NOW + 2);
		expect(rows(db)).toMatchObject([{ id: sug.id, result: 'Interview; thank-you sent' }]);
	});

	it('an empty result takes the note as it is', () => {
		const db = tempDb();
		enableDol(db);
		suggestEmail(db, email('2026-11-17', 10), { note: 'follow-up email', week }, NOW);
		suggestEmail(db, email('2026-11-17', 11), { note: 'thank-you sent', week }, NOW);
		expect(rows(db)).toMatchObject([{ originId: 10, result: 'thank-you sent' }]);
	});

	it('another employer that day, or no employer, is its own suggestion', () => {
		const db = tempDb();
		enableDol(db);
		interviewOn(db, '2026-11-17', 'logged');
		suggestEmail(db, email('2026-11-17', 10, 'Fernway'), { note: 'follow-up email', week }, NOW);
		suggestEmail(db, email('2026-11-17', 11, ''), { note: 'follow-up email', week }, NOW);
		suggestEmail(db, email('2026-11-17', 12, ''), { note: 'follow-up email', week }, NOW);
		expect(rows(db).map((r) => r.employer)).toEqual(['Larkspur', 'Fernway', '', '']);
	});

	it('a resume email is an application; on a day with a plain email suggestion it makes that one an application', () => {
		const db = tempDb();
		enableDol(db);
		const resume = {
			...email('2026-11-17', 10),
			section: 'application',
			result: 'Waiting for response',
		};
		suggestEmail(db, resume, { note: 'resume sent', week }, NOW);
		expect(rows(db)).toMatchObject([{ section: 'application', result: 'Waiting for response' }]);

		const other = tempDb();
		enableDol(other);
		suggestEmail(other, email('2026-11-18', 20), { note: 'follow-up email', week }, NOW);
		suggestEmail(
			other,
			{ ...email('2026-11-18', 21), section: 'application' },
			{ note: 'resume sent', week },
			NOW,
		);
		expect(rows(other)).toMatchObject([
			{ originId: 20, section: 'application', result: 'resume sent' },
		]);

		// An interview that day stays an interview.
		const interview = tempDb();
		enableDol(interview);
		interviewOn(interview, '2026-11-18', 'suggested');
		suggestEmail(
			interview,
			{ ...email('2026-11-18', 30), section: 'application' },
			{ note: 'resume sent', week },
			NOW,
		);
		expect(rows(interview)).toMatchObject([{ origin: 'interview', section: null }]);
	});

	it('emails on different days of one week become one suggestion on the latest day', () => {
		const db = tempDb();
		enableDol(db);
		suggestEmail(db, email('2026-11-16', 10), { note: 'follow-up email', week }, NOW);
		suggestEmail(db, email('2026-11-18', 11), { note: 'follow-up email', week }, NOW);
		// An older one read late changes nothing.
		suggestEmail(db, email('2026-11-17', 12), { note: 'follow-up email', week }, NOW);
		expect(rows(db)).toMatchObject([
			{ date: '2026-11-18', originId: 11, sourceMessageId: 'm11', state: 'suggested' },
		]);
	});

	it('a logged entry is never merged, and an email in another week is its own suggestion', () => {
		const db = tempDb();
		enableDol(db);
		interviewOn(db, '2026-11-16', 'logged');
		suggestEmail(db, email('2026-11-18', 10), { note: 'follow-up email', week }, NOW);
		suggestEmail(
			db,
			email('2026-11-12', 11),
			{ note: 'follow-up email', week: { start: '2026-11-09', end: '2026-11-15' } },
			NOW,
		);
		expect(rows(db).map((r) => [r.date, r.state])).toEqual([
			['2026-11-16', 'logged'],
			['2026-11-18', 'suggested'],
			['2026-11-12', 'suggested'],
		]);
	});

	it('an interview suggestion is not merged into a later email', () => {
		const db = tempDb();
		enableDol(db);
		interviewOn(db, '2026-11-16', 'suggested');
		suggestEmail(db, email('2026-11-18', 10), { note: 'follow-up email', week }, NOW);
		expect(rows(db).map((r) => [r.date, r.origin])).toEqual([
			['2026-11-16', 'interview'],
			['2026-11-18', 'email'],
		]);
	});
});
