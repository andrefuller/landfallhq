import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { ThreadApplied, ThreadApply, ThreadReview } from '../../shared/thread.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import type { Db } from '../db/client.js';
import {
	company,
	contact,
	dolActivity,
	interaction,
	interview,
	job,
	jobContact,
	jobStatusEvent,
	status,
	task,
} from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';
import type { ThreadExtract } from './extract.js';
import { buildThreadReview } from './review.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2026-11-06T15:00:00Z');
const PASTE_DATE = '2026-11-06';

const NORTHWIND_AI = JSON.parse(
	readFileSync(new URL('./fixtures/northwind.ai.json', import.meta.url), 'utf8'),
) as ThreadExtract;

async function setup() {
	const db = tempDb();
	enableDol(db);
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const background: (() => Promise<void>)[] = [];
	const app = createApp({
		db,
		config,
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		background: (j) => background.push(j),
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const post = (path: string, body: unknown) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: JSON.stringify(body),
		});
	const apply = (body: unknown) => post('/api/paste/thread/apply', body);
	return { db, apply, post, background };
}

/** The apply body the review sheet sends with its default ticks (agency, websites, rejection, DOL unticked). */
function defaultTicks(r: ThreadReview): ThreadApply {
	const body: ThreadApply = {
		interactions: r.interactions.map(({ dateFlagged: _f, kind: _k, ...i }) => i),
		dol: [],
	};
	if (r.contact)
		body.contact =
			r.contact.existingId === null
				? { id: null, create: r.contact.draft }
				: {
						id: r.contact.existingId,
						set: Object.fromEntries(r.contact.fill.map((f) => [f, r.contact?.draft[f]])),
					};
	if (r.employer) body.employer = { id: r.employer.existingId, name: r.employer.name };
	if (r.job)
		body.job =
			r.job.existingId === null
				? {
						id: null,
						create: {
							title: r.job.title,
							...(r.job.location ? { location: r.job.location } : {}),
							...(r.job.workMode ? { workMode: r.job.workMode } : {}),
							...(r.job.notes ? { notes: r.job.notes } : {}),
						},
					}
				: { id: r.job.existingId, set: {}, ...(r.job.notes ? { appendNotes: r.job.notes } : {}) };
	if (r.job && r.contact) body.jobRole = r.jobRole;
	if (r.task) body.task = r.task;
	if (r.interview?.date && r.interview.time)
		body.interview = {
			kind: r.interview.kind,
			date: r.interview.date,
			time: r.interview.time,
			people: r.interview.people,
			location: r.interview.location,
		};
	return body;
}

const northwindBody = (db: Db) =>
	defaultTicks(buildThreadReview(db, NORTHWIND_AI, { pasteDate: PASTE_DATE }));

const counts = (db: Db) => ({
	contact: db.select().from(contact).all().length,
	company: db.select().from(company).all().length,
	job: db.select().from(job).all().length,
	jobContact: db.select().from(jobContact).all().length,
	interaction: db.select().from(interaction).all().length,
	task: db.select().from(task).all().length,
	interview: db.select().from(interview).all().length,
	dol: db.select().from(dolActivity).all().length,
	statusEvent: db.select().from(jobStatusEvent).all().length,
});

const statusOf = (db: Db, jobId: number) =>
	db
		.select({ role: status.role })
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.id, jobId))
		.get()?.role;

const base = {
	contact: { id: null, create: { name: 'Jordan Lee', company: 'Northwind Ads' } },
	employer: { id: null, name: 'Northwind Ads' },
	job: { id: null, create: { title: 'Staff Full Stack Engineer' } },
	interactions: [] as ThreadApply['interactions'],
	dol: [] as ThreadApply['dol'],
} satisfies ThreadApply;

describe('POST /api/paste/thread/apply', () => {
	it('confirms the Northwind review with the default ticks: exactly the ticked items', async () => {
		const { db, apply } = await setup();
		const res = await apply(northwindBody(db));
		expect(res.status).toBe(200);
		const out = (await res.json()) as ThreadApplied;
		expect(out.created).toEqual({ interactions: 1, dol: 0, task: true, interview: false });
		expect(counts(db)).toEqual({
			contact: 1,
			company: 1,
			job: 1,
			jobContact: 1,
			interaction: 1,
			task: 1,
			interview: 0,
			dol: 0,
			statusEvent: 0,
		});
		const co = db.select().from(company).get();
		expect(co?.name).toBe('Northwind Ads');
		const c = db.select().from(contact).get();
		expect(c).toMatchObject({ id: out.contactId, name: 'Jordan Lee', companyId: co?.id });
		const j = db.select().from(job).get();
		expect(j).toMatchObject({
			id: out.jobId,
			title: 'Staff Full Stack Engineer (frontend focus)',
			source: 'thread',
			lastActivityAt: NOW,
		});
		expect(j?.notes).toContain('$2B');
		expect(statusOf(db, out.jobId ?? 0)).toBe('saved');
		expect(db.select().from(jobContact).get()).toEqual({
			jobId: out.jobId,
			contactId: out.contactId,
			role: 'recruiter',
		});
		expect(db.select().from(interaction).get()).toMatchObject({
			contactId: out.contactId,
			jobId: out.jobId,
			kind: 'message',
			channel: 'linkedin',
			direction: 'inbound',
			date: PASTE_DATE,
		});
		expect(db.select().from(task).get()).toMatchObject({
			contactId: out.contactId,
			jobId: out.jobId,
			dueDate: null,
		});
	});

	it('leaves out unticked items: no task, no link', async () => {
		const { db, apply } = await setup();
		const { task: _t, jobRole: _r, ...body } = northwindBody(db);
		expect((await apply(body)).status).toBe(200);
		expect(counts(db)).toMatchObject({ task: 0, jobContact: 0, contact: 1, job: 1 });
	});

	it('with DOL tracking off, ticked DOL rows are not logged and not counted', async () => {
		const { db, apply } = await setup();
		enableDol(db, false);
		const res = await apply({
			...base,
			interactions: [
				{
					key: 'm0',
					date: '2026-11-02',
					channel: 'email',
					direction: 'outbound',
					summary: 'Replied',
				},
			],
			dol: [
				{
					interactionKey: 'm0',
					date: '2026-11-02',
					position: 'Staff Full Stack Engineer',
					employer: 'Northwind Ads',
					personNameTitle: 'Jordan Lee',
					method: 'Email',
					contactInfo: '',
					result: '',
				},
			],
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as ThreadApplied).created.dol).toBe(0);
		expect(db.select().from(interaction).all()).toHaveLength(1);
		expect(db.select().from(dolActivity).all()).toEqual([]);
	});

	it('logs one DOL row per ticked action, each linked to its own interaction', async () => {
		const { db, apply } = await setup();
		const res = await apply({
			...base,
			interactions: [
				{
					key: 'm0',
					date: '2026-11-02',
					channel: 'email',
					direction: 'outbound',
					summary: 'Replied',
				},
				{ key: 'm1', date: '2026-11-04', channel: 'phone', direction: 'outbound', summary: 'Call' },
			],
			dol: [
				{
					interactionKey: 'm0',
					date: '2026-11-02',
					position: 'Staff Full Stack Engineer',
					employer: 'Northwind Ads',
					personNameTitle: 'Jordan Lee',
					method: 'Email',
					contactInfo: '',
					result: '',
				},
				{
					interactionKey: 'm1',
					date: '2026-11-04',
					position: 'Staff Full Stack Engineer',
					employer: 'Northwind Ads',
					personNameTitle: 'Jordan Lee',
					method: 'Phone',
					contactInfo: '',
					result: '',
				},
			],
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as ThreadApplied).created.dol).toBe(2);
		const ints = db.select().from(interaction).orderBy(interaction.id).all();
		expect(ints.map((i) => i.kind)).toEqual(['email', 'call']);
		const rows = db.select().from(dolActivity).orderBy(dolActivity.id).all();
		expect(rows).toHaveLength(2);
		rows.forEach((r, i) => {
			expect(r).toMatchObject({
				state: 'logged',
				origin: 'interaction',
				originId: ints[i]?.id,
				date: ints[i]?.date,
				loggedAt: NOW,
				jobId: ints[i]?.jobId,
			});
		});
	});

	it('dates a DOL row by its interaction, whatever date the row was sent with', async () => {
		const { db, apply } = await setup();
		const res = await apply({
			...base,
			interactions: [
				{ key: 'm0', date: '2026-11-02', channel: 'email', direction: 'outbound', summary: 'Sent' },
			],
			dol: [
				{
					interactionKey: 'm0',
					date: '2026-11-05',
					position: '',
					employer: 'Northwind Ads',
					personNameTitle: '',
					method: 'Email',
					contactInfo: '',
					result: '',
				},
			],
		});
		expect(res.status).toBe(200);
		expect(db.select().from(dolActivity).get()?.date).toBe('2026-11-02');
	});

	it('logs an inbound call: a call they took is something they did', async () => {
		const { db, apply } = await setup();
		const res = await apply({
			...base,
			interactions: [
				{ key: 'm0', date: '2026-11-04', channel: 'phone', direction: 'inbound', summary: 'Call' },
			],
			dol: [
				{
					interactionKey: 'm0',
					date: '2026-11-04',
					position: '',
					employer: 'Northwind Ads',
					personNameTitle: '',
					method: 'Phone',
					contactInfo: '',
					result: '',
				},
			],
		});
		expect(res.status).toBe(200);
		expect(counts(db).dol).toBe(1);
	});

	it('two identical interactions in one paste are one row, so the second DOL row adds nothing', async () => {
		const { db, apply } = await setup();
		const same = { date: '2026-11-02', channel: 'email', direction: 'outbound', summary: 'Sent' };
		const dolRow = (interactionKey: string) => ({
			interactionKey,
			date: '2026-11-02',
			position: '',
			employer: 'Northwind Ads',
			personNameTitle: '',
			method: 'Email',
			contactInfo: '',
			result: '',
		});
		const res = await apply({
			...base,
			interactions: [
				{ key: 'm0', ...same },
				{ key: 'm1', ...same },
			],
			dol: [dolRow('m0'), dolRow('m1')],
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as ThreadApplied).created).toMatchObject({
			interactions: 1,
			dol: 1,
		});
		expect(counts(db)).toMatchObject({ interaction: 1, dol: 1 });
	});

	it('reuses an open job of the employer over a rejected one with the same title', async () => {
		const { db, apply } = await setup();
		const first = (await (await apply({ ...base, rejection: true })).json()) as ThreadApplied;
		expect(statusOf(db, first.jobId ?? 0)).toBe('rejected');
		const coId = db.select().from(job).get()?.companyId ?? 0;
		const open = db
			.insert(job)
			.values({
				companyId: coId,
				title: 'Staff Full Stack Engineer',
				statusId: db.select().from(status).where(eq(status.role, 'saved')).get()?.id ?? 0,
				createdAt: NOW,
				updatedAt: NOW,
				lastActivityAt: NOW,
			})
			.returning()
			.get();
		const out = (await (await apply(base)).json()) as ThreadApplied;
		expect(out.jobId).toBe(open.id);
	});

	it('reuses the newest closed job when the employer has no open one, so a second Confirm adds no job', async () => {
		const { db, apply } = await setup();
		const body = { ...base, rejection: true as const };
		const first = (await (await apply(body)).json()) as ThreadApplied;
		const second = (await (await apply(body)).json()) as ThreadApplied;
		expect(second.jobId).toBe(first.jobId);
		expect(counts(db).job).toBe(1);
	});

	it('creates no DOL row when none is ticked, even for an outbound message', async () => {
		const { db, apply } = await setup();
		await apply({
			...base,
			interactions: [
				{ key: 'm0', date: PASTE_DATE, channel: 'email', direction: 'outbound', summary: 'Sent' },
			],
		});
		expect(counts(db)).toMatchObject({ interaction: 1, dol: 0 });
	});

	it('re-matches at write time: applying the same create twice reuses the contact and job and fills only empty fields', async () => {
		const { db, apply } = await setup();
		const first = { ...base, job: { id: null, create: { title: 'Staff Full Stack Engineer' } } };
		const a = (await (await apply(first)).json()) as ThreadApplied;
		const second = {
			...base,
			contact: {
				id: null,
				create: { name: 'Jordan Lee', company: 'Northwind Ads', title: 'Sourcer', email: 'j@n.ex' },
			},
			job: {
				id: null,
				create: {
					title: 'Staff Full Stack Engineer (frontend focus)',
					location: 'Remote',
					notes: 'Claims',
				},
			},
		};
		const b = (await (await apply(second)).json()) as ThreadApplied;
		expect(b.contactId).toBe(a.contactId);
		expect(b.jobId).toBe(a.jobId);
		expect(counts(db)).toMatchObject({ contact: 1, job: 1, company: 1 });
		expect(db.select().from(contact).get()).toMatchObject({ title: 'Sourcer', email: 'j@n.ex' });
		expect(db.select().from(job).get()).toMatchObject({
			title: 'Staff Full Stack Engineer',
			location: 'Remote',
			notes: 'Claims',
		});
		// A third apply never overwrites a field that now has a value.
		await apply({
			...base,
			contact: { id: null, create: { name: 'Jordan Lee', company: 'Northwind Ads', title: 'CEO' } },
			job: { id: null, create: { title: 'Staff Full Stack Engineer', location: 'NYC' } },
		});
		expect(db.select().from(contact).get()?.title).toBe('Sourcer');
		expect(db.select().from(job).get()?.location).toBe('Remote');
	});

	it('re-matches a new contact without company text through the ticked employer', async () => {
		const { db, apply } = await setup();
		const body = { ...base, contact: { id: null, create: { name: 'Jordan Lee' } } };
		const a = (await (await apply(body)).json()) as ThreadApplied;
		const b = (await (await apply(body)).json()) as ThreadApplied;
		expect(b.contactId).toBe(a.contactId);
		expect(counts(db).contact).toBe(1);
	});

	it('reuses a contact added by hand between the review and the apply', async () => {
		const { db, apply, post } = await setup();
		const res = await post('/api/contacts', { name: 'Jordan Lee', company: 'Northwind Ads' });
		const added = (await res.json()) as { id: number };
		const out = (await (
			await apply({ ...base, contact: { id: null, create: { name: 'Jordan Lee' } } })
		).json()) as ThreadApplied;
		expect(out.contactId).toBe(added.id);
		expect(counts(db).contact).toBe(1);
	});

	it('a second Confirm of the same body creates nothing more', async () => {
		const { db, apply } = await setup();
		const dolRow = (key: string, date: string, method: 'Email' | 'Phone') => ({
			interactionKey: key,
			date,
			position: 'Staff Full Stack Engineer',
			employer: 'Northwind Ads',
			personNameTitle: 'Jordan Lee',
			method,
			contactInfo: '',
			result: '',
		});
		const body = {
			...base,
			jobRole: 'recruiter',
			interactions: [
				{
					key: 'm0',
					date: '2026-11-02',
					channel: 'email',
					direction: 'outbound',
					summary: 'Replied',
				},
				{ key: 'm1', date: '2026-11-04', channel: 'phone', direction: 'outbound', summary: 'Call' },
			],
			task: { title: 'Send availability', dueDate: null },
			dol: [dolRow('m0', '2026-11-02', 'Email'), dolRow('m1', '2026-11-04', 'Phone')],
		};
		const first = (await (await apply(body)).json()) as ThreadApplied;
		expect(first.created).toEqual({ interactions: 2, dol: 2, task: true, interview: false });
		const after = counts(db);
		const res = await apply(body);
		expect(res.status).toBe(200);
		const second = (await res.json()) as ThreadApplied;
		expect(second.created).toEqual({ interactions: 0, dol: 0, task: false, interview: false });
		expect(counts(db)).toEqual(after);
	});

	it('does not reuse a job whose title only shares a word prefix', async () => {
		const { db, apply } = await setup();
		await apply({ ...base, job: { id: null, create: { title: 'Staff Engineering Manager' } } });
		await apply({ ...base, job: { id: null, create: { title: 'Staff Engineer' } } });
		expect(counts(db).job).toBe(2);
	});

	it('appends notes to an existing job', async () => {
		const { db, apply } = await setup();
		const a = (await (
			await apply({ ...base, job: { id: null, create: { title: 'X', notes: 'Old' } } })
		).json()) as ThreadApplied;
		await apply({ ...base, job: { id: a.jobId, appendNotes: 'New', set: { location: 'Remote' } } });
		expect(db.select().from(job).get()).toMatchObject({ notes: 'Old\n\nNew', location: 'Remote' });
	});

	it('creates a phone screen at the zoned time and moves the new job to Recruiter Screen', async () => {
		const { db, apply } = await setup();
		const res = await apply({
			...base,
			interview: {
				kind: 'phone_screen',
				date: '2026-11-10',
				time: '10:30',
				people: 'Jordan Lee',
			},
		});
		expect(res.status).toBe(200);
		const out = (await res.json()) as ThreadApplied;
		expect(out.created.interview).toBe(true);
		expect(db.select().from(interview).get()).toMatchObject({
			jobId: out.jobId,
			kind: 'phone_screen',
			startsAt: '2026-11-10T15:30:00.000Z',
			durationMin: 60,
			people: 'Jordan Lee',
		});
		expect(statusOf(db, out.jobId ?? 0)).toBe('screen');
		expect(db.select().from(dolActivity).all()).toEqual([
			expect.objectContaining({ state: 'suggested', origin: 'interview', date: '2026-11-10' }),
		]);
	});

	it('a second Confirm does not create the interview again', async () => {
		const { db, apply } = await setup();
		const body = {
			...base,
			interview: { kind: 'phone_screen', date: '2026-11-10', time: '10:30' },
		};
		expect(((await (await apply(body)).json()) as ThreadApplied).created.interview).toBe(true);
		const second = (await (await apply(body)).json()) as ThreadApplied;
		expect(second.created.interview).toBe(false);
		expect(counts(db)).toMatchObject({ interview: 1, dol: 1 });
	});

	it('moves the job to Rejected with a manual event when the rejection is ticked', async () => {
		const { db, apply } = await setup();
		const out = (await (await apply({ ...base, rejection: true })).json()) as ThreadApplied;
		expect(statusOf(db, out.jobId ?? 0)).toBe('rejected');
		expect(db.select().from(jobStatusEvent).all()).toEqual([
			expect.objectContaining({ jobId: out.jobId, reason: 'manual', at: NOW }),
		]);
	});

	it('records a ticked website as evidence and starts enrichment only after the commit', async () => {
		const { db, apply, background } = await setup();
		await apply({
			...base,
			employer: { id: null, name: 'Northwind Ads', website: 'https://northwind.example' },
		});
		expect(db.select().from(company).get()).toMatchObject({
			website: 'https://northwind.example',
			websiteSource: 'evidence',
		});
		expect(background).toHaveLength(1);
	});

	it('links the contact to the agency when one is ticked', async () => {
		const { db, apply } = await setup();
		const res = await apply({ ...base, agency: { id: null, name: 'Talent Co' } });
		expect(res.status).toBe(200);
		const out = (await res.json()) as ThreadApplied;
		const agency = db.select().from(company).where(eq(company.name, 'Talent Co')).get();
		const c = db
			.select()
			.from(contact)
			.where(eq(contact.id, out.contactId ?? 0))
			.get();
		expect(c?.companyId).toBe(agency?.id);
	});

	describe('refuses with 400 and writes nothing', () => {
		const bad: [string, (b: typeof base) => unknown][] = [
			[
				'a DOL row naming a missing interactionKey',
				(b) => ({
					...b,
					interactions: [
						{ key: 'm0', date: PASTE_DATE, channel: 'email', direction: 'outbound', summary: 'x' },
					],
					dol: [
						{
							interactionKey: 'm9',
							date: PASTE_DATE,
							position: '',
							employer: 'Northwind Ads',
							personNameTitle: '',
							method: 'Email',
							contactInfo: '',
							result: '',
						},
					],
				}),
			],
			[
				'a future interaction date',
				(b) => ({
					...b,
					interactions: [
						{ key: 'm0', date: '2026-11-07', channel: 'email', direction: 'inbound', summary: 'x' },
					],
				}),
			],
			[
				'an interview with no job',
				({ job: _j, ...b }) => ({
					...b,
					interview: { kind: 'technical', date: '2026-11-10', time: '10:00' },
				}),
			],
			['a rejection with no job', ({ job: _j, ...b }) => ({ ...b, rejection: true })],
			['an unknown job id', (b) => ({ ...b, job: { id: 999, set: {} } })],
			[
				'a DOL row that cites an inbound message (H2)',
				(b) => ({
					...b,
					interactions: [
						{ key: 'm0', date: PASTE_DATE, channel: 'email', direction: 'inbound', summary: 'x' },
					],
					dol: [
						{
							interactionKey: 'm0',
							date: PASTE_DATE,
							position: '',
							employer: 'Northwind Ads',
							personNameTitle: '',
							method: 'Email',
							contactInfo: '',
							result: '',
						},
					],
				}),
			],
			[
				'a DOL row that cites an inbound LinkedIn message (H2)',
				(b) => ({
					...b,
					interactions: [
						{
							key: 'm0',
							date: PASTE_DATE,
							channel: 'linkedin',
							direction: 'inbound',
							summary: 'x',
						},
					],
					dol: [
						{
							interactionKey: 'm0',
							date: PASTE_DATE,
							position: '',
							employer: 'Northwind Ads',
							personNameTitle: '',
							method: 'Email',
							contactInfo: '',
							result: '',
						},
					],
				}),
			],
			[
				'two interactions with the same key',
				(b) => ({
					...b,
					interactions: [
						{ key: 'm0', date: PASTE_DATE, channel: 'email', direction: 'inbound', summary: 'x' },
						{ key: 'm0', date: PASTE_DATE, channel: 'email', direction: 'inbound', summary: 'y' },
					],
				}),
			],
			[
				'a future DOL date',
				(b) => ({
					...b,
					interactions: [
						{ key: 'm0', date: PASTE_DATE, channel: 'email', direction: 'outbound', summary: 'x' },
					],
					dol: [
						{
							interactionKey: 'm0',
							date: '2026-11-07',
							position: '',
							employer: 'Northwind Ads',
							personNameTitle: '',
							method: 'Email',
							contactInfo: '',
							result: '',
						},
					],
				}),
			],
			['a new job with no employer', ({ employer: _e, ...b }) => b],
			['a job link with no contact', ({ contact: _c, ...b }) => ({ ...b, jobRole: 'recruiter' })],
			['an unknown employer id', (b) => ({ ...b, employer: { id: 999, name: 'Gone' } })],
			['an unknown agency id', (b) => ({ ...b, agency: { id: 999, name: 'Gone' } })],
			['an unknown contact id', (b) => ({ ...b, contact: { id: 999, set: {} } })],
		];
		it('notes that would pass 10,000 characters once appended', async () => {
			const { db, apply } = await setup();
			const a = (await (
				await apply({
					...base,
					job: { id: null, create: { title: 'X', notes: 'n'.repeat(9_990) } },
				})
			).json()) as ThreadApplied;
			const before = counts(db);
			const res = await apply({
				...base,
				job: { id: a.jobId, set: {}, appendNotes: 'more than ten' },
			});
			expect(res.status).toBe(400);
			expect(counts(db)).toEqual(before);
			expect(db.select().from(job).get()?.notes).toHaveLength(9_990);
		});

		for (const [name, make] of bad)
			it(name, async () => {
				const { db, apply } = await setup();
				const before = counts(db);
				expect((await apply(make(base))).status).toBe(400);
				expect(counts(db)).toEqual(before);
			});
	});
});
