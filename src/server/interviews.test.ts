import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import {
	calendarRemoval,
	dolActivity,
	interview,
	job,
	jobStatusEvent,
	mailMessage,
	proposal,
	status,
} from './db/schema.js';
import { createInterview } from './interviews/create.js';
import { setStatus } from './jobs/repo.js';
import type { Scheduler } from './schedule/scheduler.js';
import { createSecretStore } from './secrets.js';
import { enableDol, keyA, tempDb } from './test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2027-01-15T12:00:00Z');

type Iv = { id: number; round: number; startsAt: string; kind: string; people: string | null };

async function setup() {
	const db = tempDb();
	enableDol(db);
	const kicks: string[] = [];
	const scheduler = { kick: (name: string) => kicks.push(name) } as unknown as Scheduler;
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
		scheduler,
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
	const mkJob = async () =>
		(await (await send('POST', '/api/jobs', { company: 'Datadog', title: 'Engineer' })).json()) as {
			id: number;
		};
	const statusId = (role: string) =>
		db.select().from(status).where(eq(status.role, role)).get()?.id ?? -1;
	const moveTo = (jobId: number, role: string) =>
		send('POST', `/api/jobs/${jobId}/status`, { statusId: statusId(role) });
	const jobRole = (jobId: number) => {
		const j = db.select().from(job).where(eq(job.id, jobId)).get();
		return db
			.select()
			.from(status)
			.where(eq(status.id, j?.statusId ?? -1))
			.get()?.role;
	};
	const dolRows = () => db.select().from(dolActivity).all();
	const create = async (jobId: number, extra: Record<string, unknown> = {}) =>
		(await (
			await send('POST', `/api/jobs/${jobId}/interviews`, {
				kind: 'technical',
				startsAt: '2027-01-20T15:00:00-05:00',
				...extra,
			})
		).json()) as Iv;
	return { db, send, mkJob, moveTo, jobRole, dolRows, create, kicks };
}

describe('interviews', () => {
	it('an edit gives a round that stopped retrying its Calendar push a fresh three tries', async () => {
		const { db, send, mkJob, create } = await setup();
		const iv = await create((await mkJob()).id);
		db.update(interview).set({ calendarDirty: false, calendarFailCount: 3 }).run();
		await send('PATCH', `/api/interviews/${iv.id}`, { prepNotes: 'y' });
		expect(db.select().from(interview).where(eq(interview.id, iv.id)).get()).toMatchObject({
			calendarDirty: true,
			calendarFailCount: 0,
		});
	});

	it('create, change and delete mark the interview for the calendar sync and kick it', async () => {
		const { db, send, mkJob, create, kicks } = await setup();
		const j = await mkJob();
		const iv = await create(j.id);
		const row = () => db.select().from(interview).where(eq(interview.id, iv.id)).get();
		expect(row()).toMatchObject({ calendarDirty: true, updatedAt: NOW });
		expect(row()?.uid).toMatch(/^[0-9a-f-]{32,36}$/);
		expect(kicks).toEqual(['calendar']);
		db.update(interview).set({ calendarDirty: false, updatedAt: 0 }).run();
		expect(
			(await send('PATCH', `/api/interviews/${iv.id}`, { startsAt: '2027-01-21T15:00:00-05:00' }))
				.status,
		).toBe(200);
		expect(row()).toMatchObject({ calendarDirty: true, updatedAt: NOW });
		expect(kicks).toEqual(['calendar', 'calendar']);
		expect(row()?.timeUpdatedAt).toBe(NOW);
		// An edit that leaves the time alone is not a time change (Ruling 27).
		db.update(interview).set({ timeUpdatedAt: 0 }).run();
		await send('PATCH', `/api/interviews/${iv.id}`, {
			prepNotes: 'x',
			startsAt: '2027-01-21T20:00:00Z',
		});
		expect(row()).toMatchObject({ timeUpdatedAt: 0, calendarDirty: true });
		// Its own event is queued for removal; a linked invite is never touched.
		db.update(interview).set({ calendarEventId: 'ev1', calendarOwned: true }).run();
		expect((await send('DELETE', `/api/interviews/${iv.id}`)).status).toBe(204);
		expect(
			db
				.select()
				.from(calendarRemoval)
				.all()
				.map((r) => r.eventId),
		).toEqual(['ev1']);
		expect(kicks).toHaveLength(4);
		const other = await create(j.id);
		db.update(interview).set({ calendarEventId: 'rec1', calendarOwned: false }).run();
		await send('DELETE', `/api/interviews/${other.id}`);
		expect(
			db
				.select()
				.from(calendarRemoval)
				.all()
				.map((r) => r.eventId),
		).toEqual(['ev1']);
	});

	it('creating an interview moves job to Interviewing and adds a suggested DOL row that does not count', async () => {
		const { send, mkJob, jobRole, dolRows } = await setup();
		const j = await mkJob();
		const res = await send('POST', `/api/jobs/${j.id}/interviews`, {
			kind: 'onsite',
			startsAt: '2027-01-20T15:00:00-05:00',
			people: 'Sam Lee',
		});
		expect(res.status).toBe(201);
		const iv = (await res.json()) as Iv & { durationMin: number };
		expect(iv).toMatchObject({ round: 1, durationMin: 60 });
		expect(jobRole(j.id)).toBe('interviewing');
		expect(dolRows()).toMatchObject([
			{
				type: 'employer_contact',
				state: 'suggested',
				origin: 'interview',
				originId: iv.id,
				jobId: j.id,
				date: '2027-01-20',
				position: 'Engineer',
				employer: 'Datadog',
				personNameTitle: 'Sam Lee',
				method: 'In person',
				result: 'Interview',
				loggedAt: null,
			},
		]);
	});

	it('with DOL tracking off, creating an interview adds no DOL row', async () => {
		const { db, mkJob, create, dolRows } = await setup();
		enableDol(db, false);
		const iv = await create((await mkJob()).id);
		expect(iv.id).toBeGreaterThan(0);
		expect(dolRows()).toEqual([]);
	});

	it('a Zoom, Google Meet or Teams link in Where suggests that method for DOL', async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const method = (id: number) => dolRows().find((r) => r.originId === id)?.method;
		const zoom = await create(j.id, { location: 'https://us02web.zoom.us/j/123' });
		const meet = await create(j.id, { location: 'meet.google.com/abc-defg-hij' });
		const teams = await create(j.id, {
			location: 'Teams: https://teams.microsoft.com/l/meetup-join/x',
		});
		const plain = await create(j.id, { location: 'Their office' });
		const onsite = await create(j.id, { kind: 'onsite', location: 'https://zoom.us/j/9' });
		const phone = await create(j.id, { kind: 'phone_screen' });
		const phoneOnZoom = await create(j.id, {
			kind: 'phone_screen',
			location: 'https://zoom.us/j/7',
		});
		// No link and not a phone screen: no method until they pick the real one.
		expect([zoom, meet, teams, plain, onsite, phone, phoneOnZoom].map((i) => method(i.id))).toEqual(
			['Zoom', 'Google Meet', 'Microsoft Teams', '', 'In person', 'Phone', 'Zoom'],
		);
		// Changing the link updates the suggestion.
		await send('PATCH', `/api/interviews/${plain.id}`, { location: 'https://meet.google.com/x' });
		expect(method(plain.id)).toBe('Google Meet');
	});

	it('rounds increment per job and list is ordered by round', async () => {
		const { send, mkJob, create } = await setup();
		const a = await mkJob();
		const b = await mkJob();
		expect((await create(a.id)).round).toBe(1);
		expect((await create(a.id, { kind: 'final' })).round).toBe(2);
		expect((await create(b.id)).round).toBe(1);
		const list = (await (await send('GET', `/api/jobs/${a.id}/interviews`)).json()) as {
			interviews: Iv[];
		};
		expect(list.interviews.map((i) => i.round)).toEqual([1, 2]);
		expect((await send('GET', '/api/jobs/999/interviews')).status).toBe(404);
	});

	it('rounds are listed and numbered by date, also when one is added late, moved or deleted', async () => {
		const { send, mkJob, create } = await setup();
		const j = await mkJob();
		const list = async () =>
			(
				(await (await send('GET', `/api/jobs/${j.id}/interviews`)).json()) as { interviews: Iv[] }
			).interviews.map((i) => [i.round, i.kind]);
		await create(j.id, { kind: 'final', startsAt: '2027-01-20T15:00:00-05:00' });
		// Added after, but it happened first (an offset other than the first one's, too).
		const early = await create(j.id, { kind: 'phone_screen', startsAt: '2027-01-05T09:00:00Z' });
		expect(early.round).toBe(1);
		expect(await list()).toEqual([
			[1, 'phone_screen'],
			[2, 'final'],
		]);
		const mid = await create(j.id, { kind: 'technical', startsAt: '2027-01-10T14:00:00-05:00' });
		expect(await list()).toEqual([
			[1, 'phone_screen'],
			[2, 'technical'],
			[3, 'final'],
		]);
		// Moved after the final.
		const moved = (await (
			await send('PATCH', `/api/interviews/${mid.id}`, { startsAt: '2027-01-25T10:00:00-05:00' })
		).json()) as Iv;
		expect(moved.round).toBe(3);
		expect(await list()).toEqual([
			[1, 'phone_screen'],
			[2, 'final'],
			[3, 'technical'],
		]);
		expect((await send('DELETE', `/api/interviews/${early.id}`)).status).toBe(204);
		expect(await list()).toEqual([
			[1, 'final'],
			[2, 'technical'],
		]);
	});

	it('rescheduling updates the suggested row date (America/New_York)', async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const iv = await create(j.id);
		// 23:30 UTC Tuesday is 18:30 Tuesday in New York; 02:00 UTC Wednesday is still Tuesday there.
		const res = await send('PATCH', `/api/interviews/${iv.id}`, {
			startsAt: '2027-01-27T02:00:00Z',
		});
		expect(res.status).toBe(200);
		expect(dolRows()[0]?.date).toBe('2027-01-26');
	});

	it('changing kind updates a suggested method but never a logged row', async () => {
		const { db, send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const iv = await create(j.id);
		await send('PATCH', `/api/interviews/${iv.id}`, { kind: 'onsite', people: 'Pat' });
		expect(dolRows()[0]).toMatchObject({ method: 'In person', personNameTitle: 'Pat' });
		db.update(dolActivity).set({ state: 'logged', loggedAt: NOW }).run();
		await send('PATCH', `/api/interviews/${iv.id}`, {
			kind: 'final',
			startsAt: '2027-03-01T10:00:00-05:00',
		});
		expect(dolRows()[0]).toMatchObject({ method: 'In person', date: '2027-01-20' });
	});

	it('un-cancelling an interview brings its suggestion back, once', async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const iv = await create(j.id, { people: 'Sam Lee' });
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'cancelled' });
		expect(dolRows()).toEqual([]);
		// Back on, and moved to another day while at it.
		const res = await send('PATCH', `/api/interviews/${iv.id}`, {
			outcome: 'pending',
			startsAt: '2027-01-22T10:00:00-05:00',
		});
		expect(res.status).toBe(200);
		expect(dolRows()).toEqual([
			expect.objectContaining({
				state: 'suggested',
				origin: 'interview',
				originId: iv.id,
				date: '2027-01-22',
				position: 'Engineer',
				employer: 'Datadog',
				personNameTitle: 'Sam Lee',
				method: '',
				result: 'Interview',
			}),
		]);
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'pending' });
		expect(dolRows()).toHaveLength(1);
	});

	it('editing a cancelled interview without un-cancelling it suggests nothing', async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const iv = await create(j.id, { people: 'Sam Lee' });
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'cancelled' });
		expect((await send('PATCH', `/api/interviews/${iv.id}`, { people: 'Pat' })).status).toBe(200);
		expect(dolRows()).toEqual([]);
		await send('PATCH', `/api/interviews/${iv.id}`, { startsAt: '2027-01-22T10:00:00-05:00' });
		expect(dolRows()).toEqual([]);
	});

	it('un-cancelling adds nothing when a logged row already records the interview', async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const iv = await create(j.id, { startsAt: '2027-01-14T10:00:00-05:00' });
		const [suggestion] = dolRows();
		expect(
			(await send('POST', `/api/dol/${suggestion?.id}/confirm`, { method: 'Zoom' })).status,
		).toBe(200);
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'cancelled' });
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'pending' });
		expect(dolRows().map((r) => r.state)).toEqual(['logged']);
	});

	it('a new interview that reuses a deleted one\'s id is not "recorded" by its logged row', async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const old = await create(j.id, { startsAt: '2027-01-14T10:00:00-05:00' });
		const [suggestion] = dolRows();
		expect(
			(await send('POST', `/api/dol/${suggestion?.id}/confirm`, { method: 'Zoom' })).status,
		).toBe(200);
		expect((await send('DELETE', `/api/interviews/${old.id}`)).status).toBe(204);
		const iv = await create(j.id);
		expect(iv.id).toBe(old.id);
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'cancelled' });
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'pending' });
		expect(dolRows().map((r) => [r.state, r.originId])).toEqual([
			['logged', null],
			['suggested', iv.id],
		]);
	});

	it("deleting the job also unlinks its interviews' logged rows", async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const old = await create(j.id, { startsAt: '2027-01-14T10:00:00-05:00' });
		const [suggestion] = dolRows();
		expect(
			(await send('POST', `/api/dol/${suggestion?.id}/confirm`, { method: 'Zoom' })).status,
		).toBe(200);
		expect((await send('DELETE', `/api/jobs/${j.id}`)).status).toBe(204);
		const iv = await create((await mkJob()).id);
		expect(iv.id).toBe(old.id);
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'cancelled' });
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'pending' });
		expect(dolRows().map((r) => [r.state, r.originId])).toEqual([
			['logged', null],
			['suggested', iv.id],
		]);
	});

	it('deleting interview removes only its suggested row', async () => {
		const { db, send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const one = await create(j.id);
		const two = await create(j.id);
		db.update(dolActivity)
			.set({ state: 'logged', loggedAt: NOW })
			.where(eq(dolActivity.originId, two.id))
			.run();
		expect((await send('DELETE', `/api/interviews/${one.id}`)).status).toBe(204);
		expect((await send('DELETE', `/api/interviews/${two.id}`)).status).toBe(204);
		expect(dolRows()).toMatchObject([{ originId: null, state: 'logged', employer: 'Datadog' }]);
		expect((await send('DELETE', `/api/interviews/${two.id}`)).status).toBe(404);
	});

	it('job with an end status is not moved', async () => {
		const { mkJob, moveTo, jobRole, create, dolRows } = await setup();
		const j = await mkJob();
		await moveTo(j.id, 'rejected');
		await create(j.id);
		expect(jobRole(j.id)).toBe('rejected');
		// Rule 4: nothing is suggested for a closed job...
		expect(dolRows()).toEqual([]);
		// ...until it's reopened.
		await moveTo(j.id, 'interviewing');
		await create(j.id);
		expect(dolRows()).toMatchObject([{ state: 'suggested', origin: 'interview' }]);
	});

	it('un-cancelling a round on a closed job suggests nothing; an existing suggestion is left alone', async () => {
		const { send, mkJob, moveTo, create, dolRows } = await setup();
		const j = await mkJob();
		const kept = await create(j.id, { startsAt: '2027-01-10T15:00:00-05:00' }); // past: closing keeps it
		const iv = await create(j.id, { startsAt: '2027-01-22T10:00:00-05:00' });
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'cancelled' });
		await moveTo(j.id, 'withdrawn');
		await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'pending' });
		expect(dolRows()).toMatchObject([{ state: 'suggested', originId: kept.id }]);
	});

	it('job at Offer is not moved back to Interviewing', async () => {
		const { mkJob, moveTo, jobRole, create } = await setup();
		const j = await mkJob();
		await moveTo(j.id, 'offer');
		await create(j.id);
		expect(jobRole(j.id)).toBe('offer');
	});

	it('validates input: offset required, duration range, strict, unknown ids', async () => {
		const { send, mkJob, create, dolRows } = await setup();
		const j = await mkJob();
		const bad = (body: unknown) => send('POST', `/api/jobs/${j.id}/interviews`, body);
		const ok = { kind: 'technical', startsAt: '2027-01-20T15:00:00-05:00' };
		expect((await bad({ ...ok, startsAt: '2027-01-20T15:00:00' })).status).toBe(400);
		expect((await bad({ ...ok, startsAt: '2027-01-20' })).status).toBe(400);
		expect((await bad({ ...ok, durationMin: 10 })).status).toBe(400);
		expect((await bad({ ...ok, durationMin: 500 })).status).toBe(400);
		expect((await bad({ ...ok, kind: 'lunch' })).status).toBe(400);
		expect((await bad({ ...ok, extra: 1 })).status).toBe(400);
		expect(dolRows()).toHaveLength(0);
		expect((await send('POST', '/api/jobs/999/interviews', ok)).status).toBe(404);
		const iv = await create(j.id);
		expect((await send('PATCH', `/api/interviews/${iv.id}`, { startsAt: 'soon' })).status).toBe(
			400,
		);
		expect((await send('PATCH', '/api/interviews/999', { kind: 'final' })).status).toBe(404);
		expect((await send('PATCH', '/api/interviews/abc', {})).status).toBe(404);
	});

	it('nextStep shows the next upcoming interview ahead of tasks', async () => {
		const { send, mkJob, create } = await setup();
		const j = await mkJob();
		await send('POST', '/api/tasks', { title: 'Send thanks', jobId: j.id });
		const jobs = async () =>
			(
				(await (await send('GET', '/api/jobs')).json()) as {
					jobs: { nextStep: string | null }[];
				}
			).jobs;
		await create(j.id, { startsAt: '2027-01-10T15:00:00-05:00' }); // past
		expect((await jobs())[0]?.nextStep).toBe('Send thanks');
		await create(j.id, { kind: 'final', startsAt: '2027-02-01T15:00:00-05:00' });
		const sooner = await create(j.id, { startsAt: '2027-01-20T15:00:00-05:00' });
		expect((await jobs())[0]?.nextStep).toBe(`Round ${sooner.round} · technical`);
	});

	describe('phone screens move the job to Recruiter Screen, forward only', () => {
		// The status route refuses Applied without a logged application; set it directly.
		const toApplied = (db: Awaited<ReturnType<typeof setup>>['db'], jobId: number) =>
			db
				.update(job)
				.set({
					statusId: db.select().from(status).where(eq(status.role, 'applied')).get()?.id ?? -1,
				})
				.where(eq(job.id, jobId))
				.run();
		const events = (db: Awaited<ReturnType<typeof setup>>['db'], jobId: number) =>
			db.select().from(jobStatusEvent).where(eq(jobStatusEvent.jobId, jobId)).all();

		it('Applied + phone_screen -> Recruiter Screen with one interview event, and still suggests a DOL row', async () => {
			const { db, mkJob, jobRole, create, dolRows } = await setup();
			const j = await mkJob();
			toApplied(db, j.id);
			await create(j.id, { kind: 'phone_screen' });
			expect(jobRole(j.id)).toBe('screen');
			expect(events(db, j.id).filter((e) => e.reason === 'interview')).toHaveLength(1);
			expect(dolRows()).toMatchObject([{ state: 'suggested', result: 'Interview' }]);
		});

		it('Interviewing + phone_screen stays, with no new event', async () => {
			const { db, mkJob, moveTo, jobRole, create } = await setup();
			const j = await mkJob();
			await moveTo(j.id, 'interviewing');
			const before = events(db, j.id).length;
			await create(j.id, { kind: 'phone_screen' });
			expect(jobRole(j.id)).toBe('interviewing');
			expect(events(db, j.id)).toHaveLength(before);
		});

		it('Offer + phone_screen stays', async () => {
			const { mkJob, moveTo, jobRole, create } = await setup();
			const j = await mkJob();
			await moveTo(j.id, 'offer');
			await create(j.id, { kind: 'phone_screen' });
			expect(jobRole(j.id)).toBe('offer');
		});

		it('Applied + technical -> Interviewing', async () => {
			const { db, mkJob, jobRole, create } = await setup();
			const j = await mkJob();
			toApplied(db, j.id);
			await create(j.id, { kind: 'technical' });
			expect(jobRole(j.id)).toBe('interviewing');
		});

		it('hidden Recruiter Screen: Applied + phone_screen -> Interviewing', async () => {
			const { db, mkJob, jobRole, create } = await setup();
			const j = await mkJob();
			toApplied(db, j.id);
			db.update(status).set({ hidden: true }).where(eq(status.role, 'screen')).run();
			await create(j.id, { kind: 'phone_screen' });
			expect(jobRole(j.id)).toBe('interviewing');
		});

		it('hidden Recruiter Screen: a custom status after Interviewing stays on a phone screen', async () => {
			const { db, send, mkJob, create } = await setup();
			const j = await mkJob();
			db.update(status).set({ hidden: true }).where(eq(status.role, 'screen')).run();
			const custom = (await (
				await send('POST', '/api/statuses', { label: 'Take-home' })
			).json()) as { id: number };
			const ids = db
				.select()
				.from(status)
				.all()
				.sort((a, b) => a.position - b.position)
				.map((s) => s.id)
				.filter((id) => id !== custom.id);
			const at = ids.indexOf(
				db.select().from(status).where(eq(status.role, 'interviewing')).get()?.id ?? -1,
			);
			ids.splice(at + 1, 0, custom.id);
			expect((await send('PUT', '/api/statuses/order', { ids })).status).toBe(200);
			await send('POST', `/api/jobs/${j.id}/status`, { statusId: custom.id });
			await create(j.id, { kind: 'phone_screen' });
			expect(db.select().from(job).where(eq(job.id, j.id)).get()?.statusId).toBe(custom.id);
		});

		it('a custom status between Applied and Recruiter Screen still moves forward', async () => {
			const { db, send, mkJob, jobRole, create } = await setup();
			const j = await mkJob();
			const custom = (await (
				await send('POST', '/api/statuses', { label: 'Referral' })
			).json()) as {
				id: number;
			};
			const ids = db
				.select()
				.from(status)
				.all()
				.sort((a, b) => a.position - b.position)
				.map((s) => s.id)
				.filter((id) => id !== custom.id);
			const at = ids.indexOf(
				db.select().from(status).where(eq(status.role, 'screen')).get()?.id ?? -1,
			);
			ids.splice(at, 0, custom.id);
			expect((await send('PUT', '/api/statuses/order', { ids })).status).toBe(200);
			await send('POST', `/api/jobs/${j.id}/status`, { statusId: custom.id });
			expect(jobRole(j.id)).toBeNull();
			await create(j.id, { kind: 'phone_screen' });
			expect(jobRole(j.id)).toBe('screen');
		});

		it('a custom status after Recruiter Screen stays on a phone screen', async () => {
			const { db, send, mkJob, jobRole, create } = await setup();
			const j = await mkJob();
			const custom = (await (
				await send('POST', '/api/statuses', { label: 'Take-home' })
			).json()) as {
				id: number;
			};
			const ids = db
				.select()
				.from(status)
				.all()
				.sort((a, b) => a.position - b.position)
				.map((s) => s.id)
				.filter((id) => id !== custom.id);
			const at = ids.indexOf(
				db.select().from(status).where(eq(status.role, 'screen')).get()?.id ?? -1,
			);
			ids.splice(at + 1, 0, custom.id);
			expect((await send('PUT', '/api/statuses/order', { ids })).status).toBe(200);
			await send('POST', `/api/jobs/${j.id}/status`, { statusId: custom.id });
			const before = events(db, j.id).length;
			await create(j.id, { kind: 'phone_screen' });
			expect(db.select().from(job).where(eq(job.id, j.id)).get()?.statusId).toBe(custom.id);
			expect(jobRole(j.id)).toBeNull();
			expect(events(db, j.id)).toHaveLength(before);
		});
	});

	it('createInterview throws when the job has no current status, and writes nothing', async () => {
		const { db, mkJob } = await setup();
		const j = await mkJob();
		db.$client.pragma('foreign_keys = OFF');
		db.update(job).set({ statusId: 9999 }).where(eq(job.id, j.id)).run();
		db.$client.pragma('foreign_keys = ON');
		expect(() =>
			db.transaction((tx) =>
				createInterview(
					tx,
					j.id,
					{ kind: 'technical', startsAt: '2027-01-20T15:00:00.000Z', durationMin: 60 },
					NOW,
					'America/New_York',
				),
			),
		).toThrow(/status/);
		expect(db.select().from(interview).all()).toEqual([]);
	});

	describe('closing a job', () => {
		const PAST = '2027-01-10T15:00:00Z';
		const FUTURE = '2027-01-20T15:00:00Z';
		const ivRow = (db: Awaited<ReturnType<typeof setup>>['db'], id: number) =>
			db.select().from(interview).where(eq(interview.id, id)).get();
		const addProposal = (db: Awaited<ReturnType<typeof setup>>['db'], jobId: number) => {
			const msg = db
				.insert(mailMessage)
				.values({
					gmailId: `g${Math.random()}`,
					threadId: 't',
					kind: 'reply',
					fromEmail: 'pat@datadog.com',
					date: NOW,
					jobId,
					state: 'done',
					createdAt: NOW,
				})
				.returning()
				.get();
			return db
				.insert(proposal)
				.values({
					mailMessageId: msg.id,
					jobId,
					kind: 'task',
					payload: { title: 'Send references' },
					createdAt: NOW,
				})
				.returning()
				.get().id;
		};

		it("an end status dismisses the job's open proposals", async () => {
			const { db, mkJob, moveTo } = await setup();
			const j = await mkJob();
			const other = await mkJob();
			const mine = addProposal(db, j.id);
			const theirs = addProposal(db, other.id);
			await moveTo(j.id, 'interviewing');
			const state = (id: number) => db.select().from(proposal).where(eq(proposal.id, id)).get();
			expect(state(mine)?.state).toBe('open');
			await moveTo(j.id, 'rejected');
			expect(state(mine)).toMatchObject({ state: 'dismissed', decidedAt: NOW });
			expect(state(theirs)?.state).toBe('open');
		});

		it("an end status cancels pending future rounds (the sync removes the app's events), not past ones", async () => {
			const { db, mkJob, moveTo, create, kicks, dolRows } = await setup();
			const j = await mkJob();
			const past = await create(j.id, { startsAt: PAST });
			const future = await create(j.id, { startsAt: FUTURE });
			db.update(interview).set({ calendarDirty: false }).run();
			kicks.length = 0;
			await moveTo(j.id, 'withdrawn');
			expect(ivRow(db, future.id)).toMatchObject({ outcome: 'cancelled', calendarDirty: true });
			expect(ivRow(db, past.id)).toMatchObject({ outcome: 'pending', calendarDirty: false });
			expect(kicks).toContain('calendar');
			// The cancelled round's suggested DOL row goes; the past one's stays.
			expect(dolRows().map((d) => d.originId)).toEqual([past.id]);
		});

		it('undoing the status puts back the rounds it cancelled, but not one cancelled by hand', async () => {
			const { db, send, mkJob, moveTo, create, jobRole } = await setup();
			const j = await mkJob();
			const kept = await create(j.id, { startsAt: FUTURE });
			const byHand = await create(j.id, { startsAt: '2027-01-21T15:00:00Z' });
			await send('PATCH', `/api/interviews/${byHand.id}`, { outcome: 'cancelled' });
			db.update(interview).set({ updatedAt: 1 }).where(eq(interview.id, byHand.id)).run();
			await moveTo(j.id, 'rejected');
			expect(ivRow(db, kept.id)?.outcome).toBe('cancelled');
			const interviewingId = db
				.select()
				.from(status)
				.where(eq(status.role, 'interviewing'))
				.get()?.id;
			db.transaction((tx) => setStatus(tx, j.id, interviewingId ?? -1, 'undo', NOW + 1000));
			expect(jobRole(j.id)).toBe('interviewing');
			expect(ivRow(db, kept.id)).toMatchObject({ outcome: 'pending', calendarDirty: true });
			expect(ivRow(db, byHand.id)?.outcome).toBe('cancelled');
		});

		it('moving the job back by hand also puts the rounds back', async () => {
			const { db, mkJob, moveTo, create, dolRows } = await setup();
			const j = await mkJob();
			const iv = await create(j.id, { startsAt: FUTURE });
			await moveTo(j.id, 'rejected');
			expect(dolRows()).toEqual([]);
			await moveTo(j.id, 'interviewing');
			expect(ivRow(db, iv.id)?.outcome).toBe('pending');
			expect(dolRows()).toMatchObject([{ state: 'suggested', originId: iv.id }]);
		});
	});

	describe('rejecting the last pending round', () => {
		const rejectedId = (db: Awaited<ReturnType<typeof setup>>['db']) =>
			db.select().from(status).where(eq(status.role, 'rejected')).get()?.id;
		const outcome = async (
			send: Awaited<ReturnType<typeof setup>>['send'],
			id: number,
			o: string,
		) =>
			(await (await send('PATCH', `/api/interviews/${id}`, { outcome: o })).json()) as {
				askReject: number | null;
			};

		it('asks to mark the job Rejected only when no other round is pending', async () => {
			const { db, send, mkJob, create, jobRole } = await setup();
			const j = await mkJob();
			const first = await create(j.id, { startsAt: '2027-01-10T15:00:00Z' });
			const second = await create(j.id, { startsAt: '2027-01-12T15:00:00Z' });
			expect((await outcome(send, first.id, 'rejected')).askReject).toBeNull();
			expect((await outcome(send, second.id, 'passed')).askReject).toBeNull();
			expect((await outcome(send, second.id, 'rejected')).askReject).toBe(rejectedId(db));
			// It only asks: the job keeps its status until you say so.
			expect(jobRole(j.id)).toBe('interviewing');
		});

		it('does not ask for a job already closed', async () => {
			const { send, mkJob, moveTo, create } = await setup();
			const j = await mkJob();
			const iv = await create(j.id, { startsAt: '2027-01-10T15:00:00Z' });
			await moveTo(j.id, 'withdrawn');
			expect((await outcome(send, iv.id, 'rejected')).askReject).toBeNull();
		});
	});
});
