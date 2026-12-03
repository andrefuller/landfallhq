import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { JobDeletion } from '../../shared/api.js';
import { dateIn } from '../../shared/dates.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import {
	application,
	company,
	contact,
	dolActivity,
	draft,
	interaction,
	interview,
	job,
	jobContact,
	setting,
	status,
	tailoredDoc,
	tailoredDocVersion,
} from '../db/schema.js';
import { insertFact } from '../profile/repo.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { setStatus, statusByRole } from './repo.js';

const ORIGIN = 'http://localhost:8090';
const DAY = 86_400_000;

async function setup() {
	const db = tempDb();
	let now = 1_800_000_000_000;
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
		now: () => now,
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
	const mk = async (company = 'Datadog', title = 'Engineer') =>
		(await (await send('POST', '/api/jobs', { company, title })).json()) as {
			id: number;
			statusId: number;
		};
	return { db, send, mk, setNow: (n: number) => (now = n), now: () => now };
}

describe('job notes', () => {
	it('stores notes and rejects an over-long patch', async () => {
		const { send } = await setup();
		const res = await send('POST', '/api/jobs', {
			company: 'Datadog',
			title: 'Engineer',
			notes: 'Recruiter says remote',
		});
		const { id } = (await res.json()) as { id: number };
		const got = (await (await send('GET', `/api/jobs/${id}`)).json()) as { notes: string | null };
		expect(got.notes).toBe('Recruiter says remote');
		expect((await send('PATCH', `/api/jobs/${id}`, { notes: 'x'.repeat(10_001) })).status).toBe(
			400,
		);
	});
});

describe('empty optional text', () => {
	it('stores NULL for emptied notes and other optional text, not an empty string', async () => {
		const { db, send } = await setup();
		const res = await send('POST', '/api/jobs', {
			company: 'Datadog',
			title: 'Engineer',
			notes: '  ',
			location: '',
		});
		const { id } = (await res.json()) as { id: number };
		const row = () => db.select().from(job).where(eq(job.id, id)).get();
		expect(row()).toMatchObject({ notes: null, location: null });
		await send('PATCH', `/api/jobs/${id}`, {
			notes: 'Call back',
			location: 'NYC',
			description: 'Build',
			applyTarget: 'jobs@datadog.example',
			source: 'Referral',
		});
		await send('PATCH', `/api/jobs/${id}`, {
			notes: '',
			location: ' ',
			description: '',
			applyTarget: '',
			source: '',
		});
		expect(row()).toMatchObject({
			notes: null,
			location: null,
			description: null,
			applyTarget: null,
			source: null,
		});
	});
});

describe('jobs', () => {
	it('create job reuses company case-insensitively', async () => {
		const { db, mk } = await setup();
		await mk('Datadog');
		await mk('datadog', 'Other');
		expect(db.select().from(company).all()).toHaveLength(1);
		expect(db.select().from(job).all()).toHaveLength(2);
	});

	it('new job starts in Saved', async () => {
		const { db, mk } = await setup();
		expect((await mk()).statusId).toBe(statusByRole(db, 'saved').id);
	});

	it('startStatusId setting overrides', async () => {
		const { db, mk } = await setup();
		const screen = statusByRole(db, 'screen').id;
		db.insert(setting)
			.values({ key: 'pipeline', value: JSON.stringify({ startStatusId: screen }), updatedAt: 0 })
			.run();
		expect((await mk()).statusId).toBe(screen);
	});

	it('start status must be a visible, non-end status other than Applied', async () => {
		const { db, send } = await setup();
		const put = (startStatusId: number | null) =>
			send('PUT', '/api/settings', { pipeline: { startStatusId } });
		const hidden = (await (await send('POST', '/api/statuses', { label: 'Parked' })).json()) as {
			id: number;
		};
		await send('PATCH', `/api/statuses/${hidden.id}`, { hidden: true });
		for (const id of [
			statusByRole(db, 'applied').id,
			statusByRole(db, 'rejected').id,
			hidden.id,
			9999,
		]) {
			const res = await put(id);
			expect(res.status, `status ${id}`).toBe(400);
			expect(await res.json()).toEqual({ error: 'invalid_start_status' });
		}
		expect(
			db
				.select()
				.from(setting)
				.all()
				.find((s) => s.key === 'pipeline'),
		).toBeUndefined();

		const screen = statusByRole(db, 'screen').id;
		expect((await put(screen)).status).toBe(200);
		expect((await put(null)).status).toBe(200);
	});

	it('a start status later hidden or ended falls back to Saved', async () => {
		const { db, send, mk } = await setup();
		const screen = statusByRole(db, 'screen').id;
		await send('PUT', '/api/settings', { pipeline: { startStatusId: screen } });
		await send('PATCH', `/api/statuses/${screen}`, { hidden: true });
		expect((await mk()).statusId).toBe(statusByRole(db, 'saved').id);
		await send('PATCH', `/api/statuses/${screen}`, { hidden: false, isEnd: true });
		expect((await mk('Datadog', 'Two')).statusId).toBe(statusByRole(db, 'saved').id);
	});

	it('status change records an event and is idempotent', async () => {
		const { db, send, mk, setNow, now } = await setup();
		const j = await mk();
		const screen = statusByRole(db, 'screen').id;
		setNow(now() + 5 * DAY);
		expect((await send('POST', `/api/jobs/${j.id}/status`, { statusId: screen })).status).toBe(200);
		const again = await send('POST', `/api/jobs/${j.id}/status`, { statusId: screen });
		expect(again.status).toBe(200);
		const detail = (await (await send('GET', `/api/jobs/${j.id}`)).json()) as {
			statusId: number;
			lastActivityAt: number;
			history: { fromStatusId: number; toStatusId: number; reason: string }[];
		};
		expect(detail.statusId).toBe(screen);
		expect(detail.lastActivityAt).toBe(now());
		expect(detail.history).toHaveLength(1);
		expect(detail.history[0]).toMatchObject({
			fromStatusId: j.statusId,
			toStatusId: screen,
			reason: 'manual',
		});
	});

	it('applied status is refused (409 use_applied_flow)', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		const res = await send('POST', `/api/jobs/${j.id}/status`, {
			statusId: statusByRole(db, 'applied').id,
		});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'use_applied_flow' });
	});

	it('list gives a closed job the day it moved into its end status, and an open one none', async () => {
		const { db, send, mk, setNow, now } = await setup();
		const day = (ms: number) => dateIn(new Date(ms).toISOString(), 'America/New_York');
		const move = (id: number, role: string) =>
			send('POST', `/api/jobs/${id}/status`, { statusId: statusByRole(db, role).id });
		const open = await mk('Acme', 'Open');
		const rejected = await mk('Globex', 'Rejected once');
		const reclosed = await mk('Initech', 'Closed twice');
		const start = now();
		setNow(start + DAY);
		expect((await move(rejected.id, 'rejected')).status).toBe(200);
		expect((await move(reclosed.id, 'rejected')).status).toBe(200);
		setNow(start + 2 * DAY);
		expect((await move(reclosed.id, 'interviewing')).status).toBe(200);
		setNow(start + 5 * DAY);
		expect((await move(reclosed.id, 'ghosted')).status).toBe(200);
		// Added straight into an end status: no move recorded, so its last change counts.
		const direct = await mk('Umbrella', 'Never moved');
		db.update(job)
			.set({ statusId: statusByRole(db, 'ghosted').id, updatedAt: start + 3 * DAY })
			.where(eq(job.id, direct.id))
			.run();
		setNow(start + 9 * DAY);
		const { jobs } = (await (await send('GET', '/api/jobs')).json()) as {
			jobs: { id: number; closedOn: string | null }[];
		};
		const closedOn = (id: number) => jobs.find((j) => j.id === id)?.closedOn;
		expect(closedOn(open.id)).toBeNull();
		expect(closedOn(rejected.id)).toBe(day(start + DAY));
		expect(closedOn(reclosed.id)).toBe(day(start + 5 * DAY));
		expect(closedOn(direct.id)).toBe(day(start + 3 * DAY));
	});

	it('an undone move leaves a closed job its first closing day', async () => {
		const { db, send, mk, setNow, now } = await setup();
		const day = (ms: number) => dateIn(new Date(ms).toISOString(), 'America/New_York');
		const j = await mk('Globex', 'Rejected, then a slip');
		const start = now();
		setNow(start + DAY);
		await send('POST', `/api/jobs/${j.id}/status`, { statusId: statusByRole(db, 'rejected').id });
		// Moved off Rejected by mistake, then undone the same day.
		setStatus(db, j.id, statusByRole(db, 'interviewing').id, 'manual', start + 6 * DAY);
		setStatus(db, j.id, statusByRole(db, 'rejected').id, 'undo', start + 6 * DAY + 1000);
		setNow(start + 9 * DAY);
		const { jobs } = (await (await send('GET', '/api/jobs')).json()) as {
			jobs: { id: number; closedOn: string | null }[];
		};
		expect(jobs.find((x) => x.id === j.id)?.closedOn).toBe(day(start + DAY));
	});

	it('list returns daysQuiet from lastActivityAt', async () => {
		const { send, mk, setNow, now } = await setup();
		await mk();
		setNow(now() + 3 * DAY + 1000);
		const { jobs } = (await (await send('GET', '/api/jobs')).json()) as {
			jobs: {
				daysQuiet: number;
				nextStep: string | null;
				status: { label: string };
				company: { name: string };
			}[];
		};
		expect(jobs[0]).toMatchObject({
			daysQuiet: 3,
			nextStep: null,
			status: { label: 'Saved' },
			company: { name: 'Datadog' },
		});
	});

	it('PATCH updates, and unknown field or status → 400', async () => {
		const { send, mk } = await setup();
		const j = await mk();
		const ok = await send('PATCH', `/api/jobs/${j.id}`, { title: 'Staff', company: 'Acme' });
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ title: 'Staff' });
		expect((await send('PATCH', `/api/jobs/${j.id}`, { bogus: 1 })).status).toBe(400);
		expect((await send('PATCH', `/api/jobs/${j.id}`, { statusId: 1 })).status).toBe(400);
		expect((await send('PATCH', '/api/jobs/999', { title: 'x' })).status).toBe(404);
	});

	it("PATCH with only a website saves it on the job's company", async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		const res = await send('PATCH', `/api/jobs/${j.id}`, { website: 'https://datadoghq.com' });
		expect(res.status).toBe(200);
		expect(db.select().from(company).all()).toEqual([
			expect.objectContaining({ name: 'Datadog', website: 'https://datadoghq.com' }),
		]);
		// An explicit website replaces the one already stored.
		await send('PATCH', `/api/jobs/${j.id}`, { website: 'https://www.datadoghq.com' });
		expect(db.select().from(company).get()?.website).toBe('https://www.datadoghq.com');
		// With a company, the website goes on that company.
		await send('PATCH', `/api/jobs/${j.id}`, { company: 'Acme', website: 'https://acme.test' });
		expect(
			db
				.select()
				.from(company)
				.all()
				.map((c) => [c.name, c.website]),
		).toEqual([
			['Datadog', 'https://www.datadoghq.com'],
			['Acme', 'https://acme.test'],
		]);
	});

	it('description over 50 000 chars → 400', async () => {
		const { send } = await setup();
		// Over the 256 KB body limit would be 413; stay under it to hit the zod cap.
		const res = await send('POST', '/api/jobs', {
			company: 'A',
			title: 'B',
			description: 'x'.repeat(50_001),
		});
		expect(res.status).toBe(400);
		const ok = await send('POST', '/api/jobs', {
			company: 'A',
			title: 'B',
			description: 'x'.repeat(50_000),
		});
		expect(ok.status).toBe(201);
	});

	it('delete job keeps logged dol rows (employer unchanged) and drops suggested ones', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		const base = {
			type: 'employer_contact',
			date: '2026-11-02',
			origin: 'application',
			createdAt: 1,
			updatedAt: 1,
		} as const;
		const logged = db
			.insert(dolActivity)
			.values({ ...base, state: 'logged', employer: 'Datadog', jobId: j.id })
			.returning()
			.get();
		const suggested = db
			.insert(dolActivity)
			.values({ ...base, state: 'suggested', employer: 'Datadog', jobId: j.id })
			.returning()
			.get();
		expect((await send('DELETE', `/api/jobs/${j.id}`)).status).toBe(204);
		const rows = db.select().from(dolActivity).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: logged.id, employer: 'Datadog', jobId: null });
		expect(rows.some((r) => r.id === suggested.id)).toBe(false);
		expect((await send('DELETE', `/api/jobs/${j.id}`)).status).toBe(404);
	});

	it('counts what a delete removes, for the confirmation', async () => {
		const { db, send, mk } = await setup();
		const j = await mk();
		const other = await mk('Other Co');
		const empty = (await (await send('GET', `/api/jobs/${j.id}/deletion`)).json()) as JobDeletion;
		expect(empty).toEqual({
			interviews: 0,
			calendarEvents: 0,
			applications: 0,
			documents: 0,
			pdfs: 0,
			gmailDrafts: 0,
			drafts: 0,
			dolSuggested: 0,
			dolKept: 0,
			offer: false,
		});
		const iv = (calendarOwned: boolean, jobId = j.id) =>
			db
				.insert(interview)
				.values({
					jobId,
					round: 1,
					kind: 'phone_screen',
					calendarEventId: 'ev',
					calendarOwned,
					createdAt: 1,
				})
				.returning({ id: interview.id })
				.get().id;
		iv(true);
		iv(false); // a recruiter's invite: not the app's event, left in Calendar
		iv(true, other.id);
		const doc = db
			.insert(tailoredDoc)
			.values({ jobId: j.id, kind: 'resume', createdAt: 1 })
			.returning({ id: tailoredDoc.id })
			.get().id;
		const v = { docId: doc, content: {}, cause: 'ai', createdAt: 1 } as const;
		db.insert(tailoredDocVersion)
			.values([
				{ ...v, n: 1, pdfStoredName: 'a.pdf' },
				{ ...v, n: 2 },
			])
			.run();
		const d = {
			jobId: j.id,
			kind: 'follow_up',
			subject: 'Following up',
			body: 'Hi',
			createdAt: 1,
			updatedAt: 1,
		} as const;
		db.insert(draft)
			.values([
				{ ...d, state: 'in_gmail', gmailDraftId: 'g1' },
				{ ...d, state: 'dismissed', gmailDraftId: null },
			])
			.run();
		db.insert(dolActivity)
			.values({
				type: 'employer_contact',
				date: '2026-11-02',
				origin: 'manual',
				state: 'logged',
				employer: 'Datadog',
				jobId: j.id,
				createdAt: 1,
				updatedAt: 1,
			})
			.run();
		db.insert(dolActivity)
			.values({
				type: 'employer_contact',
				date: '2026-11-03',
				origin: 'manual',
				state: 'suggested',
				employer: 'Datadog',
				jobId: j.id,
				createdAt: 1,
				updatedAt: 1,
			})
			.run();
		const res = await send('GET', `/api/jobs/${j.id}/deletion`);
		expect(await res.json()).toEqual({
			interviews: 2,
			calendarEvents: 1,
			applications: 0,
			documents: 1,
			pdfs: 1,
			gmailDrafts: 1,
			drafts: 2,
			dolSuggested: 1,
			dolKept: 1,
			offer: false,
		});
		expect((await send('GET', '/api/jobs/999/deletion')).status).toBe(404);
	});
});

describe('last contact', () => {
	it('quiet days and the list order come from the last real contact, not when the job was added', async () => {
		const { db, send, mk, now } = await setup(); // 2027-01-15 in New York
		const emailed = await mk('A');
		const interviewed = await mk('B');
		const applied = await mk('C');
		const fresh = await mk('D');
		const ix = (jobId: number, kind: 'email' | 'note', date: string) =>
			db
				.insert(interaction)
				.values({ jobId, kind, direction: 'inbound', date, summary: 'x', createdAt: 1 })
				.run();
		ix(emailed.id, 'email', '2027-01-01');
		ix(emailed.id, 'note', '2027-01-14'); // a note to themselves isn't contact
		const iv = (startsAt: string, outcome: 'pending' | 'cancelled' = 'pending') =>
			db
				.insert(interview)
				.values({ jobId: interviewed.id, kind: 'technical', startsAt, outcome, createdAt: 1 })
				.run();
		iv('2027-01-10T15:00:00Z');
		iv('2027-01-13T15:00:00Z', 'cancelled');
		iv(new Date(now() + 3 * DAY).toISOString()); // still ahead
		db.insert(application).values({ jobId: applied.id, date: '2027-01-05', createdAt: 1 }).run();

		const jobs = (await (await send('GET', '/api/jobs')).json()) as {
			jobs: { id: number; lastContact: string; daysQuiet: number }[];
		};
		expect(jobs.jobs.map((j) => [j.id, j.lastContact, j.daysQuiet])).toEqual([
			[fresh.id, '2027-01-15', 0],
			[interviewed.id, '2027-01-10', 5],
			[applied.id, '2027-01-05', 10],
			[emailed.id, '2027-01-01', 14],
		]);
		// One job read alone gets the same answer as in the list, from its own rows only.
		for (const j of jobs.jobs) {
			const one = (await (await send('GET', `/api/jobs/${j.id}`)).json()) as {
				lastContact: string;
				daysQuiet: number;
			};
			expect([one.lastContact, one.daysQuiet]).toEqual([j.lastContact, j.daysQuiet]);
		}
	});
});

describe('statuses', () => {
	it("renaming 'Applied' keeps statusByRole('applied')", async () => {
		const { db, send } = await setup();
		const id = statusByRole(db, 'applied').id;
		const res = await send('PATCH', `/api/statuses/${id}`, { label: 'Submitted' });
		expect(res.status).toBe(200);
		expect(statusByRole(db, 'applied')).toMatchObject({ id, label: 'Submitted' });
	});

	it('reorder rejects non-permutation (400) and accepts a permutation', async () => {
		const { send } = await setup();
		const { statuses } = (await (await send('GET', '/api/statuses')).json()) as {
			statuses: { id: number }[];
		};
		const ids = statuses.map((s) => s.id);
		expect((await send('PUT', '/api/statuses/order', { ids: ids.slice(1) })).status).toBe(400);
		expect(
			(await send('PUT', '/api/statuses/order', { ids: [...ids.slice(1), ids[1]] })).status,
		).toBe(400);
		const reversed = [...ids].reverse();
		const res = await send('PUT', '/api/statuses/order', { ids: reversed });
		expect(res.status).toBe(200);
		const out = (await res.json()) as { statuses: { id: number }[] };
		expect(out.statuses.map((s) => s.id)).toEqual(reversed);
	});

	it('create, delete unused custom; in-use, start-status and built-in → 409', async () => {
		const { db, send, mk } = await setup();
		const created = (await (
			await send('POST', '/api/statuses', { label: 'Take-home' })
		).json()) as { id: number; role: null };
		expect(created.role).toBeNull();
		const j = await mk();
		await send('POST', `/api/jobs/${j.id}/status`, { statusId: created.id });
		const inUse = await send('DELETE', `/api/statuses/${created.id}`);
		expect(inUse.status).toBe(409);
		expect(await inUse.json()).toEqual({ error: 'status_in_use' });

		const builtIn = await send('DELETE', `/api/statuses/${statusByRole(db, 'offer').id}`);
		expect(builtIn.status).toBe(409);
		expect(await builtIn.json()).toEqual({ error: 'status_has_role' });

		const spare = (await (await send('POST', '/api/statuses', { label: 'Spare' })).json()) as {
			id: number;
		};
		db.insert(setting)
			.values({ key: 'pipeline', value: JSON.stringify({ startStatusId: spare.id }), updatedAt: 0 })
			.run();
		const start = await send('DELETE', `/api/statuses/${spare.id}`);
		expect(start.status).toBe(409);
		expect(await start.json()).toEqual({ error: 'status_in_use' });

		const free = (await (await send('POST', '/api/statuses', { label: 'Free' })).json()) as {
			id: number;
		};
		expect((await send('DELETE', `/api/statuses/${free.id}`)).status).toBe(204);
		expect(
			db
				.select()
				.from(status)
				.all()
				.some((s) => s.id === free.id),
		).toBe(false);
	});

	it('PATCH status with unknown field → 400', async () => {
		const { db, send } = await setup();
		const id = statusByRole(db, 'saved').id;
		expect((await send('PATCH', `/api/statuses/${id}`, { role: null })).status).toBe(400);
	});

	it('re-validates a stored fit against current facts on read', async () => {
		const { db, send, mk } = await setup();
		const a = insertFact(db, { kind: 'about', text: 'x' }, 'manual', null, 1);
		const b = insertFact(db, { kind: 'about', text: 'y' }, 'manual', null, 1);
		const j = await mk();
		const req = (id: number, factIds: number[]) => ({
			text: `r${id}`,
			kind: 'must' as const,
			result: 'met' as const,
			factIds,
			note: 'AI note',
			downgraded: false,
		});
		db.update(job)
			.set({ fitScore: 100, fitBreakdown: { requirements: [req(1, [a.id]), req(2, [b.id])] } })
			.run();
		await send('DELETE', `/api/profile/facts/${a.id}`);
		const got = (await (await send('GET', `/api/jobs/${j.id}`)).json()) as {
			fitScore: number;
			fitBreakdown: { requirements: { result: string; note: string; downgraded: boolean }[] };
		};
		expect(got.fitBreakdown.requirements[0]).toMatchObject({
			result: 'missing',
			note: '',
			downgraded: true,
		});
		expect(got.fitBreakdown.requirements[1]?.result).toBe('met');
		expect(got.fitScore).toBe(50);
		const list = (await (await send('GET', '/api/jobs')).json()) as {
			jobs: { fitScore: number }[];
		};
		expect(list.jobs[0]?.fitScore).toBe(50);
	});

	it('PATCH returns the same checked fit as GET', async () => {
		const { db, send, mk } = await setup();
		const a = insertFact(db, { kind: 'about', text: 'x' }, 'manual', null, 1);
		const j = await mk();
		db.update(job)
			.set({
				fitScore: 100,
				fitBreakdown: {
					requirements: [
						{
							text: 'r1',
							kind: 'must',
							result: 'met',
							factIds: [a.id],
							note: 'AI note',
							downgraded: false,
						},
					],
				},
			})
			.run();
		await send('DELETE', `/api/profile/facts/${a.id}`);
		const patched = (await (await send('PATCH', `/api/jobs/${j.id}`, { title: 'New' })).json()) as {
			fitScore: number;
			fitBreakdown: { requirements: { result: string; downgraded: boolean }[] };
		};
		expect(patched.fitBreakdown.requirements[0]).toMatchObject({
			result: 'missing',
			downgraded: true,
		});
		expect(patched.fitScore).toBe(0);
		expect(patched).toEqual(await (await send('GET', `/api/jobs/${j.id}`)).json());
	});
});

describe('people on the jobs list', () => {
	it("lists each job's linked contacts by name with their roles, and none as an empty array", async () => {
		const { db, send, mk } = await setup();
		const a = await mk('A');
		const b = await mk('B');
		const add = (name: string) =>
			db.insert(contact).values({ name, createdAt: 1 }).returning({ id: contact.id }).get().id;
		const zed = add('Zed Zhou');
		const amy = add('Amy Adams');
		db.insert(jobContact).values({ jobId: a.id, contactId: zed, role: 'recruiter' }).run();
		db.insert(jobContact).values({ jobId: a.id, contactId: amy, role: null }).run();
		const res = (await (await send('GET', '/api/jobs')).json()) as {
			jobs: { id: number; people: unknown[] }[];
		};
		expect(res.jobs.find((j) => j.id === a.id)?.people).toEqual([
			{ id: amy, name: 'Amy Adams', role: null },
			{ id: zed, name: 'Zed Zhou', role: 'recruiter' },
		]);
		expect(res.jobs.find((j) => j.id === b.id)?.people).toEqual([]);
	});
});
