import { eq, sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { GoogleSettings } from '../../shared/google.js';
import type { Generate } from '../ai/run.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import {
	application,
	company,
	contact,
	dolActivity,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	proposal,
	setting,
	task,
} from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createJob, statusByRole } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';
import { planReply } from './plan.js';
import { confirmProposal, undoProposal } from './proposals.js';
import type { MailRow, ReplyRead } from './read.js';
import { triageReply } from './triage.js';

/** A recruiter's reply: round 3 is tomorrow at 11:00 Eastern. */
const NOW = Date.parse('2026-11-26T15:00:00Z');
const ROUND_3 = '2026-11-27T11:00:00-05:00';
const TEXT = [
	'Hi Renée,',
	"Looking forward to your technical interview tomorrow, November 27 at 11:00 AM ET. You'll be meeting with Theo Marchetti (theo.marchetti@kestrelads.com).",
	'A few tips: be ready to talk through system design tradeoffs. Expect live coding in TypeScript.',
	'Please finish the pre-read before the call.',
	'Best,',
	'Marisol Grant Avery',
].join('\n');

const READ: ReplyRead = {
	summary: 'Marisol confirms round 3 with Theo tomorrow at 11 and shares tips.',
	signal: 'interview',
	evidence: 'technical interview tomorrow',
	people: [
		{
			name: 'Theo Marchetti',
			email: 'theo.marchetti@kestrelads.com',
			role: 'interviewer',
			evidence: 'meeting with Theo Marchetti (theo.marchetti@kestrelads.com)',
		},
		{ name: 'Marisol Grant Avery', role: 'recruiter', evidence: 'Marisol Grant Avery' },
	],
	times: [{ startsAt: ROUND_3, evidence: 'November 27 at 11:00 AM ET' }],
	aboutInterview: { evidence: 'your technical interview tomorrow' },
	nextStep: { title: 'Finish the pre-read', evidence: 'finish the pre-read before the call' },
	prepTips: [
		{
			text: 'Be ready to talk through system design tradeoffs',
			evidence: 'be ready to talk through system design tradeoffs',
		},
		{ text: 'Expect live coding in TypeScript', evidence: 'Expect live coding in TypeScript' },
	],
};

const ASK: GoogleSettings['whenEmailArrives'] = {
	contact: 'ask',
	interview: 'ask',
	task: 'ask',
	prep: 'ask',
};
const TZ = 'America/Toronto';

function setup() {
	const db = tempDb();
	enableDol(db);
	const jobId = createJob(
		db,
		{ company: 'Kestrel Ads', title: 'Staff Full Stack Engineer' },
		NOW,
	).id;
	const companyId = db.select().from(job).where(eq(job.id, jobId)).get()?.companyId ?? null;
	const ariel = db
		.insert(contact)
		.values({
			name: 'Marisol Grant Avery',
			email: 'marisol.grantavery@kestrelads.com',
			company: 'Kestrel Ads',
			companyId,
			createdAt: NOW,
		})
		.returning()
		.get().id;
	db.insert(jobContact).values({ jobId, contactId: ariel, role: 'recruiter' }).run();
	const theo = db
		.insert(contact)
		.values({ name: 'Theo Marchetti', company: 'Kestrel Ads', companyId, createdAt: NOW })
		.returning()
		.get().id;
	const round = (
		n: number,
		kind: 'phone_screen' | 'technical',
		startsAt: string,
		people?: string,
	) =>
		db
			.insert(interview)
			.values({ jobId, round: n, kind, startsAt, durationMin: 60, people, createdAt: NOW })
			.returning()
			.get().id;
	round(1, 'phone_screen', '2026-10-28T13:00:00-04:00');
	round(2, 'technical', '2026-11-19T14:00:00-05:00');
	const round3 = round(3, 'technical', ROUND_3, 'Sam Lee');
	const reply = (o: Partial<typeof mailMessage.$inferInsert> = {}): MailRow =>
		db
			.insert(mailMessage)
			.values({
				gmailId: `g${Math.random()}`,
				threadId: 't',
				kind: 'reply',
				fromEmail: 'marisol.grantavery@kestrelads.com',
				fromName: 'Marisol Grant Avery',
				subject: 'Your interview tomorrow',
				date: NOW,
				text: TEXT,
				jobId,
				contactId: ariel,
				state: 'done',
				createdAt: NOW,
				...o,
			})
			.returning()
			.get();
	const plan = (
		msg: MailRow,
		read: Partial<ReplyRead> = {},
		prefs = ASK,
		own: ReadonlySet<string> = new Set(['renee@example.com']),
	) => {
		db.transaction((tx) =>
			planReply(tx, { now: () => NOW, own }, msg, { ...READ, ...read }, prefs, TZ),
		);
		return db.select().from(proposal).where(eq(proposal.mailMessageId, msg.id)).all();
	};
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
	};
	const contactOf = (id: number) => db.select().from(contact).where(eq(contact.id, id)).get();
	const roundOf = (id: number) => db.select().from(interview).where(eq(interview.id, id)).get();
	return { db, deps, jobId, ariel, theo, round3, reply, plan, contactOf, roundOf };
}

const kinds = (rows: { kind: string; state: string }[]) => rows.map((r) => [r.kind, r.state]);

describe('planReply', () => {
	it('Kestrel Ads: logs nothing new, links round 3, adds Theo to it with their email, and asks for the task and prep tips', () => {
		const s = setup();
		const msg = s.reply();
		const rows = s.plan(msg);
		expect(kinds(rows)).toEqual([
			['link_round', 'applied'],
			['fill_contact', 'applied'],
			['person_round', 'applied'],
			['task', 'open'],
			['prep', 'open'],
		]);
		const by = (k: string) => rows.find((r) => r.kind === k);
		expect(by('fill_contact')?.payload).toMatchObject({
			contactId: s.theo,
			fields: { email: 'theo.marchetti@kestrelads.com' },
		});
		expect(by('person_round')?.payload).toEqual({
			contactId: s.theo,
			name: 'Theo Marchetti',
			interviewId: s.round3,
			addToJob: true,
		});
		expect(by('link_round')?.payload).toEqual({
			interviewId: s.round3,
			round: 3,
			startsAt: ROUND_3,
		});
		// The task is due at the round; the tips go on round 3.
		expect(by('task')?.payload).toEqual({ title: 'Finish the pre-read', dueDate: ROUND_3 });
		expect(by('prep')?.payload).toMatchObject({ interviewId: s.round3 });
		expect(by('task')?.evidence).toBe('finish the pre-read before the call');

		// What was done, with exactly what it changed.
		expect(by('link_round')?.undo).toEqual({ kind: 'link_round', interviewId: s.round3 });
		expect(by('fill_contact')?.undo).toEqual({
			kind: 'fill_contact',
			contactId: s.theo,
			filled: ['email'],
		});
		expect(by('person_round')?.undo).toEqual({
			kind: 'person_round',
			interviewId: s.round3,
			addedName: 'Theo Marchetti',
			jobContactAdded: true,
		});
		expect(
			s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()?.interviewId,
		).toBe(s.round3);
		expect(s.contactOf(s.theo)?.email).toBe('theo.marchetti@kestrelads.com');
		expect(s.roundOf(s.round3)?.people).toBe('Sam Lee, Theo Marchetti');
		expect(s.db.select().from(jobContact).where(eq(jobContact.contactId, s.theo)).all()).toEqual([
			{ jobId: s.jobId, contactId: s.theo, role: 'interviewer' },
		]);
		// No new round, no new person, no log entry: Marisol is on the job and the check logs the email.
		expect(s.db.select().from(interview).all()).toHaveLength(3);
		expect(s.db.select().from(contact).all()).toHaveLength(2);
		expect(s.db.select().from(interaction).all()).toEqual([]);
		expect(s.db.select().from(task).all()).toEqual([]);
	});

	it('a time 90 minutes from a round links it; 3 hours off proposes a new round', () => {
		const s = setup();
		const near = s.plan(s.reply(), {
			times: [{ startsAt: '2026-11-27T12:30:00-05:00', evidence: 'November 27' }],
		});
		expect(near.find((r) => r.kind === 'link_round')?.payload).toMatchObject({
			interviewId: s.round3,
		});
		expect(near.some((r) => r.kind === 'interview')).toBe(false);

		const t = setup();
		const far = t.plan(t.reply(), {
			times: [{ startsAt: '2026-11-27T14:00:00-05:00', evidence: 'November 27' }],
		});
		expect(far.some((r) => r.kind === 'link_round')).toBe(false);
		expect(far.find((r) => r.kind === 'interview')).toMatchObject({
			state: 'open',
			payload: { startsAt: '2026-11-27T14:00:00-05:00' },
		});
		// No round to put Theo on: they are offered for the job instead, and the tips go to job notes.
		expect(far.find((r) => r.kind === 'prep')?.payload).toMatchObject({ interviewId: null });
		expect(far.find((r) => r.kind === 'contact')?.payload).toMatchObject({
			existingContactId: t.theo,
		});
	});

	it('the same time written in Pacific time links round 3', () => {
		const s = setup();
		const rows = s.plan(s.reply(), {
			times: [{ startsAt: '2026-11-27T08:00:00-08:00', evidence: 'November 27' }],
		});
		expect(rows.find((r) => r.kind === 'link_round')?.payload).toMatchObject({
			interviewId: s.round3,
		});
		expect(rows.some((r) => r.kind === 'interview')).toBe(false);
	});

	it('about the interview with no time: the next upcoming round, else a round that needs a time', () => {
		const s = setup();
		const rows = s.plan(s.reply(), { times: [] });
		expect(rows.find((r) => r.kind === 'link_round')?.payload).toMatchObject({
			interviewId: s.round3,
		});
		const after = s.plan(s.reply({ date: Date.parse('2026-11-28T12:00:00Z') }), { times: [] });
		expect(after.some((r) => r.kind === 'link_round')).toBe(false);
		const iv = after.find((r) => r.kind === 'interview');
		expect(iv?.state).toBe('open');
		expect(iv?.payload).not.toHaveProperty('startsAt');
	});

	it('a thank-you for a past interview links the round that just happened, never the next one', () => {
		const s = setup();
		const thanks = 'Thank you for interviewing with us last week';
		const msg = s.reply({ text: `${thanks}. We will be in touch.\n${TEXT}` });
		const past = s.plan(msg, {
			times: [],
			people: [],
			aboutInterview: { evidence: thanks },
		});
		const round2 = s.db.select().from(interview).where(eq(interview.round, 2)).get()?.id;
		expect(past.find((r) => r.kind === 'link_round')?.payload).toMatchObject({
			interviewId: round2,
		});
		expect(past.some((r) => r.kind === 'interview')).toBe(false);

		// The AI can say so too, when the words it quotes don't.
		const t = setup();
		const flagged = t.plan(t.reply(), {
			times: [],
			people: [],
			aboutInterview: { evidence: 'your technical interview', past: true },
		});
		expect(flagged.find((r) => r.kind === 'link_round')?.payload).toMatchObject({ round: 2 });

		// About the next one: still linked to it.
		const u = setup();
		const next = u.plan(u.reply(), { times: [], people: [] });
		expect(next.find((r) => r.kind === 'link_round')?.payload).toMatchObject({
			interviewId: u.round3,
		});
	});

	it('a time in the past that matches no round links nothing and proposes no new round', () => {
		const s = setup();
		const rows = s.plan(s.reply(), {
			times: [{ startsAt: '2026-11-19T09:00:00-05:00', evidence: 'November 27' }],
			people: [],
		});
		expect(rows.some((r) => r.kind === 'link_round' || r.kind === 'interview')).toBe(false);
	});

	it('several offered times: no round linked or made, one round that needs a time (audit 1)', () => {
		const s = setup();
		// "Tomorrow 10am or 12pm?": 12pm is an hour from round 3, 10am nobody confirmed.
		const offered = [
			{ startsAt: '2026-11-27T10:00:00-05:00', evidence: 'tomorrow 10am' },
			{ startsAt: '2026-11-27T12:00:00-05:00', evidence: 'or 12pm' },
		];
		const rows = s.plan(s.reply(), { times: offered }, { ...ASK, interview: 'auto' });
		expect(rows.some((r) => r.kind === 'link_round' || r.kind === 'person_round')).toBe(false);
		const iv = rows.find((r) => r.kind === 'interview');
		expect(iv?.state).toBe('open');
		expect(iv?.payload).not.toHaveProperty('startsAt');
		expect(iv?.evidence).toBe('tomorrow 10am\nor 12pm');
		expect(s.db.select().from(interview).all()).toHaveLength(3);
		expect(s.roundOf(s.round3)?.people).toBe('Sam Lee');
	});

	it('repeated prep tips are not added again (audit 9)', () => {
		const s = setup();
		const auto = { ...ASK, prep: 'auto' } as const;
		expect(s.plan(s.reply(), {}, auto).find((r) => r.kind === 'prep')?.state).toBe('applied');
		const second = s.plan(s.reply(), {}, auto);
		expect(second.some((r) => r.kind === 'prep')).toBe(false);
		expect(s.roundOf(s.round3)?.prepNotes).toBe(
			'- Be ready to talk through system design tradeoffs\n- Expect live coding in TypeScript',
		);
		// With no round, the same tips already in the job notes.
		s.db.delete(interview).run();
		const noRound: Partial<ReplyRead> = { times: [], aboutInterview: null, nextStep: null };
		const a = s.plan(s.reply({ subject: 'Take-home' }), noRound).find((r) => r.kind === 'prep');
		const b = s.plan(s.reply({ subject: 'Again' }), noRound).find((r) => r.kind === 'prep');
		expect(confirmProposal(s.deps, a?.id ?? 0)).toMatchObject({ ok: true });
		expect(confirmProposal(s.deps, b?.id ?? 0)).toMatchObject({
			proposal: { state: 'dismissed' },
		});
		const notes = s.db.select().from(job).get()?.notes ?? '';
		expect(notes.match(/Expect live coding/g)).toHaveLength(1);
	});

	it('a hiring-system sender is never a person, but named people still are', () => {
		const s = setup();
		const read: Partial<ReplyRead> = {
			signal: 'none',
			times: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
			people: [{ name: 'Priya Shah', email: 'priya@kestrelads.com', evidence: 'Priya Shah' }],
		};
		for (const fromEmail of ['no-reply@greenhouse.io', 'noreply@kestrelads.com']) {
			const rows = s.plan(
				s.reply({
					fromEmail,
					fromName: 'Kestrel Ads Hiring',
					contactId: null,
					text: `${TEXT}\nPriya Shah (priya@kestrelads.com) will be in touch.`,
				}),
				read,
			);
			expect(rows.map((r) => r.payload)).toEqual([
				{ name: 'Priya Shah', email: 'priya@kestrelads.com' },
			]);
			s.db.delete(proposal).run();
		}
		// Their own address is never a person either.
		const own = s.plan(s.reply({ fromEmail: 'ats@greenhouse.io', contactId: null }), {
			...read,
			people: [{ name: 'Renée', email: 'renee@example.com', evidence: 'Hi Renée' }],
		});
		expect(own).toEqual([]);
	});

	it('planning the same message twice adds nothing', async () => {
		const s = setup();
		const msg = s.reply();
		const first = s.plan(msg, {}, { ...ASK, task: 'auto' });
		expect(s.plan(msg, {}, { ...ASK, task: 'auto' })).toEqual(first);
		expect(s.db.select().from(task).all()).toHaveLength(1);
		expect(s.roundOf(s.round3)?.people).toBe('Sam Lee, Theo Marchetti');

		// And through the mail check: a reply already read is not read or planned again.
		const generate: Generate = async () => ({ output: READ, inputTokens: 1, outputTokens: 1 });
		s.deps.secrets.set('anthropic_api_key', 'sk-test');
		const deps = { ...s.deps, generate };
		const pending = s.reply({ state: 'pending' });
		expect(await triageReply(deps, pending.id)).toEqual({ result: 'done', read: true });
		const count = s.db.select().from(proposal).all().length;
		expect(await triageReply(deps, pending.id)).toEqual({ result: 'skipped', read: false });
		expect(s.db.select().from(proposal).all()).toHaveLength(count);
	});

	it('an address, phone or title the email does not give is never filled or proposed (final I3)', () => {
		const s = setup();
		const rows = s.plan(s.reply(), {
			people: [
				{
					name: 'Theo Marchetti',
					// Guessed: TEXT gives theo.marchetti@kestrelads.com, no phone and no title.
					email: 'theo@kestrelads.com',
					phone: '+1 416 555 0100',
					title: 'Staff Engineer',
					role: 'interviewer',
					evidence: 'Theo Marchetti',
				},
				{
					name: 'Priya Shah',
					email: 'priya@kestrelads.com',
					title: 'Engineering Manager',
					evidence: 'Theo Marchetti',
				},
			],
		});
		expect(rows.find((r) => r.kind === 'fill_contact')).toBeUndefined();
		expect(s.contactOf(s.theo)).toMatchObject({ email: null, phone: null, title: null });
		expect(rows.find((r) => r.kind === 'contact')?.payload).toEqual({
			name: 'Priya Shah',
			email: '',
		});
	});

	it('a known person with an email is never overwritten', () => {
		const s = setup();
		s.db
			.update(contact)
			.set({ email: 'theo@personal.dev', title: 'Engineer' })
			.where(eq(contact.id, s.theo))
			.run();
		const rows = s.plan(s.reply({ text: `${TEXT}\nTheo, Staff Engineer, +1 (416) 555-0100` }), {
			people: [
				{
					name: 'theo  marchetti',
					email: 'theo.marchetti@kestrelads.com',
					title: 'Staff Engineer',
					phone: '+1 416 555 0100',
					role: 'interviewer',
					evidence: 'Theo Marchetti',
				},
			],
		});
		const fill = rows.find((r) => r.kind === 'fill_contact');
		expect(fill?.payload).toEqual({
			contactId: s.theo,
			name: 'Theo Marchetti',
			fields: { phone: '+1 416 555 0100' },
		});
		expect(s.contactOf(s.theo)).toMatchObject({
			email: 'theo@personal.dev',
			title: 'Engineer',
			phone: '+1 416 555 0100',
		});
		expect(fill?.undo).toEqual({ kind: 'fill_contact', contactId: s.theo, filled: ['phone'] });
	});

	it('an open task with the same title is not proposed again', () => {
		const s = setup();
		s.db
			.insert(task)
			.values({ jobId: s.jobId, title: ' finish  the PRE-READ ', createdAt: NOW })
			.run();
		expect(s.plan(s.reply()).some((r) => r.kind === 'task')).toBe(false);
	});

	it('a second email proposes no task or new round that an open proposal already holds', () => {
		const s = setup();
		const NEW = '2026-12-04T11:00:00-05:00';
		const read: Partial<ReplyRead> = {
			times: [{ startsAt: NEW, evidence: 'November 27' }],
			people: [],
			prepTips: [],
			nextStep: { title: 'Finish the pre-read', evidence: 'finish the pre-read' },
		};
		const first = s.plan(s.reply(), read);
		expect(kinds(first)).toEqual([
			['interview', 'open'],
			['task', 'open'],
		]);
		// The same round written in another zone, and the same task in other case and spacing.
		const second = s.plan(s.reply(), {
			...read,
			times: [{ startsAt: '2026-12-04T08:00:00-08:00', evidence: 'November 27' }],
			nextStep: { title: '  finish the  PRE-READ', evidence: 'finish the pre-read' },
		});
		expect(second).toEqual([]);
		// Another time is another round.
		const third = s.plan(s.reply(), {
			...read,
			times: [{ startsAt: '2026-12-05T11:00:00-05:00', evidence: 'November 27' }],
		});
		expect(kinds(third)).toEqual([['interview', 'open']]);
	});

	it('confirming a copy of a task or round already confirmed adds nothing and dismisses it', () => {
		const s = setup();
		const NEW = '2026-12-04T11:00:00-05:00';
		const rows = s.plan(s.reply(), {
			times: [{ startsAt: NEW, evidence: 'November 27' }],
			people: [],
			prepTips: [],
			nextStep: { title: 'Finish the pre-read', evidence: 'finish the pre-read' },
		});
		// Proposed by a second email before either was confirmed (as before this check existed).
		const copies = rows.map((r) =>
			s.db
				.insert(proposal)
				.values({ ...r, id: undefined, mailMessageId: s.reply().id, undo: null })
				.returning()
				.get(),
		);
		for (const r of rows) expect(confirmProposal(s.deps, r.id)).toMatchObject({ ok: true });
		for (const c of copies)
			expect(confirmProposal(s.deps, c.id)).toMatchObject({
				ok: true,
				proposal: { id: c.id, state: 'dismissed' },
			});
		expect(s.db.select().from(task).all()).toHaveLength(1);
		expect(s.db.select().from(interview).all()).toHaveLength(4);
	});

	it('prefs: task set to auto is applied; status is never automatic even if asked', () => {
		const s = setup();
		const prefs = { ...ASK, task: 'auto', status: 'auto' } as unknown as typeof ASK;
		const rows = s.plan(
			s.reply(),
			{
				signal: 'rejection',
				evidence: 'not moving forward',
				nextStep: {
					title: 'Finish the pre-read',
					due: '2026-11-27',
					evidence: 'finish the pre-read',
				},
			},
			prefs,
		);
		const t = rows.find((r) => r.kind === 'task');
		expect(t?.state).toBe('applied');
		const made = s.db.select().from(task).all();
		expect(made).toMatchObject([
			{ jobId: s.jobId, title: 'Finish the pre-read', dueDate: '2026-11-27' },
		]);
		expect(t?.undo).toEqual({ kind: 'task', taskId: made[0]?.id });
		expect(rows.find((r) => r.kind === 'status')).toMatchObject({
			state: 'open',
			payload: { statusRole: 'rejected' },
		});
		expect(s.db.select().from(job).get()?.statusId).not.toBe(statusByRole(s.db, 'rejected').id);
		// Prep was left on ask.
		expect(rows.find((r) => r.kind === 'prep')?.state).toBe('open');
	});

	it('prep tips with no round go to the job notes when confirmed', () => {
		const s = setup();
		s.db.delete(interview).run();
		const rows = s.plan(s.reply({ subject: 'Take-home' }), {
			signal: 'assessment',
			times: [],
			aboutInterview: null,
			nextStep: null,
		});
		expect(rows.find((r) => r.kind === 'task')?.payload).toEqual({
			title: 'Complete the assessment',
		});
		const prep = rows.find((r) => r.kind === 'prep');
		expect(prep?.payload).toMatchObject({ interviewId: null });
		expect(confirmProposal(s.deps, prep?.id ?? 0)).toMatchObject({ ok: true });
		const notes = s.db.select().from(job).get()?.notes ?? '';
		expect(notes).toContain('- Be ready to talk through system design tradeoffs');
		expect(notes).toContain('- Expect live coding in TypeScript');
		expect(
			s.db
				.select()
				.from(proposal)
				.where(eq(proposal.id, prep?.id ?? 0))
				.get(),
		).toMatchObject({
			state: 'confirmed',
			undo: { kind: 'prep', interviewId: null },
		});
	});

	it('prep tips confirmed on a round append to its prep notes', () => {
		const s = setup();
		s.db
			.update(interview)
			.set({ prepNotes: 'Review the job post' })
			.where(eq(interview.id, s.round3))
			.run();
		const prep = s.plan(s.reply()).find((r) => r.kind === 'prep');
		// Theo went on the round (a push); say the sync has run since.
		s.db.update(interview).set({ calendarDirty: false }).where(eq(interview.id, s.round3)).run();
		confirmProposal(s.deps, prep?.id ?? 0);
		expect(s.roundOf(s.round3)?.prepNotes).toBe(
			'Review the job post\n\n- Be ready to talk through system design tradeoffs\n- Expect live coding in TypeScript',
		);
		// Prep notes aren't in the Calendar event: no push for them.
		expect(s.roundOf(s.round3)?.calendarDirty).toBe(false);
	});

	it('Theo on round 3 marks it for a Calendar push (people are in the event)', () => {
		const s = setup();
		s.plan(s.reply());
		expect(s.roundOf(s.round3)?.calendarDirty).toBe(true);
	});

	it('an automatic contact records everything it changed', () => {
		const s = setup();
		const priya = s.db
			.insert(contact)
			.values({
				name: 'Priya Shah',
				email: 'priya@gmail.com',
				company: 'Kestrel Ads',
				createdAt: NOW,
			})
			.returning()
			.get().id;
		const quiet: Partial<ReplyRead> = {
			signal: 'none',
			people: [],
			times: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
		};
		const logged = (msg: MailRow) =>
			s.db
				.insert(interaction)
				.values({
					jobId: s.jobId,
					kind: 'email',
					date: '2026-11-26',
					summary: msg.subject,
					gmailMessageId: msg.gmailId,
					createdAt: NOW,
				})
				.run();
		const auto = { ...ASK, contact: 'auto' } as const;
		// Her new address is on the company's domain, so the app may act on it.
		s.db.update(company).set({ website: 'https://kestrelads.com' }).run();

		// Known by name with another address: the new one goes to her other emails.
		const msg = s.reply({
			fromEmail: 'priya@kestrelads.com',
			fromName: 'Priya Shah',
			contactId: null,
		});
		logged(msg);
		const [row] = s.plan(msg, quiet, auto);
		expect(row).toMatchObject({ kind: 'contact', state: 'applied' });
		expect(row?.undo).toEqual({
			kind: 'contact',
			contactId: priya,
			created: false,
			jobContactAdded: true,
			addedEmail: { field: 'otherEmails', value: 'priya@kestrelads.com' },
			mailContact: { previous: null },
			interactionContact: { previous: null },
		});
		expect(s.contactOf(priya)?.otherEmails).toEqual(['priya@kestrelads.com']);

		// A new person the email names (not the sender): created, and the reply still names Marisol.
		const named = s.plan(
			s.reply(),
			{
				...quiet,
				people: [{ name: 'Lee Wong', email: 'lee@kestrelads.com', evidence: 'Lee Wong' }],
			},
			auto,
		);
		const lee = named.find((r) => r.kind === 'contact');
		expect(lee?.undo).toMatchObject({
			created: true,
			jobContactAdded: true,
			addedEmail: null,
			mailContact: null,
			interactionContact: null,
		});
	});

	it('a time not written as ISO: the one upcoming round is linked; with several, nothing new', () => {
		const s = setup();
		const loose: Partial<ReplyRead> = {
			times: [{ startsAt: 'Friday at 11am', evidence: 'November 27' }],
		};
		const one = s.plan(s.reply(), loose);
		expect(one.find((r) => r.kind === 'link_round')?.payload).toMatchObject({
			interviewId: s.round3,
		});
		expect(one.some((r) => r.kind === 'interview')).toBe(false);

		const t = setup();
		t.db
			.insert(interview)
			.values({
				jobId: t.jobId,
				round: 4,
				kind: 'final',
				startsAt: '2026-12-04T11:00:00-05:00',
				createdAt: NOW,
			})
			.run();
		const two = t.plan(t.reply(), loose);
		expect(two.some((r) => r.kind === 'link_round' || r.kind === 'interview')).toBe(false);
		// No round: the tips wait for the job notes, and Theo is offered for the job.
		expect(two.find((r) => r.kind === 'prep')?.payload).toMatchObject({ interviewId: null });
	});

	it('an invitation to schedule (no time, not about a booked round) is never linked to round 3', () => {
		const s = setup();
		const rows = s.plan(s.reply(), { times: [], aboutInterview: null, signal: 'interview' });
		expect(rows.some((r) => r.kind === 'link_round')).toBe(false);
		const iv = rows.find((r) => r.kind === 'interview');
		expect(iv?.state).toBe('open');
		expect(iv?.payload).not.toHaveProperty('startsAt');
	});

	it('the sender goes on a round only when the email says they interview', () => {
		const s = setup();
		const theo = READ.people[0];
		const rows = s.plan(s.reply(), {
			people: [
				...(theo ? [theo] : []),
				{ name: 'Marisol Grant Avery', evidence: 'Marisol Grant Avery' },
			],
		});
		expect(
			rows
				.filter((r) => r.kind === 'person_round')
				.map((r) => (r.payload as { name: string }).name),
		).toEqual(['Theo Marchetti']);
		expect(s.roundOf(s.round3)?.people).toBe('Sam Lee, Theo Marchetti');

		const t = setup();
		const asInterviewer = t.plan(t.reply(), {
			people: [
				{ name: 'Marisol Grant Avery', role: 'interviewer', evidence: 'Marisol Grant Avery' },
			],
		});
		expect(asInterviewer.find((r) => r.kind === 'person_round')?.payload).toMatchObject({
			contactId: t.ariel,
			addToJob: false,
		});
	});

	it('mail from an unknown address never puts a person it names on a round or links them on its own', () => {
		const s = setup();
		const theo = READ.people[0];
		const impostor = s.reply({
			fromEmail: 'theo.marchetti.recruiting@gmail.com',
			fromName: 'Theo Marchetti',
			contactId: null,
		});
		const rows = s.plan(
			impostor,
			{ people: theo ? [{ ...theo, email: undefined }] : [] },
			{ ...ASK, contact: 'auto' },
		);
		// The round is still linked (undoable logging); nobody is put on it or filled in.
		expect(rows.some((r) => r.kind === 'person_round' || r.kind === 'fill_contact')).toBe(false);
		expect(rows.find((r) => r.kind === 'link_round')?.state).toBe('applied');
		// Theo can still be linked to the job, but only with their OK, even with people set to automatic.
		expect(rows.find((r) => r.kind === 'contact')).toMatchObject({
			state: 'open',
			payload: { existingContactId: s.theo },
		});
		expect(s.roundOf(s.round3)?.people).toBe('Sam Lee');
		expect(s.contactOf(s.theo)?.email).toBeNull();
		expect(s.db.select().from(jobContact).where(eq(jobContact.contactId, s.theo)).all()).toEqual(
			[],
		);

		// From the company's own domain, the same email is trusted.
		const t = setup();
		t.db.update(company).set({ website: 'https://kestrelads.com' }).run();
		const trusted = t.plan(
			t.reply({ fromEmail: 'talent@kestrelads.com', fromName: 'Talent', contactId: null }),
			{ people: theo ? [theo] : [] },
		);
		expect(trusted.find((r) => r.kind === 'person_round')?.state).toBe('applied');
	});

	it('their own name is never a person, with DOL tracking off too', () => {
		const s = setup();
		enableDol(s.db, false);
		s.db
			.insert(setting)
			.values({
				key: 'contact',
				value: JSON.stringify({ firstName: 'Renée', lastName: 'Martin' }),
				updatedAt: NOW,
			})
			.onConflictDoUpdate({
				target: setting.key,
				set: { value: JSON.stringify({ firstName: 'Renée', lastName: 'Martin' }) },
			})
			.run();
		const rows = s.plan(s.reply({ fromEmail: 'ats@greenhouse.io', contactId: null }), {
			signal: 'none',
			times: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
			people: [
				{ name: 'renée  martin', evidence: 'Renée Martin' },
				{ name: 'Renée Dupont', evidence: 'Renée Dupont' },
			],
		});
		expect(rows.map((r) => (r.payload as { name: string }).name)).toEqual(['Renée Dupont']);
	});

	it('their own name matches with or without its accents', () => {
		const s = setup();
		s.db
			.insert(setting)
			.values({
				key: 'contact',
				value: JSON.stringify({ firstName: 'Renée', lastName: 'Martin' }),
				updatedAt: NOW,
			})
			.onConflictDoUpdate({
				target: setting.key,
				set: { value: JSON.stringify({ firstName: 'Renée', lastName: 'Martin' }) },
			})
			.run();
		const rows = s.plan(s.reply({ fromEmail: 'ats@greenhouse.io', contactId: null }), {
			signal: 'none',
			times: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
			people: [
				{ name: 'Renee Martin', evidence: 'Hi Renee Martin' },
				{ name: 'Andrea Martin', evidence: 'Andrea Martin' },
			],
		});
		expect(rows.map((r) => (r.payload as { name: string }).name)).toEqual(['Andrea Martin']);
	});

	it('an automatic item that fails stays open, is logged, and the rest still apply', () => {
		const s = setup();
		s.db.run(
			sql`create trigger no_tasks before insert on task begin select raise(abort, 'boom'); end`,
		);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const rows = s.plan(s.reply(), {}, { ...ASK, task: 'auto' });
			expect(kinds(rows)).toEqual([
				['link_round', 'applied'],
				['fill_contact', 'applied'],
				['person_round', 'applied'],
				['task', 'open'],
				['prep', 'open'],
			]);
			const t = rows.find((r) => r.kind === 'task');
			expect(log).toHaveBeenCalledTimes(1);
			expect(String(log.mock.calls[0]?.[0])).toContain(`automatic task (proposal ${t?.id})`);
			expect(JSON.stringify(log.mock.calls)).not.toContain('pre-read');
		} finally {
			log.mockRestore();
		}
	});
	it('a second rejection email adds no second "Mark as Rejected" while one is open (phase 2 #17)', () => {
		const s = setup();
		const rejection = { signal: 'rejection', evidence: 'not moving forward' } as const;
		s.plan(s.reply({ subject: 'Your application' }), rejection);
		const second = s.plan(s.reply({ subject: 'Sorry' }), rejection);
		expect(second.some((r) => r.kind === 'status')).toBe(false);
		const all = s.db.select().from(proposal).where(eq(proposal.kind, 'status')).all();
		expect(all).toHaveLength(1);
		// An offer is a different ask, and still made.
		const offer = s.plan(s.reply({ subject: 'Offer' }), { signal: 'offer', evidence: 'offer' });
		expect(offer.find((r) => r.kind === 'status')?.payload).toMatchObject({ statusRole: 'offer' });
	});

	it("a new round's kind comes from the AI read; the subject's words are only a fallback (phase 2 #7)", () => {
		const s = setup();
		const invite = { times: [], aboutInterview: null, signal: 'interview' } as const;
		const kindOf = (rows: { kind: string; payload: unknown }[]) =>
			(rows.find((r) => r.kind === 'interview')?.payload as { kind: string } | undefined)?.kind;
		// "Phone" in a signature-free line would say phone_screen; the read says otherwise.
		expect(
			kindOf(
				s.plan(s.reply({ subject: 'Next step: phone call with our CTO' }), {
					...invite,
					roundKind: 'other',
				}),
			),
		).toBe('other');
		s.db.delete(proposal).run();
		expect(
			kindOf(
				s.plan(s.reply({ subject: 'Next step', text: 'Let us find a time.' }), {
					...invite,
					roundKind: 'phone_screen',
				}),
			),
		).toBe('phone_screen');
		s.db.delete(proposal).run();
		expect(kindOf(s.plan(s.reply({ subject: 'Phone screen', text: 'Hi' }), invite))).toBe(
			'phone_screen',
		);
	});

	it('an application confirmation for a Saved job asks to mark it Applied on that day (phase 2 #2)', () => {
		const s = setup();
		const ack = {
			signal: 'none',
			evidence: '',
			people: [],
			times: [],
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
		} as const;
		const saved = statusByRole(s.db, 'saved').id;
		expect(s.db.select().from(job).get()?.statusId).toBe(saved);
		const msg = s.reply({
			fromEmail: 'no-reply@us.greenhouse-mail.io',
			fromName: 'Kestrel Ads Hiring',
			subject: 'Thank you for applying to Kestrel Ads',
			text: 'We received your application.',
		});
		const rows = s.plan(msg, ack);
		expect(kinds(rows)).toEqual([['status', 'open']]);
		expect(rows[0]?.payload).toEqual({
			statusRole: 'applied',
			fromStatusId: saved,
			date: '2026-11-26',
		});

		// Confirm runs the Applied flow: the application and its DOL row, then the status.
		const id = rows[0]?.id ?? 0;
		expect(confirmProposal(s.deps, id)).toMatchObject({ ok: true });
		expect(s.db.select().from(job).get()?.statusId).toBe(statusByRole(s.db, 'applied').id);
		const app = s.db.select().from(application).all();
		expect(app).toMatchObject([{ jobId: s.jobId, date: '2026-11-26', method: 'Web site' }]);
		expect(s.db.select().from(dolActivity).all()).toMatchObject([
			{ origin: 'application', originId: app[0]?.id, state: 'logged', date: '2026-11-26' },
		]);

		// Undo takes all of it back.
		expect(undoProposal(s.deps, id)).toMatchObject({ state: 'undone' });
		expect(s.db.select().from(job).get()?.statusId).toBe(saved);
		expect(s.db.select().from(application).all()).toEqual([]);
		expect(s.db.select().from(dolActivity).all()).toEqual([]);
	});

	it('no Applied ask once the job is past Saved, or when the email is a rejection (phase 2 #2)', () => {
		const s = setup();
		const ack = { signal: 'none', evidence: '', times: [], aboutInterview: null } as const;
		const fromAts = {
			fromEmail: 'no-reply@us.greenhouse-mail.io',
			subject: 'Thank you for your application',
		};
		const rejected = s.plan(s.reply(fromAts), { ...ack, signal: 'rejection', evidence: 'x' });
		expect(rejected.filter((r) => r.kind === 'status').map((r) => r.payload)).toMatchObject([
			{ statusRole: 'rejected' },
		]);
		s.db.delete(proposal).run();
		s.db
			.update(job)
			.set({ statusId: statusByRole(s.db, 'interviewing').id })
			.run();
		expect(s.plan(s.reply(fromAts), ack).some((r) => r.kind === 'status')).toBe(false);
	});
});
