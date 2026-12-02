import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { TodayResponse } from '../shared/api.js';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import { company, draft, job, status, task } from './db/schema.js';
import { recordDol } from './dol/record.js';
import { createSecretStore } from './secrets.js';
import { enableDol, keyA, tempDb } from './test/helpers.js';

const ORIGIN = 'http://localhost:8090';
// 22:30 on Fri 2027-01-15 in New York, but already 03:30 on the 16th in UTC.
const NOW = Date.UTC(2027, 0, 16, 3, 30);
const TODAY = '2027-01-15';
const DAY = 86_400_000;

async function setup() {
	const db = tempDb();
	enableDol(db);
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
	const post = async <T>(path: string, body: unknown) =>
		(await (await send('POST', path, body)).json()) as T;
	const mkJob = (title: string, company = 'Datadog') =>
		post<{ id: number }>('/api/jobs', { company, title });
	const today = async () => {
		const res = await send('GET', '/api/today');
		expect(res.status).toBe(200);
		return (await res.json()) as TodayResponse;
	};
	/** Moves a job to the status with `role` and makes it `days` quiet: added then, no contact since. */
	const age = (jobId: number, role: string, days: number) => {
		const s = db.select().from(status).where(eq(status.role, role)).get();
		if (!s) throw new Error(role);
		db.update(job)
			.set({ statusId: s.id, lastActivityAt: NOW - days * DAY, createdAt: NOW - days * DAY })
			.where(eq(job.id, jobId))
			.run();
	};
	return { db, send, post, mkJob, today, age };
}

describe('GET /api/today', () => {
	it("today endpoint returns only today's interviews in America/New_York", async () => {
		const { send, mkJob, today } = await setup();
		const j = await mkJob('Staff Engineer');
		const add = async (startsAt: string, kind = 'technical') => {
			const res = await send('POST', `/api/jobs/${j.id}/interviews`, { kind, startsAt });
			return ((await res.json()) as { id: number }).id;
		};
		await add('2027-01-16T04:30:00Z'); // 23:30 on the 15th in NY: today
		await add('2027-01-15T14:00:00Z'); // 09:00 on the 15th in NY: today
		await add('2027-01-16T15:00:00Z'); // the 16th in NY: tomorrow
		await add('2027-01-15T04:00:00Z'); // 23:00 on the 14th in NY: yesterday
		const cancelled = await add('2027-01-15T16:00:00Z');
		await send('PATCH', `/api/interviews/${cancelled}`, { outcome: 'cancelled' });

		const body = await today();
		expect(body.today).toBe(TODAY);
		expect(body.interviews.map((i) => i.startsAt)).toEqual([
			'2027-01-15T14:00:00Z',
			'2027-01-16T04:30:00Z',
		]);
		expect(body.interviews[0]).toMatchObject({
			jobId: j.id,
			job: { title: 'Staff Engineer', company: 'Datadog' },
		});
	});

	it('each round carries its thank-you (none, or where it is), so Earlier today can show it', async () => {
		const { db, send, mkJob, today } = await setup();
		const j = await mkJob('Staff Engineer');
		const add = async (startsAt: string) =>
			(
				(await (
					await send('POST', `/api/jobs/${j.id}/interviews`, { kind: 'phone_screen', startsAt })
				).json()) as { id: number }
			).id;
		const a = await add('2027-01-15T14:00:00Z');
		await add('2027-01-15T16:00:00Z');
		db.insert(draft)
			.values({
				kind: 'thank_you',
				jobId: j.id,
				interviewId: a,
				state: 'in_gmail',
				subject: 'Thanks',
				body: 'Hi',
				gmailMessageId: 'm1',
				createdAt: NOW,
				updatedAt: NOW,
			})
			.run();
		const [first, second] = (await today()).interviews;
		expect(first?.thankYou).toEqual({
			draftId: expect.any(Number),
			state: 'in_gmail',
			gmailUrl: expect.stringContaining('m1'),
			gone: false,
			confirmOwn: null,
		});
		expect(second?.thankYou).toBeNull();
	});

	it("tomorrow lists tomorrow's non-cancelled interviews in time order, not today's", async () => {
		const { send, mkJob, today } = await setup();
		const j = await mkJob('Staff Engineer');
		const add = async (startsAt: string) => {
			const res = await send('POST', `/api/jobs/${j.id}/interviews`, {
				kind: 'technical',
				startsAt,
			});
			return ((await res.json()) as { id: number }).id;
		};
		await add('2027-01-16T20:00:00Z'); // 15:00 on the 16th in NY
		await add('2027-01-16T15:00:00Z'); // 10:00 on the 16th in NY
		await add('2027-01-15T14:00:00Z'); // today
		await add('2027-01-17T15:00:00Z'); // the day after tomorrow
		const cancelled = await add('2027-01-16T17:00:00Z');
		await send('PATCH', `/api/interviews/${cancelled}`, { outcome: 'cancelled' });

		const body = await today();
		expect(body.tomorrow.map((i) => i.startsAt)).toEqual([
			'2027-01-16T15:00:00Z',
			'2027-01-16T20:00:00Z',
		]);
		expect(body.tomorrow[0]).toMatchObject({
			job: { title: 'Staff Engineer', company: 'Datadog' },
		});
		expect(body.interviews.map((i) => i.startsAt)).toEqual(['2027-01-15T14:00:00Z']);
	});

	it('overdue tasks listed first; future, undated and done tasks left out', async () => {
		const { db, post, today } = await setup();
		const mk = (title: string, dueDate: string | null) =>
			post<{ id: number }>('/api/tasks', { title, dueDate });
		await mk('Due today', TODAY);
		await mk('Overdue', '2027-01-10');
		await mk('Next week', '2027-01-20');
		await mk('Someday', null);
		const done = await mk('Done overdue', '2027-01-09');
		db.update(task).set({ doneAt: NOW }).where(eq(task.id, done.id)).run();

		const { tasks } = await today();
		expect(tasks.map((t) => [t.title, t.overdue])).toEqual([
			['Overdue', true],
			['Due today', false],
		]);
	});

	it('a due task carries the person it belongs to', async () => {
		const { post, today } = await setup();
		const c = await post<{ id: number }>('/api/contacts', { name: 'Sam Lee' });
		await post('/api/tasks', { title: 'Call Sam', dueDate: TODAY, contactId: c.id });
		const { tasks } = await today();
		expect(tasks[0]).toMatchObject({ contactId: c.id, contact: { name: 'Sam Lee' }, job: null });
	});

	it('quiet excludes saved/offer statuses', async () => {
		const { mkJob, age, today } = await setup();
		const ids = {
			applied: (await mkJob('Applied old')).id,
			screen: (await mkJob('Screen old')).id,
			saved: (await mkJob('Saved old')).id,
			offer: (await mkJob('Offer old')).id,
			fresh: (await mkJob('Applied fresh')).id,
		};
		age(ids.applied, 'applied', 12);
		age(ids.screen, 'screen', 8);
		age(ids.saved, 'saved', 30);
		age(ids.offer, 'offer', 30);
		age(ids.fresh, 'applied', 7);

		const { quiet } = await today();
		expect(quiet.map((j) => j.title).sort()).toEqual(['Applied old', 'Screen old']);
		expect(quiet.find((j) => j.title === 'Applied old')?.daysQuiet).toBe(12);
	});

	it('quiet lists Interviewing jobs whose rounds are all past, not those with one ahead', async () => {
		const { send, mkJob, age, today } = await setup();
		const done = (await mkJob('Rounds done')).id;
		const ahead = (await mkJob('Round ahead')).id;
		for (const id of [done, ahead]) age(id, 'interviewing', 20);
		await send('POST', `/api/jobs/${ahead}/interviews`, {
			kind: 'technical',
			startsAt: '2027-01-20T15:00:00Z',
		});
		const { quiet } = await today();
		expect(quiet.map((j) => j.title)).toEqual(['Rounds done']);
	});

	it('quiet rows carry the Withdrawn status, for one-tap Withdraw', async () => {
		const { db, mkJob, age, today } = await setup();
		age((await mkJob('Old')).id, 'applied', 30);
		const body = await today();
		expect(body.withdrawStatusId).toBe(
			db.select().from(status).where(eq(status.role, 'withdrawn')).get()?.id,
		);
	});

	it('past rounds still pending (earlier days, open jobs) come back for their outcome', async () => {
		const { send, mkJob, age, today } = await setup();
		const j = await mkJob('Staff Engineer');
		const add = async (startsAt: string) =>
			(
				(await (
					await send('POST', `/api/jobs/${j.id}/interviews`, { kind: 'technical', startsAt })
				).json()) as { id: number }
			).id;
		const pending = await add('2027-01-12T15:00:00Z');
		const passed = await add('2027-01-13T15:00:00Z');
		const cancelled = await add('2027-01-11T15:00:00Z');
		await add('2027-01-15T14:00:00Z'); // today: under Earlier today, not here
		await send('PATCH', `/api/interviews/${passed}`, { outcome: 'passed' });
		await send('PATCH', `/api/interviews/${cancelled}`, { outcome: 'cancelled' });
		const closed = await mkJob('Closed');
		await send('POST', `/api/jobs/${closed.id}/interviews`, {
			kind: 'technical',
			startsAt: '2027-01-12T15:00:00Z',
		});
		age(closed.id, 'rejected', 30);
		const body = await today();
		expect(body.pastRounds.map((i) => i.id)).toEqual([pending]);
		expect(body.pastRounds[0]?.job.title).toBe('Staff Engineer');
	});

	it('greets by DOL first name, else username, and reports the DOL week', async () => {
		const { send, today } = await setup();
		const first = await today();
		expect(first.greetingName).toBe('casey');
		expect(first.timeZone).toBe('America/New_York');
		expect(first.dol).toEqual({
			count: 0,
			required: 3,
			met: false,
			sameDay: false,
			deadline: 'due_soon',
			weekStart: '2027-01-11',
			weekEnd: '2027-01-17',
			earlier: { count: 0, latest: null },
			run: { weeks: [{ start: '2027-01-11', met: false, current: true }], inARow: 0 },
		});

		const settings = (await (await send('GET', '/api/settings')).json()) as {
			dol: Record<string, unknown>;
			contact: Record<string, unknown>;
		};
		await send('PUT', '/api/settings', {
			dol: { ...settings.dol, required: 4 },
			contact: { ...settings.contact, firstName: 'Renée' },
		});
		await send('POST', '/api/dol', { type: 'other', date: TODAY, activity: 'Career fair' });
		const second = await today();
		expect(second.greetingName).toBe('Renée');
		expect(second.dol).toMatchObject({ count: 1, required: 4 });
	});

	it('needs a session', async () => {
		const { db } = await setup();
		const app = createApp({
			db,
			config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
			secrets: createSecretStore(db, keyA),
			limiter: createLoginLimiter(),
		});
		expect((await app.request('/api/today')).status).toBe(401);
	});

	it('dol tile reports unconfirmed suggestions from earlier weeks', async () => {
		const { db, today } = await setup();
		expect((await today()).dol.earlier).toEqual({ count: 0, latest: null });
		recordDol(
			db,
			{
				type: 'employer_contact',
				state: 'suggested',
				date: '2027-01-08',
				position: 'Engineer',
				employer: 'Datadog',
				method: 'Other',
				result: 'Interview',
				origin: 'interview',
				originId: 1,
			},
			NOW,
		);
		expect((await today()).dol.earlier).toEqual({ count: 1, latest: '2027-01-08' });
	});

	it('gives interview and quiet-job companies a logoUrl (null without a logo)', async () => {
		const { db, send, mkJob, today, age } = await setup();
		const j = await mkJob('Staff Engineer');
		await send('POST', `/api/jobs/${j.id}/interviews`, {
			kind: 'technical',
			startsAt: '2027-01-15T14:00:00Z',
		});
		// A job with an interview today isn't quiet: a separate job stands in for the quiet list.
		const q = await mkJob('Quiet one');
		age(q.id, 'applied', 10);
		let body = await today();
		expect(body.interviews[0]?.job.logoUrl).toBeNull();
		expect(body.quiet[0]?.company.logoUrl).toBeNull();
		const row = db.select().from(job).where(eq(job.id, j.id)).get();
		db.update(company)
			.set({ logoStoredName: 'x.png', logoUpdatedAt: 5 })
			.where(eq(company.id, row?.companyId ?? 0))
			.run();
		body = await today();
		expect(body.interviews[0]?.job.logoUrl).toBe(`/api/companies/${row?.companyId}/logo?v=5`);
	});

	it('says whether any job exists', async () => {
		const { mkJob, today } = await setup();
		expect((await today()).hasJobs).toBe(false);
		await mkJob('Staff Engineer');
		expect((await today()).hasJobs).toBe(true);
	});
});
