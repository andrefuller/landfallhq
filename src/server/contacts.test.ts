import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { DolRow } from '../shared/api.js';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import { contactByEmail } from './contacts/match.js';
import {
	auditLog,
	company,
	contact,
	dolActivity,
	interaction,
	job,
	status,
	task,
} from './db/schema.js';
import { createSecretStore } from './secrets.js';
import { enableDol, keyA, tempDb } from './test/helpers.js';

// The response fields these tests read; everything else is checked with toMatchObject.
type Body = {
	dol: DolRow;
	interaction: { id: number };
	suggestedTask: unknown;
	interactions: { summary: string }[];
	contacts: unknown[];
	tasks: { title: string }[];
	jobs: { nextStep: string | null }[];
	doneAt: number | null;
	phone: string | null;
	nextStep: string | null;
};

const ORIGIN = 'http://localhost:8090';
const NOW = 1_800_000_000_000; // 2027-01-15 in New York
const TODAY = '2027-01-15';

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
	const post = async <T = Body>(path: string, body: unknown) =>
		(await (await send('POST', path, body)).json()) as T;
	const mkJob = (title = 'Engineer') =>
		post<{ id: number }>('/api/jobs', { company: 'Datadog', title });
	const mkContact = (extra: Record<string, unknown> = {}) =>
		post<{ id: number }>('/api/contacts', {
			name: 'Sam Lee',
			title: 'Technical Recruiter',
			email: 'sam@example.com',
			...extra,
		});
	return { db, send, post, mkJob, mkContact };
}

describe('interaction channel and contact booking link', () => {
	it('defaults channel from kind, keeps an explicit channel and direction', async () => {
		const { post } = await setup();
		const base = { date: TODAY, summary: 'x', countsForDol: false };
		const a = await post<{ interaction: Record<string, unknown> }>('/api/interactions', {
			...base,
			kind: 'email',
		});
		expect(a.interaction).toMatchObject({ channel: 'email', direction: null });
		const b = await post<{ interaction: Record<string, unknown> }>('/api/interactions', {
			...base,
			kind: 'message',
			channel: 'linkedin',
			direction: 'inbound',
		});
		expect(b.interaction).toMatchObject({ channel: 'linkedin', direction: 'inbound' });
	});

	it('round-trips bookingUrl', async () => {
		const { send, mkContact } = await setup();
		const { id } = await mkContact({ bookingUrl: 'https://cal.example.com/sam' });
		const got = (await (await send('GET', `/api/contacts/${id}`)).json()) as Record<
			string,
			unknown
		>;
		expect(got).toMatchObject({ bookingUrl: 'https://cal.example.com/sam', companyId: null });
	});
});

describe('contacts linked to companies', () => {
	const companyOf = (db: Awaited<ReturnType<typeof setup>>['db'], id: number) =>
		db.select().from(contact).where(eq(contact.id, id)).get()?.companyId;

	it('links company text to an existing company, case-insensitively, and never creates one', async () => {
		const { db, mkContact } = await setup();
		const acme = db.insert(company).values({ name: 'Acme' }).returning().get();
		const a = await mkContact({ company: 'ACME' });
		const b = await mkContact({ company: 'Nobody' });
		expect(companyOf(db, a.id)).toBe(acme.id);
		expect(companyOf(db, b.id)).toBeNull();
		expect(
			db
				.select()
				.from(company)
				.all()
				.map((c) => c.name),
		).toEqual(['Acme']);
	});

	it('re-links on PATCH when company changes, and unlinks when it no longer matches', async () => {
		const { db, send, mkContact } = await setup();
		const acme = db.insert(company).values({ name: 'Acme' }).returning().get();
		const { id } = await mkContact({ company: 'Nobody' });
		await send('PATCH', `/api/contacts/${id}`, { company: ' acme ' });
		expect(companyOf(db, id)).toBe(acme.id);
		await send('PATCH', `/api/contacts/${id}`, { company: 'Other' });
		expect(companyOf(db, id)).toBeNull();
	});

	it('links contacts saved before their company existed once that company is created', async () => {
		const { db, send, mkContact } = await setup();
		const early = await mkContact({ company: ' acme ' });
		const other = await mkContact({ company: 'Globex' });
		const elsewhere = db.insert(company).values({ name: 'Initech' }).returning().get();
		const pinned = await mkContact({ company: 'Initech' });
		db.update(contact).set({ company: 'Acme' }).where(eq(contact.id, pinned.id)).run();
		expect(companyOf(db, early.id)).toBeNull();
		const res = await send('POST', '/api/jobs', { company: 'ACME', title: 'Engineer' });
		const made = (await res.json()) as { companyId: number };
		expect(companyOf(db, early.id)).toBe(made.companyId);
		expect(companyOf(db, other.id)).toBeNull();
		// A contact already linked to another company keeps that link.
		expect(companyOf(db, pinned.id)).toBe(elsewhere.id);
	});

	it('returns logoUrl on list and detail for a linked company with a logo, else null', async () => {
		const { db, send, mkContact } = await setup();
		db.insert(company)
			.values({ name: 'Acme', logoStoredName: 'x.png', logoMime: 'image/png', logoUpdatedAt: 7 })
			.run();
		const withLogo = await mkContact({ company: 'Acme' });
		const without = await mkContact({ company: 'Nobody' });
		const list = (await (await send('GET', '/api/contacts')).json()) as {
			contacts: { id: number; logoUrl: string | null }[];
		};
		const url = (id: number) => list.contacts.find((c) => c.id === id)?.logoUrl;
		expect(url(withLogo.id)).toMatch(/^\/api\/companies\/\d+\/logo\?v=7$/);
		expect(url(without.id)).toBeNull();
		const detail = (await (await send('GET', `/api/contacts/${withLogo.id}`)).json()) as {
			logoUrl: string | null;
		};
		expect(detail.logoUrl).toBe(url(withLogo.id));
	});
});

describe('contact list jobs', () => {
	it('lists each contact with its own linked jobs and roles, none for an unlinked one', async () => {
		const { send, mkJob, mkContact } = await setup();
		const a = await mkContact({ name: 'Ann' });
		const b = await mkContact({ name: 'Bob' });
		const c = await mkContact({ name: 'Cy' });
		const j1 = await mkJob('First');
		const j2 = await mkJob('Second');
		// Linked newest job first: the lists still come back in job order.
		await send('PUT', `/api/jobs/${j2.id}/contacts/${a.id}`, { role: 'interviewer' });
		await send('PUT', `/api/jobs/${j1.id}/contacts/${a.id}`, { role: 'recruiter' });
		await send('PUT', `/api/jobs/${j2.id}/contacts/${b.id}`, { role: 'hiring_manager' });
		const list = (await (await send('GET', '/api/contacts')).json()) as {
			contacts: { id: number; jobs: unknown[] }[];
		};
		const jobsOf = (id: number) => list.contacts.find((x) => x.id === id)?.jobs;
		expect(jobsOf(a.id)).toEqual([
			{ id: j1.id, title: 'First', company: 'Datadog', role: 'recruiter', closed: false },
			{ id: j2.id, title: 'Second', company: 'Datadog', role: 'interviewer', closed: false },
		]);
		expect(jobsOf(b.id)).toEqual([
			{ id: j2.id, title: 'Second', company: 'Datadog', role: 'hiring_manager', closed: false },
		]);
		expect(jobsOf(c.id)).toEqual([]);
		const detail = (await (await send('GET', `/api/contacts/${a.id}`)).json()) as {
			jobs: { id: number }[];
		};
		expect(detail.jobs.map((j) => j.id)).toEqual([j1.id, j2.id]);
	});
});

describe('deleting an activity entry', () => {
	it('deletes it and writes everything it said to the audit log', async () => {
		const { db, send, mkJob, mkContact } = await setup();
		const j = await mkJob();
		const c = await mkContact();
		const made = (await (
			await send('POST', '/api/interactions', {
				contactId: c.id,
				jobId: j.id,
				kind: 'note',
				date: TODAY,
				summary: 'Sent resume v4 to Sam',
				countsForDol: false,
			})
		).json()) as Body;
		const id = made.interaction.id;
		expect((await send('DELETE', `/api/interactions/${id}`)).status).toBe(204);
		expect(db.select().from(interaction).where(eq(interaction.id, id)).get()).toBeUndefined();
		const log = db.select().from(auditLog).where(eq(auditLog.action, 'activity.delete')).all();
		expect(log).toHaveLength(1);
		expect(log[0]?.actor).toBe('user');
		expect(JSON.parse(log[0]?.detail ?? '{}')).toMatchObject({
			interactionId: id,
			jobId: j.id,
			contactId: c.id,
			kind: 'note',
			date: TODAY,
			summary: 'Sent resume v4 to Sam',
		});
		expect((await send('DELETE', `/api/interactions/${id}`)).status).toBe(404);
	});

	it('refuses one a DOL row was logged from, and changes nothing', async () => {
		const { db, send, mkJob, mkContact } = await setup();
		const j = await mkJob();
		const c = await mkContact();
		const made = (await (
			await send('POST', '/api/interactions', {
				contactId: c.id,
				jobId: j.id,
				kind: 'call',
				date: TODAY,
				summary: 'Intro call',
				countsForDol: true,
			})
		).json()) as Body;
		const r = await send('DELETE', `/api/interactions/${made.interaction.id}`);
		expect(r.status).toBe(409);
		expect(await r.json()).toEqual({ error: 'dol_logged' });
		expect(db.select().from(interaction).all()).toHaveLength(1);
		expect(db.select().from(auditLog).where(eq(auditLog.action, 'activity.delete')).all()).toEqual(
			[],
		);
	});
});

describe("changing an activity entry's person or job", () => {
	async function made(extra: Record<string, unknown> = {}) {
		const ctx = await setup();
		const j = await ctx.mkJob();
		const dan = await ctx.mkContact({ name: 'Dan', email: 'dan@example.com' });
		const steven = await ctx.mkContact({ name: 'Steven', email: 'steven@example.com' });
		const res = (await (
			await ctx.send('POST', '/api/interactions', {
				contactId: dan.id,
				kind: 'call',
				date: '2027-01-04',
				summary: 'Intro call with Steven',
				countsForDol: false,
				...extra,
			})
		).json()) as Body;
		const id = res.interaction.id;
		const patch = (body: unknown) => ctx.send('PATCH', `/api/interactions/${id}`, body);
		const row = () => ctx.db.select().from(interaction).where(eq(interaction.id, id)).get();
		return { ...ctx, j, dan, steven, id, patch, row };
	}

	it("moves it in place: same entry, date and text; the job's last activity is left alone", async () => {
		const { db, j, dan, steven, id, patch, row } = await made();
		const before = row();
		const lastActivity = db.select().from(job).where(eq(job.id, j.id)).get()?.lastActivityAt;
		const r = await patch({ contactId: steven.id, jobId: j.id });
		expect(r.status).toBe(200);
		expect(row()).toEqual({ ...before, contactId: steven.id, jobId: j.id });
		expect(db.select().from(job).where(eq(job.id, j.id)).get()?.lastActivityAt).toBe(lastActivity);
		const log = db.select().from(auditLog).where(eq(auditLog.action, 'activity.edit')).all();
		expect(log).toHaveLength(1);
		expect(JSON.parse(log[0]?.detail ?? '{}')).toEqual({
			interactionId: id,
			from: { contactId: dan.id, jobId: null },
			to: { contactId: steven.id, jobId: j.id },
		});
		// One field alone changes only that one; null clears it.
		await patch({ jobId: null });
		expect(row()).toMatchObject({ contactId: steven.id, jobId: null });
	});

	it('refuses to leave it with neither, or to point it at nothing', async () => {
		const { send, dan, j, patch, row } = await made();
		expect((await patch({ contactId: null })).status).toBe(400);
		expect((await patch({ contactId: 999 })).status).toBe(400);
		expect((await patch({ jobId: 999 })).status).toBe(400);
		expect((await patch({ jobId: j.id, extra: 1 })).status).toBe(400);
		expect(row()).toMatchObject({ contactId: dan.id, jobId: null });
		expect((await send('PATCH', '/api/interactions/999', { jobId: j.id })).status).toBe(404);
	});

	it('refuses one a DOL row came from, and changes nothing', async () => {
		const { db, j, dan, steven, patch, row } = await made({ countsForDol: true, jobId: undefined });
		const r = await patch({ contactId: steven.id, jobId: j.id });
		expect(r.status).toBe(409);
		expect(await r.json()).toEqual({ error: 'dol_tied' });
		expect(row()).toMatchObject({ contactId: dan.id, jobId: null });
		expect(db.select().from(auditLog).where(eq(auditLog.action, 'activity.edit')).all()).toEqual(
			[],
		);
	});
});

describe('interactions and DOL', () => {
	it('whitespace-only nextSteps count as empty', async () => {
		const { send } = await setup();
		const res = await send('POST', '/api/interactions', {
			kind: 'note',
			date: TODAY,
			summary: 'x',
			nextSteps: '   ',
			countsForDol: false,
		});
		expect(res.status).toBe(201);
		expect(((await res.json()) as Body).suggestedTask).toBeUndefined();
	});

	it('countsForDol logs one employer_contact with mapped WS5 fields', async () => {
		const { db, send, mkJob, mkContact } = await setup();
		const j = await mkJob();
		const c = await mkContact();
		const res = await send('POST', '/api/interactions', {
			contactId: c.id,
			jobId: j.id,
			kind: 'call',
			date: TODAY,
			summary: 'Intro call',
			countsForDol: true,
			result: 'Phone screen next week',
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as Body;
		expect(body.dol).toMatchObject({
			type: 'employer_contact',
			state: 'logged',
			origin: 'interaction',
			originId: body.interaction.id,
			jobId: j.id,
			date: TODAY,
			position: 'Engineer',
			employer: 'Datadog',
			personNameTitle: 'Sam Lee, Technical Recruiter',
			method: 'Phone',
			contactInfo: 'sam@example.com',
			result: 'Phone screen next week',
		});
		expect(db.select().from(dolActivity).all()).toHaveLength(1);
	});

	it('with DOL tracking off, countsForDol logs the interaction and returns dol null', async () => {
		const { db, send, mkJob, mkContact } = await setup();
		enableDol(db, false);
		const j = await mkJob();
		const c = await mkContact();
		const res = await send('POST', '/api/interactions', {
			contactId: c.id,
			jobId: j.id,
			kind: 'call',
			date: TODAY,
			summary: 'Intro call',
			countsForDol: true,
		});
		expect(res.status).toBe(201);
		expect(((await res.json()) as Body).dol).toBeNull();
		expect(db.select().from(interaction).all()).toHaveLength(1);
		expect(db.select().from(dolActivity).all()).toEqual([]);
	});

	it.each([
		['email', 'Email'],
		['meeting', 'In person'],
		// A message could be any channel: left blank for them to pick.
		['message', ''],
	])('%s maps to "%s"', async (kind, method) => {
		const { send, mkContact } = await setup();
		const c = await mkContact();
		const body = (await (
			await send('POST', '/api/interactions', {
				contactId: c.id,
				kind,
				date: TODAY,
				summary: 'x',
				countsForDol: true,
			})
		).json()) as Body;
		expect(body.dol.method).toBe(method);
		expect(body.dol.employer).toBe('');
	});

	it('countsForDol false → no DOL row; note + countsForDol → 400', async () => {
		const { db, send, mkContact } = await setup();
		const c = await mkContact();
		const ok = await send('POST', '/api/interactions', {
			contactId: c.id,
			kind: 'call',
			date: TODAY,
			summary: 'x',
			countsForDol: false,
		});
		expect(ok.status).toBe(201);
		expect(((await ok.json()) as Body).dol).toBeNull();
		const note = await send('POST', '/api/interactions', {
			contactId: c.id,
			kind: 'note',
			date: TODAY,
			summary: 'x',
			countsForDol: true,
		});
		expect(note.status).toBe(400);
		expect(db.select().from(dolActivity).all()).toHaveLength(0);
		expect(db.select().from(interaction).all()).toHaveLength(1);
	});

	it('countsForDol without job or contact → 400; future date → 400; missing refs → 400', async () => {
		const { send } = await setup();
		const base = { kind: 'call', date: TODAY, summary: 'x', countsForDol: true };
		expect((await send('POST', '/api/interactions', base)).status).toBe(400);
		const c = await send('POST', '/api/interactions', { ...base, contactId: 999 });
		expect(c.status).toBe(400);
		const j = await send('POST', '/api/interactions', { ...base, jobId: 999 });
		expect(j.status).toBe(400);
		const f = await send('POST', '/api/interactions', {
			...base,
			countsForDol: false,
			date: '2027-01-16',
		});
		expect(f.status).toBe(400);
	});

	it("unknown contact fields stay ''; empty strings fall through", async () => {
		const { send, mkContact } = await setup();
		const bare = await mkContact({ name: 'Pat', title: undefined, email: undefined });
		const a = (await (
			await send('POST', '/api/interactions', {
				contactId: bare.id,
				kind: 'call',
				date: TODAY,
				summary: 'x',
				countsForDol: true,
			})
		).json()) as Body;
		expect(a.dol.contactInfo).toBe('');
		expect(a.dol.personNameTitle).toBe('Pat');
		expect(a.dol.result).toBe('');
		const phone = await mkContact({ email: '', phone: '555-1212' });
		const b = (await (
			await send('POST', '/api/interactions', {
				contactId: phone.id,
				kind: 'call',
				date: TODAY,
				summary: 'x',
				countsForDol: true,
			})
		).json()) as Body;
		expect(b.dol.contactInfo).toBe('555-1212');
	});

	it('job-only interaction leaves person and contact info empty', async () => {
		const { send, mkJob } = await setup();
		const j = await mkJob();
		const body = (await (
			await send('POST', '/api/interactions', {
				jobId: j.id,
				kind: 'email',
				date: TODAY,
				summary: 'x',
				countsForDol: true,
			})
		).json()) as Body;
		expect(body.dol).toMatchObject({ personNameTitle: '', contactInfo: '', employer: 'Datadog' });
	});

	it('nextSteps returns suggestedTask and creates no task', async () => {
		const { db, send, mkContact } = await setup();
		const c = await mkContact();
		const body = (await (
			await send('POST', '/api/interactions', {
				contactId: c.id,
				kind: 'call',
				date: TODAY,
				summary: 'x',
				nextSteps: 'Send resume',
				countsForDol: false,
			})
		).json()) as Body;
		expect(body.suggestedTask).toEqual({ title: 'Send resume' });
		expect(db.select().from(task).all()).toHaveLength(0);
	});

	it('job lastActivityAt updates on interaction', async () => {
		const { db, send, mkJob } = await setup();
		const j = await mkJob();
		db.update(job).set({ lastActivityAt: 5 }).run();
		await send('POST', '/api/interactions', {
			jobId: j.id,
			kind: 'note',
			date: TODAY,
			summary: 'x',
			countsForDol: false,
		});
		expect(db.select().from(job).get()?.lastActivityAt).toBe(NOW);
	});

	it('GET /api/interactions filters and validates refs', async () => {
		const { send, mkJob, mkContact } = await setup();
		const j = await mkJob();
		const c = await mkContact();
		await send('POST', '/api/interactions', {
			jobId: j.id,
			contactId: c.id,
			kind: 'note',
			date: TODAY,
			summary: 'x',
			countsForDol: false,
		});
		const list = (await (await send('GET', `/api/interactions?jobId=${j.id}`)).json()) as Body;
		expect(list.interactions).toHaveLength(1);
		expect((await send('GET', '/api/interactions?jobId=999')).status).toBe(400);
		expect((await send('GET', '/api/interactions?contactId=999')).status).toBe(400);
	});

	it('deleting a contact keeps its interactions and DOL rows', async () => {
		const { db, send, mkContact } = await setup();
		const c = await mkContact();
		await send('POST', '/api/interactions', {
			contactId: c.id,
			kind: 'call',
			date: TODAY,
			summary: 'x',
			countsForDol: true,
		});
		expect((await send('DELETE', `/api/contacts/${c.id}`)).status).toBe(204);
		expect(db.select().from(interaction).get()?.contactId).toBeNull();
		expect(db.select().from(dolActivity).get()?.personNameTitle).toBe(
			'Sam Lee, Technical Recruiter',
		);
	});
});

describe('contacts', () => {
	it('CRUD, job links and detail', async () => {
		const { db, send, mkJob, mkContact } = await setup();
		const j = await mkJob();
		const c = await mkContact();
		expect((await send('POST', '/api/contacts', { name: '' })).status).toBe(400);
		expect(
			(await send('PUT', `/api/jobs/${j.id}/contacts/${c.id}`, { role: 'recruiter' })).status,
		).toBe(200);
		expect(
			(await send('PUT', `/api/jobs/${j.id}/contacts/${c.id}`, { role: 'interviewer' })).status,
		).toBe(200);
		expect((await send('PUT', `/api/jobs/999/contacts/${c.id}`, { role: 'other' })).status).toBe(
			404,
		);
		expect((await send('PUT', `/api/jobs/${j.id}/contacts/${c.id}`, { role: 'boss' })).status).toBe(
			400,
		);
		await send('POST', '/api/interactions', {
			contactId: c.id,
			kind: 'call',
			date: '2027-01-10',
			summary: 'old',
			countsForDol: false,
		});
		await send('POST', '/api/interactions', {
			contactId: c.id,
			kind: 'call',
			date: TODAY,
			summary: 'new',
			countsForDol: false,
		});
		await send('POST', '/api/tasks', { title: 'Follow up', contactId: c.id });
		const list = (await (await send('GET', '/api/contacts')).json()) as Body;
		expect(list.contacts[0]).toMatchObject({
			name: 'Sam Lee',
			lastInteractionDate: TODAY,
			jobs: [
				{ id: j.id, title: 'Engineer', company: 'Datadog', role: 'interviewer', closed: false },
			],
		});
		// A job in an end status is marked closed, so the list can hide its people.
		const withdrawn = db.select().from(status).where(eq(status.role, 'withdrawn')).get();
		db.update(job).set({ statusId: withdrawn?.id }).where(eq(job.id, j.id)).run();
		const after = (await (await send('GET', '/api/contacts')).json()) as Body;
		expect(after.contacts[0].jobs).toMatchObject([{ id: j.id, closed: true }]);
		const detail = (await (await send('GET', `/api/contacts/${c.id}`)).json()) as Body;
		expect(detail.interactions.map((i: { summary: string }) => i.summary)).toEqual(['new', 'old']);
		expect(detail.tasks).toHaveLength(1);
		expect(detail.jobs).toHaveLength(1);
		const patched = await send('PATCH', `/api/contacts/${c.id}`, { phone: '555' });
		expect(((await patched.json()) as Body).phone).toBe('555');
		expect((await send('DELETE', `/api/jobs/${j.id}/contacts/${c.id}`)).status).toBe(204);
		expect((await send('GET', '/api/contacts/999')).status).toBe(404);
	});
});

describe('other emails', () => {
	type Emails = { id: number; email: string | null; otherEmails: string[] };
	it('are saved without repeats or the main address, and found like it', async () => {
		const { db, send, post } = await setup();
		const dan = await post<Emails>('/api/contacts', {
			name: 'Dan',
			email: 'dan@old.test',
			otherEmails: [' Dan@New.test ', 'dan@new.test', 'DAN@old.test'],
		});
		expect(dan.otherEmails).toEqual(['Dan@New.test']);
		expect(contactByEmail(db, 'dan@new.test')).toBe(dan.id);
		const patch = async (body: unknown) =>
			(await (await send('PATCH', `/api/contacts/${dan.id}`, body)).json()) as Emails;
		expect(
			(await patch({ email: 'dan@new.test', otherEmails: ['dan@old.test'] })).otherEmails,
		).toEqual(['dan@old.test']);
		// Making an other address the main one doesn't keep it twice.
		expect(await patch({ email: 'dan@old.test' })).toMatchObject({
			email: 'dan@old.test',
			otherEmails: [],
		});
		expect((await patch({ otherEmails: [] })).otherEmails).toEqual([]);
	});

	it('refuses anything that is not an email address', async () => {
		const { send, mkContact } = await setup();
		const c = await mkContact();
		const res = await send('PATCH', `/api/contacts/${c.id}`, { otherEmails: ['dan@'] });
		expect(res.status).toBe(400);
		expect(
			(await send('POST', '/api/contacts', { name: 'X', otherEmails: ['x.test'] })).status,
		).toBe(400);
	});
});

describe('tasks', () => {
	it('CRUD, done toggling and open filter', async () => {
		const { send, post } = await setup();
		const t = await post<{ id: number }>('/api/tasks', { title: 'A', dueDate: TODAY });
		await post('/api/tasks', { title: 'B' });
		expect((await send('POST', '/api/tasks', { title: '' })).status).toBe(400);
		expect((await send('POST', '/api/tasks', { title: 'x', jobId: 999 })).status).toBe(400);
		const done = (await (await send('PATCH', `/api/tasks/${t.id}`, { done: true })).json()) as Body;
		expect(done.doneAt).toBe(NOW);
		const open = (await (await send('GET', '/api/tasks?open=1')).json()) as Body;
		expect(open.tasks.map((x: { title: string }) => x.title)).toEqual(['B']);
		const all = (await (await send('GET', '/api/tasks')).json()) as Body;
		expect(all.tasks).toHaveLength(2);
		const undone = (await (
			await send('PATCH', `/api/tasks/${t.id}`, { done: false })
		).json()) as Body;
		expect(undone.doneAt).toBeNull();
		expect((await send('PATCH', '/api/tasks/999', { title: 'z' })).status).toBe(404);
		expect((await send('DELETE', `/api/tasks/${t.id}`)).status).toBe(204);
	});

	it('moves a whole task to one job or one person, never both', async () => {
		const { send, mkJob, mkContact, post } = await setup();
		const j = await mkJob();
		const c = await mkContact();
		const t = await post<{ id: number }>('/api/tasks', { title: 'Follow up', jobId: j.id });
		const patch = async (body: unknown) => send('PATCH', `/api/tasks/${t.id}`, body);

		const toPerson = (await (await patch({ jobId: null, contactId: c.id })).json()) as Body;
		expect(toPerson).toMatchObject({ jobId: null, contactId: c.id, title: 'Follow up' });
		const toJob = (await (await patch({ jobId: j.id })).json()) as Body;
		expect(toJob).toMatchObject({ jobId: j.id, contactId: null });

		expect((await patch({ jobId: j.id, contactId: c.id })).status).toBe(400);
		expect((await patch({ jobId: 999, contactId: null })).status).toBe(400);
		expect((await patch({ jobId: null, contactId: 999 })).status).toBe(400);
	});
});

describe('job detail and nextStep', () => {
	it('detail carries contacts, interactions, tasks; nextStep is the earliest-due open task', async () => {
		const { send, post, mkJob, mkContact } = await setup();
		const j = await mkJob();
		const c = await mkContact();
		await send('PUT', `/api/jobs/${j.id}/contacts/${c.id}`, { role: 'recruiter' });
		await post('/api/interactions', {
			jobId: j.id,
			kind: 'note',
			date: '2027-01-10',
			summary: 'older',
			countsForDol: false,
		});
		await post('/api/interactions', {
			jobId: j.id,
			kind: 'note',
			date: TODAY,
			summary: 'newer',
			countsForDol: false,
		});
		await post('/api/tasks', { title: 'Undated', jobId: j.id });
		await post('/api/tasks', { title: 'Later', jobId: j.id, dueDate: '2027-02-01' });
		const soon = await post<{ id: number }>('/api/tasks', {
			title: 'Soon',
			jobId: j.id,
			dueDate: '2027-01-20',
		});
		const detail = (await (await send('GET', `/api/jobs/${j.id}`)).json()) as Body;
		expect(detail.nextStep).toBe('Soon');
		expect(detail.contacts).toMatchObject([{ id: c.id, name: 'Sam Lee', role: 'recruiter' }]);
		expect(detail.interactions.map((i: { summary: string }) => i.summary)).toEqual([
			'newer',
			'older',
		]);
		expect(detail.tasks).toHaveLength(3);
		await send('PATCH', `/api/tasks/${soon.id}`, { done: true });
		const list = (await (await send('GET', '/api/jobs')).json()) as Body;
		expect(list.jobs[0].nextStep).toBe('Later');
	});

	it('nextStep is null with no open tasks', async () => {
		const { send, mkJob } = await setup();
		const j = await mkJob();
		const detail = (await (await send('GET', `/api/jobs/${j.id}`)).json()) as Body;
		expect(detail.nextStep).toBeNull();
		expect(detail.contacts).toEqual([]);
	});
});

describe('merging duplicate contacts', () => {
	it('moves everything to the one kept, fills its gaps, keeps its role, and deletes the other', async () => {
		const { db, send, post, mkJob } = await setup();
		const shared = await mkJob('Shared');
		const onlyDup = await mkJob('Only on the duplicate');
		const keep = await post<{ id: number }>('/api/contacts', {
			name: 'Theo Marchetti',
			title: 'Engineering Manager II',
			email: 'theo@kestrelads.example',
			notes: 'Met at the meetup.',
		});
		const dup = await post<{ id: number }>('/api/contacts', {
			name: 'Theo Marchetti',
			company: 'Kestrel Ads',
			email: 'tmarchetti@gmail.example',
			phone: '555-0103',
			notes: 'Prefers mornings.',
		});
		await send('PUT', `/api/jobs/${shared.id}/contacts/${keep.id}`, { role: 'interviewer' });
		await send('PUT', `/api/jobs/${shared.id}/contacts/${dup.id}`, { role: 'recruiter' });
		await send('PUT', `/api/jobs/${onlyDup.id}/contacts/${dup.id}`, { role: 'hiring_manager' });
		db.insert(interaction)
			.values({
				contactId: dup.id,
				jobId: shared.id,
				kind: 'call',
				date: TODAY,
				summary: 'Intro call',
				createdAt: NOW,
			})
			.run();
		db.insert(task).values({ contactId: dup.id, title: 'Send portfolio', createdAt: NOW }).run();

		const res = await send('POST', `/api/contacts/${dup.id}/merge`, { into: keep.id });
		expect(res.status).toBe(200);
		expect(db.select().from(contact).where(eq(contact.id, dup.id)).get()).toBeUndefined();
		expect(db.select().from(contact).where(eq(contact.id, keep.id)).get()).toMatchObject({
			title: 'Engineering Manager II',
			company: 'Kestrel Ads',
			email: 'theo@kestrelads.example',
			otherEmails: ['tmarchetti@gmail.example'],
			phone: '555-0103',
			notes: 'Met at the meetup.\n\nPrefers mornings.',
		});
		const detail = (await (await send('GET', `/api/contacts/${keep.id}`)).json()) as {
			jobs: { id: number; role: string }[];
			interactions: { summary: string }[];
			tasks: { title: string }[];
		};
		expect(detail.jobs.map((j) => [j.id, j.role]).sort()).toEqual(
			[
				[shared.id, 'interviewer'],
				[onlyDup.id, 'hiring_manager'],
			].sort(),
		);
		expect(detail.interactions.map((i) => i.summary)).toEqual(['Intro call']);
		expect(detail.tasks.map((t) => t.title)).toEqual(['Send portfolio']);
	});

	it('refuses merging a contact into itself or into one that is gone', async () => {
		const { send, mkContact } = await setup();
		const a = await mkContact();
		expect((await send('POST', `/api/contacts/${a.id}/merge`, { into: a.id })).status).toBe(400);
		expect((await send('POST', `/api/contacts/${a.id}/merge`, { into: 999 })).status).toBe(404);
		expect((await send('POST', `/api/contacts/${a.id}/merge`, {})).status).toBe(400);
	});

	it('takes the company link only with the company it names', async () => {
		const { db, send, post } = await setup();
		await post('/api/jobs', { company: 'Acme', title: 'Engineer' });
		const keep = await post<{ id: number }>('/api/contacts', { name: 'Pat', company: 'Globex' });
		const dup = await post<{ id: number }>('/api/contacts', { name: 'Pat', company: 'Acme' });
		expect(db.select().from(contact).where(eq(contact.id, dup.id)).get()?.companyId).not.toBeNull();
		await send('POST', `/api/contacts/${dup.id}/merge`, { into: keep.id });
		expect(db.select().from(contact).where(eq(contact.id, keep.id)).get()).toMatchObject({
			company: 'Globex',
			companyId: null,
		});
	});
});

describe('linking a contact to a job', () => {
	it('keepRole links someone new but never changes the role of someone already on the job', async () => {
		const { send, mkJob, mkContact } = await setup();
		const j = await mkJob();
		const a = await mkContact({ name: 'A' });
		const b = await mkContact({ name: 'B' });
		await send('PUT', `/api/jobs/${j.id}/contacts/${a.id}`, { role: 'recruiter' });
		const kept = await send('PUT', `/api/jobs/${j.id}/contacts/${a.id}`, {
			role: 'interviewer',
			keepRole: true,
		});
		expect(await kept.json()).toMatchObject({ contactId: a.id, role: 'recruiter' });
		const added = await send('PUT', `/api/jobs/${j.id}/contacts/${b.id}`, {
			role: 'interviewer',
			keepRole: true,
		});
		expect(await added.json()).toMatchObject({ contactId: b.id, role: 'interviewer' });
		// Without it, the role is set as before.
		const set = await send('PUT', `/api/jobs/${j.id}/contacts/${a.id}`, { role: 'interviewer' });
		expect(await set.json()).toMatchObject({ role: 'interviewer' });
	});
});
