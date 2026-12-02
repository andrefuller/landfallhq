import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { DolRow, DolWeekResponse } from '../../shared/api.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import {
	attachment,
	auditLog,
	dolActivity,
	dolWeek,
	interaction,
	interview,
} from '../db/schema.js';
import { createJob, setStatus, statusByRole } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA } from '../test/helpers.js';
import { recordDol } from './record.js';

const ORIGIN = 'http://localhost:8090';
// Friday 2027-01-15, 12:00 in New York. Week (Mon start) is 2027-01-11 .. 2027-01-17.
const NOW = Date.parse('2027-01-15T17:00:00Z');

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const PDF = new TextEncoder().encode('%PDF-1.7\n%test\n');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-dol-'));
	dirs.push(dir);
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	enableDol(db);
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
		DATABASE_PATH: databasePath,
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
	const upload = (
		path: string,
		name: string,
		type: string,
		bytes: Uint8Array,
		headers: Record<string, string> = {},
	) => {
		const form = new FormData();
		form.append('file', new File([bytes], name, { type }));
		return app.request(path, {
			method: 'POST',
			headers: { origin: ORIGIN, cookie, ...headers },
			body: form,
		});
	};
	const week = async (date = '2027-01-15') =>
		(await (await send('GET', `/api/dol/weeks/${date}`)).json()) as DolWeekResponse;
	const manual = async (body: Record<string, unknown>) =>
		(await (
			await send('POST', '/api/dol', {
				type: 'employer_contact',
				date: '2027-01-12',
				employer: 'Acme',
				method: 'Email',
				...body,
			})
		).json()) as DolRow;
	const suggest = (date: string, originId = 1) =>
		recordDol(
			db,
			{
				type: 'employer_contact',
				state: 'suggested',
				date,
				position: 'Engineer',
				employer: 'Datadog',
				method: 'Phone',
				result: 'Interview',
				origin: 'interview',
				originId,
			},
			NOW,
		);
	const rows = () => db.select().from(dolActivity).all();
	const audits = (action: string) =>
		db.select().from(auditLog).where(eq(auditLog.action, action)).all();
	const uploads = () => readdirSync(join(dir, 'uploads'));
	return { app, db, dir, send, upload, week, manual, suggest, rows, audits, uploads };
}

describe('DOL week and suggestions', () => {
	it('week summary returns week, deadline, logged rows and counts', async () => {
		const { week, manual, send } = await setup();
		await manual({ employer: 'Acme' });
		await manual({ type: 'other', activity: 'Job fair', employer: undefined, method: undefined });
		const w = await week('2027-01-13');
		expect(w).toMatchObject({
			week: { start: '2027-01-11', end: '2027-01-17' },
			today: '2027-01-15',
			deadline: 'due_soon',
			collapseRepeats: false,
			summary: { count: 2, met: false },
		});
		expect(w.rows.map((r) => [r.origin, r.state, r.attachments])).toEqual([
			['manual', 'logged', []],
			['manual', 'logged', []],
		]);
		expect((await send('GET', '/api/dol/weeks/2027-02-30')).status).toBe(400);
	});

	it('week response carries the run for the real today, whichever week is viewed', async () => {
		const { week } = await setup();
		const body = await week('2027-01-04');
		expect(body.run.weeks.at(-1)).toMatchObject({ start: '2027-01-11', current: true });
		expect(body.run.inARow).toBe(0);
	});

	it('counts unconfirmed suggestions from earlier weeks, with the newest date', async () => {
		const { send, week, suggest } = await setup();
		expect((await week()).earlier).toEqual({ count: 0, latest: null });
		suggest('2027-01-03', 1); // two weeks back
		const lastWeek = suggest('2027-01-08', 2);
		suggest('2027-01-13', 3); // this week: listed in `suggested`, not counted as earlier
		expect((await week()).earlier).toEqual({ count: 2, latest: '2027-01-08' });
		// Viewing last week, only the week before it is earlier.
		expect((await week('2027-01-08')).earlier).toEqual({ count: 1, latest: '2027-01-03' });
		await send('POST', `/api/dol/${lastWeek.id}/confirm`);
		expect((await week()).earlier).toEqual({ count: 1, latest: '2027-01-03' });
	});

	it('an email suggestion carries how many emails went to that employer this week (rule 2)', async () => {
		const { db, week, suggest } = await setup();
		const jobId = createJob(db, { company: 'Datadog', title: 'Engineer' }, NOW).id;
		const sent = (
			date: string,
			gmailMessageId: string,
			direction: 'inbound' | 'outbound' = 'outbound',
		) =>
			db
				.insert(interaction)
				.values({
					jobId,
					kind: 'email',
					channel: 'email',
					direction,
					date,
					summary: 'Following up',
					gmailMessageId,
					createdAt: NOW,
				})
				.returning()
				.get().id;
		sent('2027-01-08', 'm0'); // last week
		sent('2027-01-11', 'm1');
		sent('2027-01-12', 'm2');
		sent('2027-01-12', 'm3', 'inbound'); // a reply, not theirs
		const last = sent('2027-01-13', 'm4');
		const email = recordDol(
			db,
			{
				type: 'employer_contact',
				state: 'suggested',
				date: '2027-01-13',
				employer: ' datadog ',
				method: 'Email',
				origin: 'email',
				originId: last,
			},
			NOW,
		);
		const iv = suggest('2027-01-13');
		const w = await week();
		expect(w.suggested.map((r) => [r.id, r.emails])).toEqual([
			[email.id, 3],
			[iv.id, undefined],
		]);
	});

	it('confirm moves suggested → logged and it now counts', async () => {
		const { send, week, suggest, rows } = await setup();
		const s = suggest('2027-01-14');
		const before = await week();
		expect(before.summary.count).toBe(0);
		expect(before.suggested.map((r) => r.id)).toEqual([s.id]);
		const res = await send('POST', `/api/dol/${s.id}/confirm`, {
			personNameTitle: 'Sam Lee, Hiring Manager',
			method: 'Phone',
		});
		expect(res.status).toBe(200);
		expect(rows()[0]).toMatchObject({
			state: 'logged',
			loggedAt: NOW,
			personNameTitle: 'Sam Lee, Hiring Manager',
			method: 'Phone',
			employer: 'Datadog',
		});
		const after = await week();
		expect(after.summary.count).toBe(1);
		expect(after.suggested).toEqual([]);
		expect((await send('POST', `/api/dol/${s.id}/confirm`, {})).status).toBe(409);
	});

	it('confirm overrides use WS5 rules', async () => {
		const { send, suggest, rows } = await setup();
		const s = suggest('2027-01-14');
		const confirm = (body: unknown) => send('POST', `/api/dol/${s.id}/confirm`, body);
		expect((await confirm({ method: 'Carrier pigeon' })).status).toBe(400);
		expect((await confirm({ employer: '  ' })).status).toBe(400);
		expect((await confirm({ activity: 'x' })).status).toBe(400);
		expect((await confirm({ date: '2027-01-16' })).status).toBe(400); // future
		expect(rows()[0]?.state).toBe('suggested');
		expect((await send('POST', '/api/dol/999/confirm', {})).status).toBe(404);
	});

	it('dismiss deletes suggested; dismissing logged → 409', async () => {
		const { send, suggest, manual, rows, audits } = await setup();
		const s = suggest('2027-01-14');
		const logged = await manual({});
		expect((await send('POST', `/api/dol/${s.id}/dismiss`)).status).toBe(204);
		expect((await send('POST', `/api/dol/${logged.id}/dismiss`)).status).toBe(409);
		expect(rows().map((r) => r.id)).toEqual([logged.id]);
		expect(audits('dol.delete')).toHaveLength(0);
		expect((await send('POST', `/api/dol/${s.id}/dismiss`)).status).toBe(404);
	});

	it("future interview's suggestion is hidden until its date", async () => {
		const { week, suggest } = await setup();
		suggest('2027-01-16', 1);
		const today = suggest('2027-01-15', 2);
		const w = await week();
		expect(w.suggested.map((r) => r.id)).toEqual([today.id]);
		expect(w.summary.suggested.map((r) => r.id)).toEqual([today.id]);
		expect(w.summary.count).toBe(0);
	});

	it('cancelling an interview removes its suggestion; a logged row stays', async () => {
		const { send, rows, week } = await setup();
		const j = (await (
			await send('POST', '/api/jobs', { company: 'Datadog', title: 'Engineer' })
		).json()) as { id: number };
		const mk = async () =>
			(await (
				await send('POST', `/api/jobs/${j.id}/interviews`, {
					kind: 'technical',
					startsAt: '2027-01-14T15:00:00-05:00',
				})
			).json()) as { id: number };
		const one = await mk();
		const two = await mk();
		const twoRow = rows().find((r) => r.originId === two.id);
		await send('POST', `/api/dol/${twoRow?.id}/confirm`, { method: 'Zoom' });
		for (const iv of [one, two])
			expect(
				(await send('PATCH', `/api/interviews/${iv.id}`, { outcome: 'cancelled' })).status,
			).toBe(200);
		expect(rows()).toMatchObject([{ originId: two.id, state: 'logged' }]);
		expect((await week()).summary.count).toBe(1);
	});

	it("confirming a cancelled interview's suggestion → 409", async () => {
		const { db, send, rows } = await setup();
		const j = (await (
			await send('POST', '/api/jobs', { company: 'Datadog', title: 'Engineer' })
		).json()) as { id: number };
		await send('POST', `/api/jobs/${j.id}/interviews`, {
			kind: 'technical',
			startsAt: '2027-01-14T15:00:00-05:00',
		});
		// A suggestion that survived its interview's cancellation (e.g. older data).
		db.update(interview).set({ outcome: 'cancelled' }).run();
		const [s] = rows();
		expect((await send('POST', `/api/dol/${s?.id}/confirm`, {})).status).toBe(409);
		expect(rows()[0]?.state).toBe('suggested');
		// A pending interview's suggestion still confirms, once it has a real method.
		db.update(interview).set({ outcome: 'pending' }).run();
		expect((await send('POST', `/api/dol/${s?.id}/confirm`, {})).status).toBe(400);
		expect((await send('POST', `/api/dol/${s?.id}/confirm`, { method: 'Email' })).status).toBe(400);
		expect((await send('POST', `/api/dol/${s?.id}/confirm`, { method: 'Phone' })).status).toBe(200);
	});

	it('week hides suggestions whose interview was cancelled', async () => {
		const { db, send, rows, week } = await setup();
		const j = (await (
			await send('POST', '/api/jobs', { company: 'Datadog', title: 'Engineer' })
		).json()) as { id: number };
		await send('POST', `/api/jobs/${j.id}/interviews`, {
			kind: 'technical',
			startsAt: '2027-01-14T15:00:00-05:00',
		});
		expect((await week()).suggested).toHaveLength(1);
		// Simulate a cancelled interview whose suggestion survived (e.g. older data).
		db.update(interview).set({ outcome: 'cancelled' }).run();
		expect(rows()).toHaveLength(1);
		expect((await week()).suggested).toEqual([]);
	});

	it('collapse switch is stored per week and changes the count', async () => {
		const { send, manual, week, db } = await setup();
		await manual({ employer: 'Acme' });
		await manual({ employer: 'acme', date: '2027-01-13' });
		expect((await week()).summary).toMatchObject({
			count: 2,
			repeats: [{ employer: 'Acme', count: 2 }],
		});
		const put = (start: string, body: unknown) =>
			send('PUT', `/api/dol/weeks/${start}/collapse`, body);
		expect((await put('2027-01-12', { collapse: true })).status).toBe(400); // not a week start
		expect((await put('2027-01-11', { collapse: 'yes' })).status).toBe(400);
		expect((await put('2027-01-11', { collapse: true })).status).toBe(200);
		expect((await put('2027-01-11', { collapse: true })).status).toBe(200); // upsert
		const w = await week();
		expect(w.collapseRepeats).toBe(true);
		expect(w.summary.count).toBe(1);
		expect(db.select().from(dolWeek).all()).toEqual([
			{ weekStart: '2027-01-11', collapseRepeats: true, reportedWork: false },
		]);
	});

	it('reported work is stored per week and counts one, with no row or WS5 entry', async () => {
		const { send, manual, week, rows } = await setup();
		await manual({ employer: 'Acme', date: '2027-01-12' });
		await manual({ employer: 'Globex', date: '2027-01-13' });
		expect((await week('2027-01-13')).summary).toMatchObject({ count: 2, met: false });
		expect((await send('PUT', '/api/dol/weeks/2027-01-10/work', { worked: true })).status).toBe(
			400,
		);
		expect((await send('PUT', '/api/dol/weeks/2027-01-11/work', { worked: 'yes' })).status).toBe(
			400,
		);
		const on = await send('PUT', '/api/dol/weeks/2027-01-11/work', { worked: true });
		expect(on.status).toBe(200);
		const w = await week('2027-01-13');
		expect(w.summary).toMatchObject({ count: 3, reportedWork: true, met: true });
		expect(w.summary.ws5Rows).toHaveLength(2);
		expect(rows()).toHaveLength(2);
		// The collapse setting for the same week is left as it was.
		expect(w.collapseRepeats).toBe(false);
		// Other weeks aren't affected.
		expect((await week('2027-01-20')).summary).toMatchObject({ count: 0, reportedWork: false });
		await send('PUT', '/api/dol/weeks/2027-01-11/work', { worked: false });
		expect((await week('2027-01-13')).summary).toMatchObject({ count: 2, reportedWork: false });
	});

	it('a job moved from Offer to Withdrawn this week is an offer they refused', async () => {
		const { db, week } = await setup();
		const offer = statusByRole(db, 'offer').id;
		const withdrawn = statusByRole(db, 'withdrawn').id;
		const at = (iso: string) => Date.parse(iso);
		const refused = createJob(db, { title: 'Designer', company: 'Initech' }, NOW);
		setStatus(db, refused.id, offer, 'manual', at('2027-01-08T15:00:00Z'));
		setStatus(db, refused.id, withdrawn, 'manual', at('2027-01-13T15:00:00Z'));
		// Withdrawn without an offer, and a refusal Undo put back: neither counts.
		const applied = createJob(db, { title: 'Engineer', company: 'Globex' }, NOW);
		setStatus(db, applied.id, withdrawn, 'manual', at('2027-01-13T16:00:00Z'));
		const undone = createJob(db, { title: 'Lead', company: 'Hooli' }, NOW);
		setStatus(db, undone.id, offer, 'manual', at('2027-01-12T15:00:00Z'));
		setStatus(db, undone.id, withdrawn, 'manual', at('2027-01-13T17:00:00Z'));
		setStatus(db, undone.id, offer, 'undo', at('2027-01-13T17:05:00Z'));
		expect((await week()).refusedOffers).toEqual([
			{ jobId: refused.id, title: 'Designer', company: 'Initech', date: '2027-01-13' },
		]);
		// The week before has none.
		expect((await week('2027-01-08')).refusedOffers).toEqual([]);
	});

	it("other activities take their section's own choices, and something to name", async () => {
		const { send } = await setup();
		const post = (body: Record<string, unknown>) =>
			send('POST', '/api/dol', { type: 'other', date: '2027-01-13', ...body });
		const fair = await post({ section: 'job_fair', activity: 'Tech fair', choice: 'Yes' });
		expect(fair.status).toBe(201);
		expect(await fair.json()).toMatchObject({ choice: 'Yes', testActivity: '' });
		expect(
			(await post({ section: 'job_fair', activity: 'Tech fair', choice: 'Maybe' })).status,
		).toBe(400);
		const test = await post({
			section: 'test',
			activity: 'NYC Exam 1234',
			choice: 'Civil service exam',
			testActivity: 'Took the exam',
		});
		expect(test.status).toBe(201);
		expect(
			(await post({ section: 'job_search', activity: 'x', testActivity: 'Took the exam' })).status,
		).toBe(400);
		// An agency is named, with nothing else to describe.
		expect((await post({ section: 'agency', employer: 'Robert Half' })).status).toBe(201);
		expect((await post({ section: 'job_search' })).status).toBe(400);
		// An edit that would leave a choice from another section is refused; clearing it is fine.
		const { id } = (await (
			await post({ section: 'job_fair', activity: 'Expo', choice: 'No' })
		).json()) as DolRow;
		expect((await send('PATCH', `/api/dol/${id}`, { section: 'job_search' })).status).toBe(400);
		expect(
			(await send('PATCH', `/api/dol/${id}`, { section: 'job_search', choice: '' })).status,
		).toBe(200);
	});

	it('weeks run Monday to Sunday, even with an old week start sent in settings', async () => {
		const { send, manual, week } = await setup();
		await manual({ employer: 'Acme', date: '2027-01-12' });
		await manual({ employer: 'acme', date: '2027-01-13' });
		expect(
			(await send('PUT', '/api/dol/weeks/2027-01-11/collapse', { collapse: true })).status,
		).toBe(200);
		// A collapse for a week that doesn't start on a Monday is refused.
		expect(
			(await send('PUT', '/api/dol/weeks/2027-01-10/collapse', { collapse: true })).status,
		).toBe(400);
		const { dol } = (await (await send('GET', '/api/settings')).json()) as {
			dol: Record<string, unknown>;
		};
		expect((await send('PUT', '/api/settings', { dol: { ...dol, weekStartsOn: 0 } })).status).toBe(
			200,
		);
		for (const date of ['2027-01-11', '2027-01-13', '2027-01-17']) {
			const w = await week(date);
			expect([w.week.start, w.week.end, w.collapseRepeats, w.summary.count]).toEqual([
				'2027-01-11',
				'2027-01-17',
				true,
				1,
			]);
		}
	});
});

describe('DOL manual entries, edits and deletes', () => {
	it('manual employer entry without employer → 400', async () => {
		const { send, rows } = await setup();
		const post = (body: unknown) => send('POST', '/api/dol', body);
		const ok = { type: 'employer_contact', date: '2027-01-12', employer: 'Acme', method: 'Email' };
		expect((await post({ ...ok, employer: undefined })).status).toBe(400);
		expect((await post({ ...ok, employer: '   ' })).status).toBe(400);
		expect((await post({ ...ok, method: 'Telegram' })).status).toBe(400);
		expect((await post({ ...ok, date: '2027-01-16' })).status).toBe(400); // future
		expect((await post({ ...ok, activity: 'x' })).status).toBe(400);
		expect(rows()).toHaveLength(0);
		const res = await post(ok);
		expect(res.status).toBe(201);
		expect(await res.json()).toMatchObject({
			state: 'logged',
			origin: 'manual',
			loggedAt: NOW,
			personNameTitle: '',
			result: '',
		});
	});

	it('with DOL tracking off, a manual entry is refused with 404 and nothing is written', async () => {
		const { db, send, rows } = await setup();
		enableDol(db, false);
		const res = await send('POST', '/api/dol', {
			type: 'employer_contact',
			date: '2027-01-12',
			employer: 'Acme',
			method: 'Email',
		});
		expect(res.status).toBe(404);
		expect(rows()).toHaveLength(0);
	});

	it('manual other entry logs with activity text', async () => {
		const { send, rows, week } = await setup();
		expect((await send('POST', '/api/dol', { type: 'other', date: '2027-01-12' })).status).toBe(
			400,
		);
		const res = await send('POST', '/api/dol', {
			type: 'other',
			date: '2027-01-15',
			activity: 'Attended NYC career workshop',
		});
		expect(res.status).toBe(201);
		expect(rows()).toMatchObject([
			{
				type: 'other',
				state: 'logged',
				origin: 'manual',
				activity: 'Attended NYC career workshop',
				employer: '',
			},
		]);
		expect((await week()).summary.ws5Rows).toMatchObject([
			{ date: '2027-01-15', section: 'job_search', activity: 'Attended NYC career workshop' },
		]);
	});

	it('a chosen WS 5 section is saved when it fits the kind of row, and refused when not', async () => {
		const { send, rows, week } = await setup();
		const contact = {
			type: 'employer_contact',
			date: '2027-01-12',
			employer: 'Acme',
			method: 'Zoom',
		};
		// An agency visit isn't an employer contact.
		expect((await send('POST', '/api/dol', { ...contact, section: 'agency' })).status).toBe(400);
		const res = await send('POST', '/api/dol', {
			...contact,
			section: 'interview',
			employerAddress: '1 Main St',
		});
		expect(res.status).toBe(201);
		const id = (await res.json()).id;
		expect(rows()).toMatchObject([{ section: 'interview', employerAddress: '1 Main St' }]);
		expect((await week()).summary.ws5Rows).toMatchObject([{ section: 'interview' }]);
		// An edit may change the section within its kind only.
		expect((await send('PATCH', `/api/dol/${id}`, { section: 'job_fair' })).status).toBe(400);
		expect((await send('PATCH', `/api/dol/${id}`, { section: 'other' })).status).toBe(200);
		expect(rows()).toMatchObject([{ section: 'other' }]);
		// A preparation activity keeps where it happened.
		const fair = await send('POST', '/api/dol', {
			type: 'other',
			date: '2027-01-13',
			activity: 'Tech fair',
			employer: 'Javits Center',
			section: 'job_fair',
		});
		expect(fair.status).toBe(201);
		expect(await fair.json()).toMatchObject({ section: 'job_fair', employer: 'Javits Center' });
		// Work isn't a work search activity: the weekly questions ask about it, not the log.
		const work = { type: 'other', date: '2027-01-14', activity: 'Barista shift', section: 'work' };
		expect((await send('POST', '/api/dol', work)).status).toBe(400);
	});

	it('edit writes audit row with before/after', async () => {
		const { send, manual, audits, rows } = await setup();
		const r = await manual({ result: '' });
		const res = await send('PATCH', `/api/dol/${r.id}`, {
			result: 'Application submitted',
			date: '2027-01-13',
		});
		expect(res.status).toBe(200);
		expect(rows()[0]).toMatchObject({ result: 'Application submitted', date: '2027-01-13' });
		const [audit] = audits('dol.update');
		const detail = JSON.parse(audit?.detail ?? '{}');
		expect(detail.before).toMatchObject({ id: r.id, result: '', date: '2027-01-12' });
		expect(detail.after).toMatchObject({ id: r.id, result: 'Application submitted' });
		// Field rules per section; no future dates; suggested rows are confirmed, not edited.
		expect((await send('PATCH', `/api/dol/${r.id}`, { activity: 'x' })).status).toBe(400);
		expect((await send('PATCH', `/api/dol/${r.id}`, { method: 'Fax machine' })).status).toBe(400);
		expect((await send('PATCH', `/api/dol/${r.id}`, { date: '2027-01-20' })).status).toBe(400);
		expect((await send('PATCH', '/api/dol/999', { result: 'x' })).status).toBe(404);
		expect(audits('dol.update')).toHaveLength(1);
	});

	it('a row logged from a call note with no employer accepts one by edit', async () => {
		const { db, send, rows, week } = await setup();
		const r = recordDol(
			db,
			{
				type: 'employer_contact',
				state: 'logged',
				date: '2027-01-12',
				employer: '',
				personNameTitle: 'Priya Shah',
				method: 'Phone',
				origin: 'interaction',
				originId: 1,
			},
			NOW,
		);
		const res = await send('PATCH', `/api/dol/${r.id}`, { employer: 'Acme' });
		expect(res.status).toBe(200);
		expect(rows()[0]).toMatchObject({ employer: 'Acme', origin: 'interaction', state: 'logged' });
		expect((await week()).summary.ws5Rows.map((e) => e.employer)).toEqual(['Acme']);
		// Blank again is refused: the employer stays filled in.
		expect((await send('PATCH', `/api/dol/${r.id}`, { employer: ' ' })).status).toBe(400);
	});

	it('delete writes an audit row with the full row', async () => {
		const { send, manual, audits, rows, suggest } = await setup();
		const r = await manual({ position: 'Engineer' });
		const s = suggest('2027-01-14');
		expect((await send('DELETE', `/api/dol/${s.id}`)).status).toBe(409); // dismiss instead
		expect((await send('DELETE', `/api/dol/${r.id}`)).status).toBe(204);
		expect(rows().map((x) => x.id)).toEqual([s.id]);
		const detail = JSON.parse(audits('dol.delete')[0]?.detail ?? '{}');
		expect(detail).toEqual(r);
		expect((await send('DELETE', `/api/dol/${r.id}`)).status).toBe(404);
	});

	it('delete with attachment → 409', async () => {
		const { send, upload, manual, rows } = await setup();
		const r = await manual({});
		const res = await upload(`/api/dol/${r.id}/attachments`, 'proof.pdf', 'application/pdf', PDF);
		expect(res.status).toBe(201);
		expect((await send('DELETE', `/api/dol/${r.id}`)).status).toBe(409);
		expect(rows()).toHaveLength(1);
	});
});

describe('DOL attachments', () => {
	it('upload stores a uuid-named file and the week shows the count', async () => {
		const { upload, manual, week, uploads, db } = await setup();
		const r = await manual({});
		const res = await upload(`/api/dol/${r.id}/attachments`, '../../evil.png', 'image/png', PNG);
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: number; fileName: string; storedName?: string };
		expect(body).toMatchObject({ mime: 'image/png', size: PNG.length });
		expect(body.storedName).toBeUndefined();
		expect(body.fileName).not.toContain('/');
		const [stored] = db.select().from(attachment).all();
		expect(stored?.storedName).toMatch(/^[0-9a-f-]{36}$/);
		expect(uploads()).toEqual([stored?.storedName]);
		expect((await week()).rows[0]?.attachments).toHaveLength(1);
	});

	it('attachment rejects .exe and a .pdf whose bytes are not %PDF', async () => {
		const { upload, manual, db, suggest, dir } = await setup();
		const r = await manual({});
		const path = `/api/dol/${r.id}/attachments`;
		const MZ = new Uint8Array([0x4d, 0x5a, 0x90, 0]);
		expect((await upload(path, 'setup.exe', 'application/x-msdownload', MZ)).status).toBe(400);
		expect((await upload(path, 'proof.pdf', 'application/pdf', MZ)).status).toBe(400);
		expect((await upload(path, 'proof.pdf', 'image/png', PDF)).status).toBe(400); // claimed MIME
		expect((await upload(path, 'proof.png', 'image/png', PDF)).status).toBe(400); // magic bytes
		expect((await upload(path, 'proof.jpg', 'image/jpeg', PNG)).status).toBe(400);
		expect((await upload(path, 'empty.txt', 'text/plain', new Uint8Array())).status).toBe(400);
		expect(db.select().from(attachment).all()).toHaveLength(0);
		const s = suggest('2027-01-14');
		const onSuggested = await upload(
			`/api/dol/${s.id}/attachments`,
			'a.pdf',
			'application/pdf',
			PDF,
		);
		expect(onSuggested.status).toBe(409);
		expect((await upload('/api/dol/999/attachments', 'a.pdf', 'application/pdf', PDF)).status).toBe(
			404,
		);
		expect(readdirSync(dir)).not.toContain('uploads');
		const txt = new TextEncoder().encode('From: hr@acme.com\n');
		expect((await upload(path, 'note.txt', 'text/plain', txt)).status).toBe(201);
		expect((await upload(path, 'mail.eml', 'message/rfc822', txt)).status).toBe(201);
		const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
		expect((await upload(path, 'shot.jpeg', 'image/jpeg', JPG)).status).toBe(201);
	});

	it('a file of exactly 10 MB is accepted; one byte more → 413', async () => {
		const { upload, manual, db } = await setup();
		const r = await manual({});
		const path = `/api/dol/${r.id}/attachments`;
		const exact = new Uint8Array(10 * 1024 * 1024);
		exact.set(PDF);
		expect((await upload(path, 'exact.pdf', 'application/pdf', exact)).status).toBe(201);
		const over = new Uint8Array(10 * 1024 * 1024 + 1);
		over.set(PDF);
		const res = await upload(path, 'over.pdf', 'application/pdf', over);
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ error: 'too_large' });
		expect(db.select().from(attachment).all()).toHaveLength(1);
	});

	it('attachment of 11 MB → 413', async () => {
		const { upload, manual, db } = await setup();
		const r = await manual({});
		const big = new Uint8Array(11 * 1024 * 1024);
		big.set(PDF);
		const res = await upload(`/api/dol/${r.id}/attachments`, 'big.pdf', 'application/pdf', big);
		expect(res.status).toBe(413);
		expect(db.select().from(attachment).all()).toHaveLength(0);
		// Over 256 KB but under 10 MB is fine on this route.
		const mid = new Uint8Array(300 * 1024);
		mid.set(PDF);
		expect(
			(await upload(`/api/dol/${r.id}/attachments`, 'mid.pdf', 'application/pdf', mid)).status,
		).toBe(201);
	});

	it("week lists each logged row's attachments, and they download by id", async () => {
		const { send, upload, manual, week } = await setup();
		const r = await manual({});
		await upload(`/api/dol/${r.id}/attachments`, 'proof.pdf', 'application/pdf', PDF);
		const [listed] = (await week()).rows[0]?.attachments ?? [];
		expect(listed).toEqual({
			id: expect.any(Number),
			fileName: 'proof.pdf',
			mime: 'application/pdf',
			size: PDF.length,
			createdAt: NOW,
		});
		expect(listed).not.toHaveProperty('storedName');
		const res = await send('GET', `/api/attachments/${listed?.id}`);
		expect(res.status).toBe(200);
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
	});

	it('file names lose bidi controls', async () => {
		const { upload, manual } = await setup();
		const r = await manual({});
		// "invoice\u202Efdp.txt" would render as "invoicetxt.pdf".
		const res = await upload(
			`/api/dol/${r.id}/attachments`,
			'in\u202avo\u202eice\u2066fdp\u2069.txt',
			'text/plain',
			new TextEncoder().encode('hello'),
		);
		expect(res.status).toBe(201);
		expect(((await res.json()) as { fileName: string }).fileName).toBe('invoicefdp.txt');
	});

	it('download sets attachment disposition', async () => {
		const { send, upload, manual } = await setup();
		const r = await manual({});
		const up = await upload(
			`/api/dol/${r.id}/attachments`,
			'Offer letter "final" é.pdf',
			'application/pdf',
			PDF,
		);
		const { id } = (await up.json()) as { id: number };
		const res = await send('GET', `/api/attachments/${id}`);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('application/pdf');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		const cd = res.headers.get('content-disposition') ?? '';
		expect(cd.startsWith('attachment;')).toBe(true);
		expect(cd).toContain("filename*=UTF-8''Offer%20letter%20%22final%22%20%C3%A9.pdf");
		expect(cd).not.toMatch(/filename="[^"]*"[^;]/);
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
		expect((await send('GET', '/api/attachments/999')).status).toBe(404);
	});

	it('deleting an attachment removes row and file and writes an audit row', async () => {
		const { send, upload, manual, uploads, audits, db } = await setup();
		const r = await manual({});
		const up = await upload(`/api/dol/${r.id}/attachments`, 'p.pdf', 'application/pdf', PDF);
		const { id } = (await up.json()) as { id: number };
		expect((await send('DELETE', `/api/attachments/${id}`)).status).toBe(204);
		expect(db.select().from(attachment).all()).toHaveLength(0);
		expect(uploads()).toEqual([]);
		expect(JSON.parse(audits('attachment.delete')[0]?.detail ?? '{}')).toMatchObject({
			id,
			dolActivityId: r.id,
			fileName: 'p.pdf',
			mime: 'application/pdf',
		});
		expect((await send('DELETE', `/api/attachments/${id}`)).status).toBe(404);
		expect((await send('DELETE', `/api/dol/${r.id}`)).status).toBe(204);
	});
});

describe('upload route exemptions are narrow (R9)', () => {
	it('JSON-only 415 still applies to other routes; the upload route needs multipart', async () => {
		const { app, send, manual } = await setup();
		const res = await app.request('/api/dol', {
			method: 'POST',
			headers: { 'content-type': 'text/plain', origin: ORIGIN },
			body: 'hi',
		});
		expect(res.status).toBe(415);
		const r = await manual({});
		expect((await send('POST', `/api/dol/${r.id}/attachments`, { file: 'x' })).status).toBe(415);
	});

	it('multipart POST with a bad Origin to the upload route → 403', async () => {
		const { upload, manual } = await setup();
		const r = await manual({});
		const res = await upload(`/api/dol/${r.id}/attachments`, 'p.pdf', 'application/pdf', PDF, {
			origin: 'https://evil.example',
		});
		expect(res.status).toBe(403);
	});

	it('look-alike paths keep the 256 KB limit', async () => {
		const { upload, manual } = await setup();
		const r = await manual({});
		const body = new Uint8Array(300 * 1024);
		body.set(PDF);
		for (const path of [
			`/api/dol/${r.id}/attachments/x`,
			`/api/dol/${r.id}/attachmentsx`,
			`/api/dol/${r.id}/attachments/`,
			'/api/dol/abc/attachments',
			`/api/x/api/dol/${r.id}/attachments`,
		])
			expect((await upload(path, 'p.pdf', 'application/pdf', body)).status, path).toBe(413);
	});
});
