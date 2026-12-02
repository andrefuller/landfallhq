import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { JobDetail } from '../../shared/api.js';
import type {
	HiddenMailResponse,
	MailProgressResponse,
	OutreachResponse,
	PendingItem,
	ProposalItem,
	UnmatchedItem,
} from '../../shared/mail.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import {
	contact,
	interaction,
	job,
	jobContact,
	mailMessage,
	proposal,
	setting,
	syncState,
} from '../db/schema.js';
import { gmailClient } from '../google/gmail.js';
import { GoogleHttpError, type GoogleReq } from '../google/request.js';
import type { Deps } from '../http/context.js';
import { createJob, statusByRole } from '../jobs/repo.js';
import { checkMail, HISTORY_KEY } from '../mail/check.js';
import { OUTREACH_BACKFILL_KEY, OUTREACH_DAYS_KEY } from '../mail/outreach.js';
import type { Scheduler } from '../schedule/scheduler.js';
import { createSecretStore } from '../secrets.js';
import { rawMessage } from '../test/eml.js';
import { fakeHttp } from '../test/fake-google.js';
import { keyA, mailOnOllama, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 9, 12);

const eml = (from: string, subject: string, body = 'Hello', extra = '') =>
	`From: ${from}\nTo: me@example.com\nSubject: ${subject}\nDate: Mon, 9 Nov 2026 10:00:00 +0000\n${extra}\n${body}`;

async function setup(o: { scheduler?: Deps['scheduler'] } = {}) {
	const db = tempDb();
	mailOnOllama(db);
	const mail: Record<string, string> = {};
	const labels: Record<string, string[]> = {};
	let added: string[] = [];
	let triaged: unknown = {
		summary: 'They wrote.',
		signal: 'none',
		evidence: '',
		times: [],
		people: [],
		aboutInterview: null,
		nextStep: null,
		prepTips: [],
	};
	let onAi: () => Promise<void> = async () => {};
	let aiCalls = 0;
	const background: (() => Promise<void>)[] = [];
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate: async () => {
			aiCalls++;
			await onAi();
			return { output: triaged, inputTokens: 1, outputTokens: 1 };
		},
		providerFetch: (async () =>
			new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }))) as typeof fetch,
		background: (j) => {
			background.push(j);
		},
		scheduler: o.scheduler,
	};
	db.insert(setting)
		.values({
			key: 'google',
			value: JSON.stringify({ fromAddress: 'me@example.com' }),
			updatedAt: NOW,
		})
		.run();
	db.insert(syncState).values({ key: HISTORY_KEY, value: '100', updatedAt: NOW }).run();
	db.insert(syncState).values({ key: OUTREACH_BACKFILL_KEY, value: '1', updatedAt: NOW }).run();
	const { http } = fakeHttp((r: GoogleReq) => {
		const path = new URL(r.url).pathname.replace('/gmail/v1/users/me', '');
		if (path === '/history')
			return {
				history: [{ messagesAdded: added.map((id) => ({ message: { id } })) }],
				historyId: '200',
			};
		const id = /^\/messages\/([^/]+)$/.exec(path)?.[1];
		const m = id ? mail[id] : undefined;
		if (id && m) return rawMessage(m, { id, labelIds: labels[id] });
		return new GoogleHttpError(404);
	});
	const gmail = gmailClient(http);

	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp(deps);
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
	const acme = createJob(
		db,
		{ company: 'Acme', website: 'https://acme.com', title: 'Staff Engineer' },
		NOW,
	).id;
	return {
		db,
		send,
		acme,
		mail,
		labels,
		background,
		aiCalls: () => aiCalls,
		setAdded: (ids: string[]) => {
			added = ids;
		},
		setTriaged: (t: unknown) => {
			triaged = t;
		},
		onAi: (f: () => Promise<void>) => {
			onAi = f;
		},
		check: () => checkMail(deps, gmail),
	};
}

const unmatchedRow = (s: Awaited<ReturnType<typeof setup>>) =>
	s.db
		.insert(mailMessage)
		.values({
			gmailId: 'u1',
			threadId: 't-u1',
			kind: 'reply',
			fromEmail: 'no-reply@greenhouse.io',
			fromName: 'Initech Hiring',
			subject: 'Thank you for applying to Initech',
			date: NOW,
			text: 'We received your application.',
			state: 'unmatched',
			createdAt: NOW,
		})
		.returning()
		.get().id;

describe('/api/mail', () => {
	it('progress: total, done rising to the end, skipped, read by AI; never the subject', async () => {
		const s = await setup();
		s.setAdded(['a', 'b', 'c', 'd', 'e']);
		s.labels.a = ['INBOX', 'CATEGORY_PROMOTIONS'];
		Object.assign(s.mail, {
			a: eml('Acme <deals@acme.com>', 'SECRET SALE'),
			b: eml('Kim Lee <kim@acme.com>', 'SECRET ONE'),
			c: eml('Mom <mom@gmail.com>', 'SECRET MOM'),
			d: eml('Pat <pat@acme.com>', 'SECRET TWO'),
			e: eml('Lee <lee@acme.com>', 'SECRET THREE'),
		});
		const seen: MailProgressResponse[] = [];
		s.onAi(async () => {
			seen.push((await (await s.send('GET', '/api/mail/progress')).json()) as MailProgressResponse);
		});
		const counts = await s.check();

		expect(seen).toHaveLength(3);
		for (const p of seen) {
			expect(p).toMatchObject({ running: true, kind: 'check', total: 5 });
			expect(JSON.stringify(p)).not.toContain('SECRET');
		}
		expect(seen.map((p) => p.done)).toEqual([1, 3, 4]);
		expect(seen.map((p) => p.read)).toEqual([0, 1, 2]);
		expect(seen.map((p) => p.skipped)).toEqual([1, 2, 2]);
		expect(seen[0]?.current).toBe('Kim Lee · 2026-11-09');

		const after = (await (
			await s.send('GET', '/api/mail/progress')
		).json()) as MailProgressResponse;
		expect(after).toMatchObject({ running: false, total: 0, current: null });
		expect(after.last).toMatchObject({ kind: 'check', finishedAt: NOW, counts });
		expect(counts).toMatchObject({ skipped: 2, skipped_promotions: 1, skipped_unknown_sender: 1 });
		expect(s.aiCalls()).toBe(3);
	});

	it('lists Unmatched, attaches one to a job (interaction now, triage in the background), ignores one', async () => {
		const s = await setup();
		const id = unmatchedRow(s);
		const list = (await (await s.send('GET', '/api/mail/unmatched')).json()) as {
			messages: UnmatchedItem[];
		};
		expect(list.messages).toMatchObject([
			{ id, fromName: 'Initech Hiring', subject: 'Thank you for applying to Initech' },
		]);

		s.setTriaged({
			summary: 'Received.',
			signal: 'none',
			evidence: '',
			times: [],
			people: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
		});
		expect((await s.send('POST', `/api/mail/${id}/assign`, { jobId: 999 })).status).toBe(400);
		const res = await s.send('POST', `/api/mail/${id}/assign`, { jobId: s.acme });
		expect(res.status).toBe(200);
		expect(s.aiCalls()).toBe(0);
		expect(s.db.select().from(interaction).all()).toMatchObject([
			{ jobId: s.acme, gmailMessageId: 'u1', direction: 'inbound' },
		]);
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, id)).get()).toMatchObject({
			state: 'pending',
			jobId: s.acme,
		});
		for (const j of s.background) await j();
		expect(s.aiCalls()).toBe(1);
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, id)).get()).toMatchObject({
			state: 'done',
			summary: 'Received.',
		});
		// Only an unmatched message can be attached.
		expect((await s.send('POST', `/api/mail/${id}/assign`, { jobId: s.acme })).status).toBe(409);

		const other = s.db
			.insert(mailMessage)
			.values({
				gmailId: 'u2',
				threadId: 't',
				kind: 'reply',
				fromEmail: 'no-reply@lever.co',
				date: NOW,
				state: 'unmatched',
				createdAt: NOW,
			})
			.returning()
			.get().id;
		expect((await s.send('POST', `/api/mail/${other}/ignore`)).status).toBe(200);
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, other)).get()?.state).toBe(
			'ignored',
		);
		expect(await (await s.send('GET', '/api/mail/unmatched')).json()).toEqual({ messages: [] });
		expect((await s.send('POST', '/api/mail/999/ignore')).status).toBe(404);
	});

	it('lists replies waiting on Ollama, and the job shows each email with its thread', async () => {
		const s = await setup();
		const id = unmatchedRow(s);
		await s.send('POST', `/api/mail/${id}/assign`, { jobId: s.acme });
		const pending = (await (await s.send('GET', '/api/mail/pending')).json()) as {
			messages: PendingItem[];
		};
		expect(pending.messages).toMatchObject([
			{
				id,
				subject: 'Thank you for applying to Initech',
				jobId: s.acme,
				job: { title: 'Staff Engineer', company: 'Acme' },
			},
		]);
		expect(JSON.stringify(pending)).not.toContain('We received your application');

		const detail = (await (await s.send('GET', `/api/jobs/${s.acme}`)).json()) as JobDetail;
		expect(detail.interactions).toMatchObject([
			{ mail: { threadId: 't-u1', fromName: 'Initech Hiring', summary: null } },
		]);

		s.setTriaged({
			summary: 'Received.',
			signal: 'none',
			evidence: '',
			times: [],
			people: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
		});
		for (const j of s.background) await j();
		expect(await (await s.send('GET', '/api/mail/pending')).json()).toEqual({ messages: [] });
		const after = (await (await s.send('GET', `/api/jobs/${s.acme}`)).json()) as JobDetail;
		expect(after.interactions[0]?.mail?.summary).toBe('Received.');
	});
});

describe('/api/mail lists, in their zone and bounded', () => {
	it('Unmatched gives each message its day in the settings time zone', async () => {
		const s = await setup();
		const id = unmatchedRow(s);
		// 03:00 UTC on Nov 9 is still Nov 8 in New York.
		s.db
			.update(mailMessage)
			.set({ date: Date.UTC(2026, 10, 9, 3) })
			.where(eq(mailMessage.id, id))
			.run();
		const list = (await (await s.send('GET', '/api/mail/unmatched')).json()) as {
			messages: UnmatchedItem[];
		};
		expect(list.messages[0]?.day).toBe('2026-11-08');
	});

	it('/pending lists at most 100, newest first', async () => {
		const s = await setup();
		for (let i = 0; i < 105; i++)
			s.db
				.insert(mailMessage)
				.values({
					gmailId: `p${i}`,
					threadId: `t-p${i}`,
					kind: 'reply',
					fromEmail: 'kim@acme.com',
					subject: `Reply ${i}`,
					date: NOW + i,
					jobId: s.acme,
					state: 'pending',
					createdAt: NOW,
				})
				.run();
		const pending = (await (await s.send('GET', '/api/mail/pending')).json()) as {
			messages: PendingItem[];
		};
		expect(pending.messages).toHaveLength(100);
		expect(pending.messages[0]?.subject).toBe('Reply 104');
	});
});

describe('a reply the app could not read (final I2)', () => {
	it('is listed as failed until Got it, without its text', async () => {
		const s = await setup();
		const id = unmatchedRow(s);
		s.db
			.update(mailMessage)
			.set({ jobId: s.acme, state: 'failed', error: 'ai_invalid_output', readFails: 3 })
			.where(eq(mailMessage.id, id))
			.run();
		const listed = (await (await s.send('GET', '/api/mail/pending')).json()) as {
			messages: PendingItem[];
		};
		expect(listed.messages).toMatchObject([{ id, threadId: 't-u1', failed: true }]);
		expect(JSON.stringify(listed)).not.toContain('We received your application');
		expect((await s.send('POST', `/api/mail/${id}/got-it`)).status).toBe(200);
		expect(await (await s.send('GET', '/api/mail/pending')).json()).toEqual({ messages: [] });
	});
});

describe('/api/proposals', () => {
	it('lists open proposals by job; confirm applies, dismiss does not', async () => {
		const s = await setup();
		s.setAdded(['r1']);
		s.mail.r1 = eml('Pat Doe <pat@acme.com>', 'Offer', 'We are pleased to offer you the role.');
		s.setTriaged({
			summary: 'An offer.',
			signal: 'offer',
			evidence: 'pleased to offer you',
			times: [],
			people: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
		});
		await s.check();
		const res = await s.send('GET', `/api/proposals?state=open&jobId=${s.acme}`);
		const { proposals } = (await res.json()) as { proposals: ProposalItem[] };
		expect(proposals.map((p) => p.kind)).toEqual(['status', 'contact']);
		expect(proposals[0]?.mail).toMatchObject({ fromName: 'Pat Doe', subject: 'Offer' });
		expect((await s.send('GET', '/api/proposals?state=bogus')).status).toBe(400);

		const [offer, person] = proposals;
		const statusOf = () => s.db.select().from(job).where(eq(job.id, s.acme)).get()?.statusId;
		expect(statusOf()).toBe(statusByRole(s.db, 'saved').id);
		const confirmed = await s.send('POST', `/api/proposals/${offer?.id}/confirm`, {});
		expect(confirmed.status).toBe(200);
		expect(statusOf()).toBe(statusByRole(s.db, 'offer').id);
		expect((await s.send('POST', `/api/proposals/${offer?.id}/confirm`, {})).status).toBe(409);

		const dismissed = await s.send('POST', `/api/proposals/${person?.id}/dismiss`);
		expect(((await dismissed.json()) as ProposalItem).state).toBe('dismissed');
		expect(
			s.db
				.select()
				.from(proposal)
				.all()
				.map((p) => p.state),
		).toEqual(['confirmed', 'dismissed']);
		expect((await s.send('POST', '/api/proposals/999/dismiss')).status).toBe(404);
		expect((await s.send('POST', '/api/proposals/x/confirm', {})).status).toBe(404);
	});

	it('an interview proposal without a time answers needs_time until one is given', async () => {
		const s = await setup();
		s.setAdded(['r1']);
		s.mail.r1 = eml(
			'Kim <kim@acme.com>',
			'Interview',
			'We would like to interview you on Tuesday.',
		);
		s.setTriaged({
			summary: 'Interview.',
			signal: 'interview',
			evidence: 'like to interview you',
			times: [{ startsAt: 'Tuesday', evidence: 'Tuesday' }],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
			people: [],
		});
		await s.check();
		const p = s.db.select().from(proposal).where(eq(proposal.kind, 'interview')).get();
		const none = await s.send('POST', `/api/proposals/${p?.id}/confirm`, {});
		expect(none.status).toBe(409);
		expect(await none.json()).toEqual({ error: 'needs_time' });
		expect(
			(await s.send('POST', `/api/proposals/${p?.id}/confirm`, { startsAt: 'Tuesday' })).status,
		).toBe(400);
		const ok = await s.send('POST', `/api/proposals/${p?.id}/confirm`, {
			startsAt: '2026-11-17T15:00:00-05:00',
		});
		expect(ok.status).toBe(200);
	});
});

describe('/api/mail/outreach', () => {
	const openRow = (
		s: Awaited<ReturnType<typeof setup>>,
		over: Partial<typeof mailMessage.$inferInsert> = {},
	) =>
		s.db
			.insert(mailMessage)
			.values({
				gmailId: 'o1',
				threadId: 't-o1',
				kind: 'outreach',
				fromEmail: 'inmail-hit-reply@linkedin.com',
				fromName: 'Kim Example',
				subject: 'Full Time Full Stack Developer',
				date: NOW - 86_400_000,
				text: 'Hi, I am recruiting for a Senior Full Stack Engineer.',
				state: 'new',
				summary: 'A recruiter asks about a role.',
				extract: {
					via: 'linkedin',
					link: 'https://www.linkedin.com/messaging/thread/2-X/',
					company: '',
					role: 'Senior Full Stack Engineer',
					agency: 'Example Staffing',
					recruiterTitle: 'Senior Recruiter',
				},
				createdAt: NOW,
				...over,
			})
			.returning()
			.get().id;

	it('lists open outreach with what the AI read', async () => {
		const s = await setup();
		const id = openRow(s);
		const res = await s.send('GET', '/api/mail/outreach');
		expect(await res.json()).toEqual({
			messages: [
				expect.objectContaining({
					id,
					fromName: 'Kim Example',
					via: 'linkedin',
					link: 'https://www.linkedin.com/messaging/thread/2-X/',
					role: 'Senior Full Stack Engineer',
					agency: 'Example Staffing',
					company: '',
					count: 1,
				}),
			],
			rejected: [],
			lookback: { at: 1, days: 60, running: false },
			waiting: 0,
		});
	});

	it('counts the recruiter messages still waiting to be read by the AI', async () => {
		const s = await setup();
		openRow(s, { state: 'pending', extract: null, summary: null });
		openRow(s, { gmailId: 'o2', threadId: 't-o2', state: 'pending', extract: null });
		const list = (await (await s.send('GET', '/api/mail/outreach')).json()) as OutreachResponse;
		expect(list.messages).toEqual([]);
		expect(list.waiting).toBe(2);
	});

	it('Add makes the job and contact; a second Add is a conflict; bad bodies are 400', async () => {
		const s = await setup();
		const id = openRow(s);
		expect(
			(await s.send('POST', `/api/mail/outreach/${id}/add`, { company: '', title: 'X' })).status,
		).toBe(400);
		const res = await s.send('POST', `/api/mail/outreach/${id}/add`, {
			company: 'Dental Co',
			title: 'Senior Full Stack Engineer',
		});
		expect(res.status).toBe(200);
		const { jobId } = (await res.json()) as { jobId: number };
		expect(s.db.select().from(job).where(eq(job.id, jobId)).get()?.title).toBe(
			'Senior Full Stack Engineer',
		);
		expect(
			(await s.send('POST', `/api/mail/outreach/${id}/add`, { company: 'A', title: 'B' })).status,
		).toBe(409);
		expect(
			((await (await s.send('GET', '/api/mail/outreach')).json()) as OutreachResponse).messages,
		).toEqual([]);
	});

	it('Dismiss ignores it; Attach makes it a LinkedIn reply on that job and triages it', async () => {
		const s = await setup();
		const id = openRow(s);
		expect((await s.send('POST', `/api/mail/outreach/${id}/dismiss`)).status).toBe(200);
		expect((await s.send('POST', `/api/mail/outreach/${id}/dismiss`)).status).toBe(409);
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, id)).get()?.state).toBe(
			'ignored',
		);

		s.db.update(mailMessage).set({ state: 'new' }).where(eq(mailMessage.id, id)).run();
		const res = await s.send('POST', `/api/mail/${id}/assign`, { jobId: s.acme });
		expect(res.status).toBe(200);
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, id)).get()).toMatchObject({
			kind: 'reply',
			state: 'pending',
			jobId: s.acme,
		});
		expect(s.db.select().from(interaction).all()).toMatchObject([
			{ jobId: s.acme, kind: 'message', channel: 'linkedin' },
		]);
		expect(s.background).toHaveLength(1);
	});

	it('attaching an InMail records the recruiter on the job, and a second one reuses that contact', async () => {
		const s = await setup();
		const other = createJob(s.db, { company: 'Globex', title: 'Engineer' }, NOW).id;
		const a = openRow(s);
		const b = openRow(s, {
			gmailId: 'o9',
			threadId: 't-o9',
			extract: {
				via: 'linkedin',
				link: 'https://www.linkedin.com/messaging/thread/2-Y/',
				company: '',
				role: 'Other role',
				agency: 'Example Staffing',
				recruiterTitle: 'Senior Recruiter',
			},
		});
		expect((await s.send('POST', `/api/mail/${a}/assign`, { jobId: s.acme })).status).toBe(200);
		expect((await s.send('POST', `/api/mail/${b}/assign`, { jobId: other })).status).toBe(200);
		const contacts = s.db.select().from(contact).all();
		expect(contacts).toHaveLength(1);
		expect(contacts[0]).toMatchObject({ name: 'Kim Example', email: null });
		const links = s.db.select().from(jobContact).all();
		expect(links.map((l) => [l.jobId, l.contactId, l.role]).sort()).toEqual(
			[
				[s.acme, contacts[0]?.id, 'recruiter'],
				[other, contacts[0]?.id, 'recruiter'],
			].sort(),
		);
		for (const i of s.db.select().from(interaction).all())
			expect(i.contactId).toBe(contacts[0]?.id);
		expect(s.db.select().from(interaction).all()).toHaveLength(2);
	});

	it("attach takes the recruiter's details from the first message, not a follow-up", async () => {
		const s = await setup();
		openRow(s);
		const later = openRow(s, {
			gmailId: 'o2',
			threadId: 't-o2',
			date: NOW,
			summary: null,
			signal: 'follow_up',
			extract: {
				via: 'linkedin',
				link: 'https://www.linkedin.com/messaging/thread/2-X/',
				company: '',
				role: '',
				agency: '',
				recruiterTitle: '',
			},
		});
		expect((await s.send('POST', `/api/mail/${later}/assign`, { jobId: s.acme })).status).toBe(200);
		expect(s.db.select().from(contact).all()).toMatchObject([
			{ name: 'Kim Example', title: 'Senior Recruiter', company: 'Example Staffing' },
		]);
	});

	it('attaching an email outreach matches the contact by address', async () => {
		const s = await setup();
		const existing = s.db
			.insert(contact)
			.values({
				name: 'Pat Hunter',
				email: 'pat@staffing.example',
				company: 'Staffing',
				createdAt: NOW,
			})
			.returning()
			.get().id;
		const id = openRow(s, {
			fromEmail: 'pat@staffing.example',
			fromName: 'P. Hunter',
			extract: {
				via: 'email',
				link: null,
				company: '',
				role: 'Dev',
				agency: '',
				recruiterTitle: '',
			},
		});
		expect((await s.send('POST', `/api/mail/${id}/assign`, { jobId: s.acme })).status).toBe(200);
		expect(s.db.select().from(contact).all()).toHaveLength(1);
		expect(s.db.select().from(interaction).all()[0]?.contactId).toBe(existing);
		expect(
			s.db
				.select()
				.from(jobContact)
				.all()
				.map((l) => [l.jobId, l.contactId, l.role]),
		).toEqual([[s.acme, existing, 'recruiter']]);
	});

	it('two InMails from one recruiter with no agency, at different companies, make one contact', async () => {
		const s = await setup();
		const other = createJob(s.db, { company: 'Globex', title: 'Engineer' }, NOW).id;
		const third = createJob(s.db, { company: 'Initech', title: 'Engineer' }, NOW).id;
		const noAgency = (link: string) => ({
			via: 'linkedin' as const,
			link,
			company: '',
			role: 'Engineer',
			agency: '',
			recruiterTitle: 'Senior Recruiter',
		});
		const a = openRow(s, { extract: noAgency('https://www.linkedin.com/messaging/thread/2-X/') });
		const b = openRow(s, {
			gmailId: 'o9',
			threadId: 't-o9',
			extract: noAgency('https://www.linkedin.com/messaging/thread/2-Y/'),
		});
		// A namesake with another title, on a third company's job, is someone else.
		const c = openRow(s, {
			gmailId: 'o10',
			threadId: 't-o10',
			extract: {
				...noAgency('https://www.linkedin.com/messaging/thread/2-Z/'),
				recruiterTitle: 'Engineering Manager',
			},
		});
		expect((await s.send('POST', `/api/mail/${a}/assign`, { jobId: s.acme })).status).toBe(200);
		expect((await s.send('POST', `/api/mail/${b}/assign`, { jobId: other })).status).toBe(200);
		expect((await s.send('POST', `/api/mail/${c}/assign`, { jobId: third })).status).toBe(200);
		const contacts = s.db.select().from(contact).orderBy(contact.id).all();
		expect(contacts.map((k) => [k.name, k.title])).toEqual([
			['Kim Example', 'Senior Recruiter'],
			['Kim Example', 'Engineering Manager'],
		]);
		const kim = contacts[0]?.id;
		const onJobs = s.db
			.select()
			.from(jobContact)
			.all()
			.filter((l) => l.contactId === kim)
			.map((l) => l.jobId)
			.sort();
		expect(onJobs).toEqual([s.acme, other].sort());
	});

	it('folds a follow-up into its card; Add puts every message on the job; Dismiss marks it theirs', async () => {
		const s = await setup();
		const id = openRow(s);
		// LinkedIn sends it as a Gmail thread of its own: the LinkedIn link ties it to the card.
		const later = openRow(s, {
			gmailId: 'o2',
			threadId: 't-o2',
			date: NOW,
			summary: null,
			signal: 'follow_up',
			subject: 'Re: Full Time Full Stack Developer',
		});
		const other = openRow(s, { gmailId: 'o3', fromName: 'Sam Roe' });
		const list = (await (await s.send('GET', '/api/mail/outreach')).json()) as OutreachResponse;
		expect(list.messages.map((m) => [m.id, m.count, m.lastDate])).toEqual([
			[id, 2, NOW],
			[other, 1, NOW - 86_400_000],
		]);
		// Add from the follow-up's id still uses the card's first message and takes both.
		const res = await s.send('POST', `/api/mail/outreach/${later}/add`, {
			company: 'Dental Co',
			title: 'Engineer',
		});
		expect(res.status).toBe(200);
		const { jobId } = (await res.json()) as { jobId: number };
		const rows = s.db.select().from(mailMessage).all();
		expect(
			rows
				.filter((r) => r.jobId === jobId)
				.map((r) => r.gmailId)
				.sort(),
		).toEqual(['o1', 'o2']);
		expect(s.db.select().from(interaction).all()).toHaveLength(2);
		expect(s.db.select().from(job).where(eq(job.id, jobId)).get()?.notes).toContain(
			'A recruiter asks',
		);

		expect((await s.send('POST', `/api/mail/outreach/${other}/dismiss`)).status).toBe(200);
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, other)).get()).toMatchObject({
			state: 'ignored',
			signal: 'dismissed',
		});
	});

	it('lists what the AI turned down; Move to outreach puts it back, only for those', async () => {
		const s = await setup();
		const turned = openRow(s, {
			state: 'ignored',
			signal: 'not_outreach',
			summary: 'A webinar invite.',
		});
		const dismissed = openRow(s, { gmailId: 'o2', state: 'ignored', signal: 'dismissed' });
		// Not job mail at all: not on this list (it is under Settings → Google, Hidden mail).
		openRow(s, { gmailId: 'o3', state: 'ignored', signal: 'not_job' });
		let list = (await (await s.send('GET', '/api/mail/outreach')).json()) as OutreachResponse;
		expect(list.messages).toEqual([]);
		expect(list.rejected.map((r) => [r.id, r.summary])).toEqual([[turned, 'A webinar invite.']]);
		expect((await s.send('POST', `/api/mail/outreach/${dismissed}/restore`)).status).toBe(409);
		expect((await s.send('POST', `/api/mail/outreach/${turned}/restore`)).status).toBe(200);
		list = (await (await s.send('GET', '/api/mail/outreach')).json()) as OutreachResponse;
		expect(list.messages.map((m) => m.id)).toEqual([turned]);
		expect(list.rejected).toEqual([]);
	});

	it('Hidden mail lists what the AI found not about jobs, with the total; Move to outreach brings one back', async () => {
		const s = await setup();
		const hidden = openRow(s, {
			state: 'ignored',
			signal: 'not_job',
			summary: 'An account statement.',
		});
		openRow(s, { gmailId: 'o2', state: 'ignored', signal: 'not_outreach' });
		openRow(s, { gmailId: 'o3', state: 'ignored', signal: 'dismissed' });
		let list = (await (await s.send('GET', '/api/mail/hidden')).json()) as HiddenMailResponse;
		expect(list.total).toBe(1);
		expect(list.items.map((r) => [r.id, r.summary])).toEqual([[hidden, 'An account statement.']]);
		expect((await s.send('POST', `/api/mail/outreach/${hidden}/restore`)).status).toBe(200);
		list = (await (await s.send('GET', '/api/mail/hidden')).json()) as HiddenMailResponse;
		expect(list).toEqual({ total: 0, items: [] });
		const outreach = (await (await s.send('GET', '/api/mail/outreach')).json()) as OutreachResponse;
		expect(outreach.messages.map((m) => m.id)).toEqual([hidden]);
	});

	it('Look back clears the done mark, stores the days and starts the mail check', async () => {
		const kicked: string[] = [];
		let running = false;
		const s = await setup({
			scheduler: {
				has: (n: string) => n === 'mail',
				running: () => running,
				kick: (n: string) => kicked.push(n),
			} as unknown as Scheduler,
		});
		expect((await s.send('POST', '/api/mail/outreach/lookback', { days: 45 })).status).toBe(400);
		const res = await s.send('POST', '/api/mail/outreach/lookback', { days: 180 });
		expect(res.status).toBe(202);
		expect(kicked).toEqual(['mail']);
		const state = (key: string) =>
			s.db.select().from(syncState).where(eq(syncState.key, key)).get()?.value;
		expect(state(OUTREACH_BACKFILL_KEY)).toBeUndefined();
		expect(state(OUTREACH_DAYS_KEY)).toBe('180');
		const list = (await (await s.send('GET', '/api/mail/outreach')).json()) as OutreachResponse;
		expect(list.lookback).toEqual({ at: null, days: 180, running: false });
		running = true;
		expect((await s.send('POST', '/api/mail/outreach/lookback', { days: 60 })).status).toBe(409);
	});
});
