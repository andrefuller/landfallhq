import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { zonedIso } from '../../shared/dates.js';
import { DATE_FLAG, type ThreadReview } from '../../shared/thread.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { matchContact } from '../contacts/match.js';
import type { Db } from '../db/client.js';
import {
	company,
	contact,
	interaction,
	interview,
	job,
	mailMessage,
	status,
	task,
} from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { readSettings } from '../settings.js';
import { keyA, tempDb } from '../test/helpers.js';
import { THREAD_SYSTEM, type ThreadExtract } from './extract.js';
import { buildThreadReview } from './review.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2026-11-06T15:00:00Z');
const PASTE_DATE = '2026-11-06';

const fixture = (name: string) =>
	readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NORTHWIND_TEXT = fixture('northwind.txt');
const NORTHWIND_AI = JSON.parse(fixture('northwind.ai.json')) as ThreadExtract;

async function setup(output: unknown = NORTHWIND_AI) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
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
			return { output, inputTokens: 1, outputTokens: 1 };
		},
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (body: unknown) =>
		app.request('/api/paste/thread', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: JSON.stringify(body),
		});
	return { db, send, prompts };
}

const counts = (db: Db) => ({
	contact: db.select().from(contact).all().length,
	company: db.select().from(company).all().length,
	job: db.select().from(job).all().length,
	interaction: db.select().from(interaction).all().length,
});

const addContact = (db: Db, values: Partial<typeof contact.$inferInsert> & { name: string }) =>
	db
		.insert(contact)
		.values({ createdAt: NOW, ...values })
		.returning()
		.get();

const extract = (over: Partial<ThreadExtract> = {}): ThreadExtract => ({
	...NORTHWIND_AI,
	...over,
});

const msg = (
	over: Partial<ThreadExtract['messages'][number]>,
): ThreadExtract['messages'][number] => ({
	date: null,
	dateSource: 'none',
	channel: 'email',
	direction: 'inbound',
	kind: 'message',
	summary: 'A message',
	...over,
});

describe('matchContact', () => {
	it('prefers the email over a same name and company', () => {
		const db = tempDb();
		addContact(db, { name: 'Jordan Lee', company: 'Northwind Ads' });
		const byEmail = addContact(db, { name: 'J. Lee', email: ' Jordan@Northwind.example ' });
		expect(
			matchContact(db, {
				name: 'Jordan Lee',
				company: 'Northwind Ads',
				email: 'jordan@northwind.example',
			}),
		).toBe(byEmail.id);
	});

	it('matches a LinkedIn URL ignoring protocol, www, query and trailing slash', () => {
		const db = tempDb();
		const c = addContact(db, { name: 'Someone', linkedinUrl: 'linkedin.com/in/jlee' });
		expect(
			matchContact(db, { name: 'Jordan', linkedinUrl: 'https://www.linkedin.com/in/jlee/?trk=x' }),
		).toBe(c.id);
	});

	it('matches name plus the linked company name', () => {
		const db = tempDb();
		const co = db.insert(company).values({ name: 'Northwind Ads' }).returning().get();
		const c = addContact(db, { name: 'Jordan Lee', companyId: co.id });
		expect(matchContact(db, { name: 'jordan lee', company: 'Northwind Ads.' })).toBe(c.id);
		expect(matchContact(db, { name: 'Jordan Lee', company: 'Other' })).toBeNull();
	});
});

describe('POST /api/paste/thread (Northwind reference fixture)', () => {
	it('builds the expected review and saves nothing', async () => {
		const { db, send, prompts } = await setup();
		const before = counts(db);
		const res = await send({ text: NORTHWIND_TEXT });
		expect(res.status).toBe(200);
		const r = (await res.json()) as ThreadReview;
		expect(r.pasteDate).toBe(PASTE_DATE);
		expect(r.channel).toBe('linkedin');
		expect(r.direction).toBe('inbound');
		expect(r.contact).toMatchObject({
			existingId: null,
			draft: {
				name: 'Jordan Lee',
				title: 'Senior Talent Acquisition Sourcer',
				company: 'Northwind Ads',
			},
		});
		expect(r.employer).toEqual({ existingId: null, name: 'Northwind Ads', website: null });
		expect(r.agency).toBeNull();
		expect(r.job).toMatchObject({
			existingId: null,
			title: 'Staff Full Stack Engineer (frontend focus)',
			location: 'Remote',
		});
		expect(r.job?.notes).toContain('$2B');
		expect(r.job?.notes).toContain('35% YoY');
		expect(r.job?.notes).toContain(`Recruiter's claims (Jordan Lee, ${PASTE_DATE}):\n- `);
		expect(`${r.job?.title} ${r.job?.location}`).not.toMatch(/\$2B|35%/);
		expect(r.jobRole).toBe('recruiter');
		expect(r.interactions).toHaveLength(1);
		expect(r.interactions[0]).toMatchObject({
			date: PASTE_DATE,
			dateFlagged: true,
			kind: 'message',
			channel: 'linkedin',
			direction: 'inbound',
		});
		expect(r.task?.title).toContain('https://booking.example/jordan-lee/30min');
		expect(r.dol).toEqual([]);
		expect(r.rejection).toBe(false);
		expect(r.interview).toBeNull();
		expect(counts(db)).toEqual(before);
		expect(prompts[0]).toContain('<untrusted_thread>');
		expect(prompts[0]).toContain(PASTE_DATE);
	});

	it('exports the verbatim flag copy', () => {
		expect(DATE_FLAG).toBe('Date not in message — check');
	});

	it('rejects an unknown contactId or jobId, and empty text', async () => {
		const { send, prompts } = await setup();
		expect((await send({ text: 'hi', contactId: 999 })).status).toBe(400);
		expect((await send({ text: 'hi', jobId: 999 })).status).toBe(400);
		expect((await send({ text: '   ' })).status).toBe(400);
		expect((await send({ text: 'a'.repeat(30_001) })).status).toBe(400);
		expect(prompts).toHaveLength(0);
	});

	it('maps an invalid AI output to a 502', async () => {
		const { send } = await setup({ nope: true });
		expect((await send({ text: 'hi' })).status).toBe(502);
	});

	it('uses the given contactId as the match even with a different name', async () => {
		const { db, send } = await setup();
		const c = addContact(db, { name: 'Somebody Else' });
		const r = (await (await send({ text: 'hi', contactId: c.id })).json()) as ThreadReview;
		expect(r.contact?.existingId).toBe(c.id);
		expect(r.contact?.conflicts).toContainEqual({
			field: 'name',
			existing: 'Somebody Else',
			incoming: 'Jordan Lee',
		});
	});

	it('maps a portfolio review to portfolio_review', async () => {
		expect(THREAD_SYSTEM).toContain(
			'portfolio_review for a portfolio, design or case-study review',
		);
		const { send } = await setup(
			extract({
				interview: {
					kind: 'portfolio_review',
					date: '2026-11-12',
					time: '13:00',
					people: 'Jordan Lee, Design Director',
					location: 'Zoom',
				},
			}),
		);
		const res = await send({ text: 'Portfolio review with Jordan Lee on Nov 12 at 1pm ET' });
		expect(res.status).toBe(200);
		const r = (await res.json()) as ThreadReview;
		expect(r.interview).toMatchObject({ kind: 'portfolio_review', date: '2026-11-12' });
	});
});

describe('buildThreadReview', () => {
	const ctx = { pasteDate: PASTE_DATE };

	it('H2: one DOL row per outbound reply or past call, each tied to its interaction', () => {
		const db = tempDb();
		const r = buildThreadReview(
			db,
			extract({
				contact: { name: 'Jordan Lee', title: 'Sourcer', email: 'j@n.example' },
				messages: [
					msg({ date: '2026-11-01', dateSource: 'stated', direction: 'inbound' }),
					msg({ date: '2026-11-02', dateSource: 'stated', direction: 'outbound' }),
					msg({ date: '2026-11-04', dateSource: 'stated', channel: 'phone', kind: 'call' }),
				],
			}),
			ctx,
		);
		expect(r.interactions.map((i) => i.date)).toEqual(['2026-11-01', '2026-11-02', '2026-11-04']);
		expect(r.dol).toHaveLength(2);
		expect(r.dol.map((d) => [d.date, d.interactionKey, d.method])).toEqual([
			['2026-11-02', r.interactions[1]?.key, 'Email'],
			['2026-11-04', r.interactions[2]?.key, 'Phone'],
		]);
		expect(r.dol[0]).toMatchObject({
			dateFlagged: false,
			position: 'Staff Full Stack Engineer (frontend focus)',
			employer: 'Northwind Ads',
			personNameTitle: 'Jordan Lee, Sourcer',
			contactInfo: 'j@n.example',
			result: '',
		});
	});

	it('H2: an undated call gets no DOL row; an undated outbound message gets one, flagged', () => {
		const r = buildThreadReview(
			tempDb(),
			extract({
				messages: [
					msg({ channel: 'phone', kind: 'call', direction: 'outbound' }),
					msg({ date: 'not a date', dateSource: 'stated', kind: 'interview' }),
					msg({ direction: 'outbound' }),
				],
			}),
			ctx,
		);
		expect(r.dol).toHaveLength(1);
		expect(r.dol[0]).toMatchObject({
			interactionKey: r.interactions[2]?.key,
			date: PASTE_DATE,
			dateFlagged: true,
		});
	});

	it('H2: a call whose date the AI marked "none" gets no DOL row, even with a past date', () => {
		const r = buildThreadReview(
			tempDb(),
			extract({
				messages: [msg({ date: '2026-11-04', dateSource: 'none', channel: 'phone', kind: 'call' })],
			}),
			ctx,
		);
		expect(r.interactions[0]).toMatchObject({ date: PASTE_DATE, dateFlagged: true });
		expect(r.dol).toEqual([]);
	});

	it('cuts long recruiter claims at a line, so no claim is split', () => {
		const claims = Array.from({ length: 40 }, (_, i) => `${i} ${'c'.repeat(400)}`);
		const r = buildThreadReview(tempDb(), extract({ recruiterClaims: claims }), ctx);
		const notes = r.job?.notes ?? '';
		expect(notes.length).toBeLessThanOrEqual(10_000);
		const lines = notes.split('\n').slice(1);
		expect(lines.length).toBeGreaterThan(0);
		for (const l of lines) expect(claims.map((c) => `- ${c}`)).toContain(l);
	});

	it('H2: a future call and an inbound message get no DOL row', () => {
		const db = tempDb();
		const r = buildThreadReview(
			db,
			extract({
				messages: [
					msg({ date: '2026-11-09', dateSource: 'stated', channel: 'phone', kind: 'call' }),
					msg({ date: '2026-11-03', dateSource: 'stated', direction: 'inbound' }),
				],
			}),
			ctx,
		);
		expect(r.dol).toEqual([]);
		expect(r.interactions[0]).toMatchObject({ date: PASTE_DATE, dateFlagged: true });
		expect(r.interactions[1]).toMatchObject({ date: '2026-11-03', dateFlagged: false });
	});

	it('Review Focus 2: a relative-to-paste date in the future becomes the paste date, flagged', () => {
		const r = buildThreadReview(
			tempDb(),
			extract({ messages: [msg({ date: '2026-11-07', dateSource: 'relative_to_paste' })] }),
			ctx,
		);
		expect(r.interactions[0]).toMatchObject({ date: PASTE_DATE, dateFlagged: true });
	});

	it('keeps a past relative-to-paste date but still flags it; an invalid date is flagged', () => {
		const r = buildThreadReview(
			tempDb(),
			extract({
				messages: [
					msg({ date: '2026-11-05', dateSource: 'relative_to_paste' }),
					msg({ date: '2026-02-30', dateSource: 'stated' }),
					msg({ date: '2026-11-05', dateSource: 'relative_to_message' }),
				],
			}),
			ctx,
		);
		expect(r.interactions.map((i) => [i.date, i.dateFlagged])).toEqual([
			['2026-11-05', true],
			[PASTE_DATE, true],
			['2026-11-05', false],
		]);
	});

	it('fills empty fields and shows conflicts on a matched contact', () => {
		const db = tempDb();
		const c = addContact(db, {
			name: 'Jordan Lee',
			email: 'jordan@northwind.example',
			title: null,
			phone: '555',
		});
		const r = buildThreadReview(
			db,
			extract({
				contact: {
					name: 'Jordan Lee',
					title: 'Sourcer',
					email: 'JORDAN@northwind.example',
					phone: '556',
				},
			}),
			ctx,
		);
		expect(r.contact?.existingId).toBe(c.id);
		expect(r.contact?.fill).toContain('title');
		expect(r.contact?.fill).not.toContain('email');
		expect(r.contact?.conflicts).toEqual([{ field: 'phone', existing: '555', incoming: '556' }]);
	});

	it('matches an existing contact by name and the employer when the draft has no company', () => {
		const db = tempDb();
		const co = db.insert(company).values({ name: 'Northwind Ads' }).returning().get();
		const c = addContact(db, { name: 'Jordan Lee', companyId: co.id });
		const r = buildThreadReview(
			db,
			extract({
				contact: { name: 'Jordan Lee' },
				employer: { name: 'Northwind Ads' },
				agency: null,
			}),
			ctx,
		);
		expect(r.contact?.existingId).toBe(c.id);
	});

	it('prefers an open job of the employer over a closed one with the same title', () => {
		const db = tempDb();
		const closed = createJob(
			db,
			{ company: 'Northwind Ads', title: 'Staff Full Stack Engineer' },
			NOW,
		);
		const ended = db.select().from(status).where(eq(status.role, 'rejected')).get();
		db.update(job)
			.set({ statusId: ended?.id ?? 0 })
			.where(eq(job.id, closed.id))
			.run();
		const open = createJob(
			db,
			{ company: 'Northwind Ads', title: 'Staff Full Stack Engineer' },
			NOW,
		);
		expect(buildThreadReview(db, extract(), ctx).job?.existingId).toBe(open.id);
	});

	it('matches an existing job of the employer by a similar title', () => {
		const db = tempDb();
		const j = createJob(db, { company: 'Northwind Ads', title: 'Staff Full Stack Engineer' }, NOW);
		const r = buildThreadReview(db, extract(), ctx);
		expect(r.employer?.existingId).toBe(j.companyId);
		expect(r.job?.existingId).toBe(j.id);
	});

	it('proposes an agency only when it differs from the employer; keeps only http(s) websites', () => {
		const same = buildThreadReview(tempDb(), extract({ agency: { name: 'northwind ads' } }), ctx);
		expect(same.agency).toBeNull();
		const other = buildThreadReview(
			tempDb(),
			extract({
				employer: { name: 'Northwind Ads', website: 'javascript:alert(1)' },
				agency: { name: 'Hire Co', website: ' https://hire.example ' },
			}),
			ctx,
		);
		expect(other.employer?.website).toBeNull();
		expect(other.agency).toEqual({
			existingId: null,
			name: 'Hire Co',
			website: 'https://hire.example',
		});
	});

	it('keeps only valid interview dates and times and task due dates', () => {
		const r = buildThreadReview(
			tempDb(),
			extract({
				nextStep: { title: 'Book https://booking.example/jordan-lee/30min', dueDate: 'soon' },
				interview: {
					kind: 'phone_screen',
					date: '2026-11-10',
					time: '25:00',
					people: 'Jordan Lee',
					location: 'Zoom',
				},
			}),
			ctx,
		);
		expect(r.task).toEqual({
			title: 'Book https://booking.example/jordan-lee/30min',
			dueDate: null,
		});
		expect(r.interview).toEqual({
			kind: 'phone_screen',
			date: '2026-11-10',
			time: null,
			people: 'Jordan Lee',
			location: 'Zoom',
		});
	});
});

describe('POST /api/paste/thread with an email the app already has', () => {
	const STORED_TEXT = [
		'From: Jordan Lee <jordan@northwind.example>',
		'Subject: Staff Engineer at Northwind Ads',
		'Date: Fri, 6 Nov 2026',
		'',
		'Would you be open to a call?',
		'',
		'On 2026-11-05 Renée wrote: Thanks, I am interested.',
	].join('\n');

	function seedStored(db: Db) {
		const j = createJob(db, { company: 'Northwind Ads', title: 'Staff Engineer' }, NOW);
		const m = db
			.insert(mailMessage)
			.values({
				gmailId: 'g1',
				threadId: 't1',
				kind: 'reply',
				fromEmail: 'jordan@northwind.example',
				fromName: 'Jordan Lee',
				subject: 'Re: Staff Engineer at Northwind Ads',
				date: NOW,
				state: 'done',
				jobId: j.id,
				createdAt: NOW,
			})
			.returning()
			.get();
		return { j, m };
	}

	it('paste of a stored email returns stored without calling the AI', async () => {
		const { db, send, prompts } = await setup();
		const { j, m } = seedStored(db);
		const before = counts(db);
		const res = await send({ text: STORED_TEXT });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			stored: { mailId: m.id, jobId: j.id, subject: 'Re: Staff Engineer at Northwind Ads' },
		});
		expect(prompts).toEqual([]);
		expect(counts(db)).toEqual(before);
	});

	it('paste anyway: the stored email is unticked as already logged, their own reply is still added', async () => {
		const ai = extract({
			messages: [
				msg({
					date: '2026-11-05',
					dateSource: 'stated',
					direction: 'outbound',
					summary: 'You said you are interested.',
				}),
				msg({
					date: '2026-11-06',
					dateSource: 'stated',
					direction: 'inbound',
					summary: 'Jordan asked for a call.',
				}),
			],
		});
		const { db, send, prompts } = await setup(ai);
		seedStored(db);
		const res = await send({ text: STORED_TEXT, force: true });
		expect(res.status).toBe(200);
		const r = (await res.json()) as ThreadReview;
		expect(prompts).toHaveLength(1);
		expect(r.interactions.map((i) => [i.summary, i.alreadyLogged === true])).toEqual([
			['You said you are interested.', false],
			['Jordan asked for a call.', true],
		]);
		expect(r.storedSubject).toBe('Re: Staff Engineer at Northwind Ads');
	});

	it('paste anyway: no round the job already has nearby, and no task they already finished', async () => {
		const ai = extract({
			interview: {
				kind: 'phone_screen',
				date: '2026-11-10',
				time: '16:30',
				people: 'Jordan Lee',
				location: 'Zoom',
			},
			nextStep: { title: 'Send your availability', dueDate: null },
		});
		const { db, send } = await setup(ai);
		const { j } = seedStored(db);
		const tz = readSettings(db).dol.timeZone;
		// The round they have is at 14:00 that day: the paste read the same call at another time.
		db.insert(interview)
			.values({
				jobId: j.id,
				round: 1,
				kind: 'phone_screen',
				startsAt: zonedIso('2026-11-10', '14:00', tz),
				durationMin: 30,
				createdAt: NOW,
			})
			.run();
		db.insert(task)
			.values({ jobId: j.id, title: 'send your  Availability', doneAt: NOW, createdAt: NOW })
			.run();
		const r = (await (await send({ text: STORED_TEXT, force: true })).json()) as ThreadReview;
		expect(r.interview).toBeNull();
		expect(r.task).toBeNull();

		// Another kind of round days later, and a task they haven't done: still offered.
		const other = extract({
			interview: {
				kind: 'technical',
				date: '2026-11-17',
				time: '16:30',
				people: '',
				location: '',
			},
			nextStep: { title: 'Prepare the take-home', dueDate: null },
		});
		const u = await setup(other);
		seedStored(u.db);
		const later = (await (await u.send({ text: STORED_TEXT, force: true })).json()) as ThreadReview;
		expect(later.interview).toMatchObject({ kind: 'technical', date: '2026-11-17' });
		expect(later.task?.title).toMatch(/^Prepare the take-home/);
	});

	it.each([
		['an undated message', { date: null, dateSource: 'none' as const }, undefined],
		['an outbound message', { direction: 'outbound' as const }, undefined],
		['a message from another sender', {}, { name: 'Pat Other', email: 'pat@other.example' }],
	])('paste anyway: %s is not marked already logged', async (_n, over, contactOver) => {
		const base = extract();
		const ai = extract({
			contact: base.contact && { ...base.contact, ...contactOver },
			messages: [
				msg({
					date: '2026-11-06',
					dateSource: 'stated',
					direction: 'inbound',
					summary: 'Jordan asked for a call.',
					...over,
				}),
			],
		});
		const { db, send } = await setup(ai);
		seedStored(db);
		const r = (await (await send({ text: STORED_TEXT, force: true })).json()) as ThreadReview;
		expect(r.interactions).toHaveLength(1);
		expect(r.interactions[0]?.alreadyLogged).toBeUndefined();
	});
});
