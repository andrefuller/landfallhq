import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Signal } from '../../shared/mail.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import {
	company,
	contact,
	dolActivity,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	proposal,
	status,
	task,
} from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createJob, statusByRole } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';
import { planReply } from './plan.js';
import { confirmProposal, dismissProposal, listProposals, undoProposal } from './proposals.js';
import { acceptSignal } from './quote.js';
import type { ReplyRead } from './read.js';

type Out = { proposedTimes?: string[]; request?: string };
const ASK = { contact: 'ask', interview: 'ask', task: 'ask', prep: 'ask' } as const;

const NOW = Date.UTC(2026, 10, 9, 12);

function setup() {
	const db = tempDb();
	enableDol(db);
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
	};
	const jobId = createJob(db, { company: 'Acme', title: 'Staff Engineer' }, NOW).id;
	const reply = (o: Partial<typeof mailMessage.$inferInsert> = {}) => {
		const row = db
			.insert(mailMessage)
			.values({
				gmailId: `g${Math.random()}`,
				threadId: 't',
				kind: 'reply',
				fromEmail: 'pat@acme.com',
				fromName: 'Pat Doe',
				subject: 'Next steps',
				date: NOW,
				text: 'Can we set up a phone screen?',
				jobId,
				state: 'done',
				createdAt: NOW,
				...o,
			})
			.returning()
			.get();
		db.insert(interaction)
			.values({
				jobId,
				kind: 'email',
				date: '2026-11-09',
				summary: row.subject,
				gmailMessageId: row.gmailId,
				createdAt: NOW,
			})
			.run();
		return row;
	};
	const propose = (signal: Signal, out: Out = {}, msg = reply()) => {
		const read: ReplyRead = {
			summary: '',
			signal,
			evidence: '',
			people: [],
			times: (out.proposedTimes ?? []).map((startsAt) => ({ startsAt, evidence: startsAt })),
			aboutInterview: null,
			nextStep: null,
			prepTips: [],
			...(out.request ? { request: out.request } : {}),
		};
		db.transaction((tx) =>
			planReply(tx, { now: () => NOW, own: new Set() }, msg, read, ASK, 'UTC'),
		);
		return { msg, rows: db.select().from(proposal).all() };
	};
	const statusOf = () => db.select().from(job).where(eq(job.id, jobId)).get()?.statusId;
	return { db, deps, jobId, reply, propose, statusOf };
}

describe('acceptSignal', () => {
	const out = (signal: Signal, evidence: string) => ({ signal, evidence });
	it('needs the evidence word for word (case and spacing aside) in the subject or opening', () => {
		expect(
			acceptSignal(out('offer', ' Pleased  to offer'), 'Hi', 'we are pleased to\noffer you'),
		).toBe('offer');
		expect(acceptSignal(out('rejection', 'not moving'), 'Update: Not Moving forward', '')).toBe(
			'rejection',
		);
		expect(acceptSignal(out('offer', 'pleased to offer you'), 'Hi', 'nothing here')).toBe('none');
		expect(acceptSignal(out('offer', '   '), 'Hi', 'offer')).toBe('none');
	});

	it('needs a quote long enough to mean something: a word like "offer" alone is not evidence', () => {
		expect(acceptSignal(out('offer', 'offer'), 'Hi', 'no offer yet')).toBe('none');
		expect(acceptSignal(out('rejection', ' no '), 'Hi', 'no news')).toBe('none');
		expect(acceptSignal(out('offer', 'an offer'), 'Hi', 'we have an offer')).toBe('offer');
	});
});

describe('planReply (proposals as before)', () => {
	it('interview: the first proposed time, phone_screen when the opening says phone or screen', () => {
		const s = setup();
		const { rows } = s.propose('interview', {
			proposedTimes: ['2026-11-12T15:00:00-05:00', 'Friday'],
		});
		expect(rows).toMatchObject([
			{
				kind: 'interview',
				payload: { kind: 'phone_screen', startsAt: '2026-11-12T15:00:00-05:00' },
			},
			{ kind: 'contact' },
		]);
	});

	it('interview: a time that is not ISO is left out; no phone or screen → other', () => {
		const s = setup();
		const msg = s.reply({ text: 'Can you meet the team Tuesday?', contactId: null });
		const { rows } = s.propose('interview', { proposedTimes: ['Tuesday 3pm'] }, msg);
		expect(rows[0]).toMatchObject({ kind: 'interview', payload: { kind: 'other' } });
		expect(rows[0]?.payload).not.toHaveProperty('startsAt');
	});

	it('interview: "Phone:" in a signature is not a phone screen', () => {
		const s = setup();
		const msg = s.reply({
			text: 'Can you meet the team Tuesday?\n\nPat Doe\nRecruiter\nPhone: +1 555 0100\nMobile: 555 0101',
			contactId: null,
		});
		const { rows } = s.propose('interview', { proposedTimes: ['2026-11-12T15:00:00-05:00'] }, msg);
		expect(rows[0]).toMatchObject({ kind: 'interview', payload: { kind: 'other' } });
	});

	it('rejection, offer, request, assessment', () => {
		const s = setup();
		s.propose('rejection');
		s.propose('offer');
		s.propose('request', { request: 'Send your portfolio' });
		const { rows } = s.propose('assessment');
		expect(rows.filter((r) => r.kind !== 'contact').map((r) => r.payload)).toEqual([
			{ statusRole: 'rejected', fromStatusId: s.statusOf() },
			{ statusRole: 'offer', fromStatusId: s.statusOf() },
			{ title: 'Send your portfolio' },
			{ title: 'Complete the assessment' },
		]);
	});

	it('none writes only the contact proposal; a known sender on the job gets none at all', () => {
		const s = setup();
		const pat = s.db
			.insert(contact)
			.values({ name: 'Pat Doe', email: 'pat@acme.com', createdAt: NOW })
			.returning()
			.get().id;
		// Known but not on this job: offered for linking, never as a new person.
		expect(s.propose('none').rows).toMatchObject([
			{ kind: 'contact', payload: { existingContactId: pat } },
		]);
		s.db.delete(proposal).run();
		s.db.insert(jobContact).values({ jobId: s.jobId, contactId: pat }).run();
		expect(s.propose('none', {}, s.reply({ contactId: pat })).rows).toEqual([]);
	});

	it('a contact proposal names an existing contact with the same name at the company', () => {
		const s = setup();
		const pat = s.db
			.insert(contact)
			.values({ name: 'Pat Doe', company: 'Acme', createdAt: NOW })
			.returning()
			.get().id;
		// From Acme's own domain, her empty email is filled at once; linking her to the job waits for them.
		s.db.update(company).set({ website: 'https://acme.com' }).run();
		expect(s.propose('none').rows.map((r) => [r.kind, r.state, r.payload])).toEqual([
			[
				'fill_contact',
				'applied',
				{ contactId: pat, name: 'Pat Doe', fields: { email: 'pat@acme.com' } },
			],
			['contact', 'open', { name: 'Pat Doe', email: 'pat@acme.com', existingContactId: pat }],
		]);
	});
});

describe('confirm and dismiss', () => {
	it('confirm interview → an interview row and a suggested DOL row', () => {
		const s = setup();
		const { rows } = s.propose('interview', { proposedTimes: ['2026-11-12T15:00:00-05:00'] });
		const id = rows[0]?.id ?? 0;
		const kicks: string[] = [];
		const r = confirmProposal(
			{ ...s.deps, scheduler: { kick: (n: string) => kicks.push(n) } as never },
			id,
		);
		expect(r).toMatchObject({ ok: true, proposal: { id, state: 'confirmed' } });
		expect(s.db.select().from(interview).all()).toMatchObject([
			{
				jobId: s.jobId,
				kind: 'phone_screen',
				startsAt: '2026-11-12T15:00:00-05:00',
				round: 1,
				calendarDirty: true,
			},
		]);
		// It also goes into Google Calendar, now rather than at the next sync.
		expect(kicks).toEqual(['calendar']);
		expect(s.db.select().from(dolActivity).all()).toMatchObject([
			{ state: 'suggested', origin: 'interview', jobId: s.jobId },
		]);
		expect(confirmProposal(s.deps, id)).toEqual({ ok: false, error: 'conflict' });
	});

	it('undo of a status move whose old status was deleted since leaves the job as it is', () => {
		const s = setup();
		const phone = s.db
			.insert(status)
			.values({ label: 'Phone screen', position: 99 })
			.returning()
			.get().id;
		s.db.update(job).set({ statusId: phone }).where(eq(job.id, s.jobId)).run();
		const { rows } = s.propose('offer');
		const id = rows.find((r) => r.kind === 'status')?.id ?? 0;
		expect(confirmProposal(s.deps, id)).toMatchObject({ ok: true });
		const offer = s.statusOf();
		s.db.delete(status).where(eq(status.id, phone)).run();
		expect(undoProposal(s.deps, id)).toMatchObject({ id, state: 'undone' });
		expect(s.statusOf()).toBe(offer);
	});

	it('undo of a new round unlinks its logged DOL row, so a round that reuses its id gets its own', () => {
		const s = setup();
		const { rows } = s.propose('interview', { proposedTimes: ['2026-11-12T15:00:00-05:00'] });
		const id = rows[0]?.id ?? 0;
		expect(confirmProposal(s.deps, id)).toMatchObject({ ok: true });
		s.db.update(dolActivity).set({ state: 'logged' }).run();
		expect(undoProposal(s.deps, id)).toMatchObject({ id, state: 'undone' });
		expect(s.db.select().from(interview).all()).toEqual([]);
		expect(s.db.select().from(dolActivity).all()).toMatchObject([
			{ state: 'logged', origin: 'interview', originId: null },
		]);
	});

	it('an interview without a usable time needs one', () => {
		const s = setup();
		const id = s.propose('interview').rows[0]?.id ?? 0;
		expect(confirmProposal(s.deps, id)).toEqual({ ok: false, error: 'needs_time' });
		expect(confirmProposal(s.deps, id, { startsAt: '2026-11-12T15:00:00Z' })).toMatchObject({
			ok: true,
		});
		expect(s.db.select().from(interview).all()).toHaveLength(1);
	});

	it('dismiss writes nothing but its state', () => {
		const s = setup();
		const { rows } = s.propose('offer');
		const before = s.statusOf();
		expect(dismissProposal(s.db, rows[0]?.id ?? 0, NOW)).toMatchObject({ state: 'dismissed' });
		expect(s.statusOf()).toBe(before);
		expect(s.db.select().from(interview).all()).toEqual([]);
		expect(dismissProposal(s.db, rows[0]?.id ?? 0, NOW)).toBe('conflict');
		expect(dismissProposal(s.db, 999, NOW)).toBe('not_found');
	});

	it('confirm status sets the role status; confirm task adds a task on the job', () => {
		const s = setup();
		s.propose('rejection');
		const { rows } = s.propose('request', { request: 'Send references' });
		const status = rows.find((r) => r.kind === 'status');
		const taskP = rows.find((r) => r.kind === 'task');
		confirmProposal(s.deps, taskP?.id ?? 0);
		expect(s.db.select().from(task).all()).toMatchObject([
			{ jobId: s.jobId, title: 'Send references' },
		]);
		confirmProposal(s.deps, status?.id ?? 0);
		expect(s.statusOf()).toBe(statusByRole(s.db, 'rejected').id);
	});

	it('confirming a status proposal after the job moved on since it was proposed is a conflict', () => {
		const s = setup();
		const { rows } = s.propose('offer');
		const status = rows.find((r) => r.kind === 'status');
		expect(status?.payload).toMatchObject({ statusRole: 'offer' });
		// They set the job to Rejected by hand meanwhile.
		const rejected = statusByRole(s.db, 'rejected').id;
		s.db.update(job).set({ statusId: rejected }).where(eq(job.id, s.jobId)).run();
		expect(confirmProposal(s.deps, status?.id ?? 0)).toEqual({ ok: false, error: 'conflict' });
		expect(s.statusOf()).toBe(rejected);
		expect(
			s.db
				.select()
				.from(proposal)
				.where(eq(proposal.id, status?.id ?? 0))
				.get()?.state,
		).toBe('open');
	});

	it('confirm contact: a new contact linked to the job, named on the reply and its interaction', () => {
		const s = setup();
		const { rows, msg } = s.propose('none');
		confirmProposal(s.deps, rows[0]?.id ?? 0);
		const made = s.db.select().from(contact).all();
		expect(made).toMatchObject([{ name: 'Pat Doe', email: 'pat@acme.com', company: 'Acme' }]);
		const id = made[0]?.id;
		expect(s.db.select().from(jobContact).all()).toEqual([
			{ jobId: s.jobId, contactId: id, role: null },
		]);
		expect(s.db.select().from(mailMessage).get()?.contactId).toBe(id);
		expect(
			s.db.select().from(interaction).where(eq(interaction.gmailMessageId, msg.gmailId)).get()
				?.contactId,
		).toBe(id);
	});

	it('confirm contact with an existing contact: adds the address when it has none, no new contact', () => {
		const s = setup();
		const pat = s.db
			.insert(contact)
			.values({ name: 'Pat Doe', company: 'Acme', createdAt: NOW })
			.returning()
			.get().id;
		const { rows } = s.propose('none');
		confirmProposal(s.deps, rows.find((r) => r.kind === 'contact')?.id ?? 0);
		expect(s.db.select().from(contact).all()).toMatchObject([{ id: pat, email: 'pat@acme.com' }]);
		expect(s.db.select().from(jobContact).all()).toMatchObject([{ contactId: pat }]);
	});

	it('two replies from one new sender: one proposal per job, and confirming across jobs makes one contact', () => {
		const s = setup();
		s.propose('none');
		expect(s.propose('none').rows).toHaveLength(1);
		const other = createJob(s.db, { company: 'Acme', title: 'Principal Engineer' }, NOW).id;
		const { rows } = s.propose('none', {}, s.reply({ jobId: other }));
		expect(rows).toHaveLength(2);
		for (const r of rows) expect(confirmProposal(s.deps, r.id)).toMatchObject({ ok: true });
		const people = s.db.select().from(contact).all();
		expect(people).toHaveLength(1);
		expect(
			s.db
				.select()
				.from(jobContact)
				.all()
				.map((l) => [l.jobId, l.contactId]),
		).toEqual([
			[s.jobId, people[0]?.id],
			[other, people[0]?.id],
		]);
	});

	it('an existing contact with another email keeps it and gains this one as another address', () => {
		const s = setup();
		const pat = s.db
			.insert(contact)
			.values({ name: 'Pat Doe', company: 'Acme', email: 'pat@gmail.com', createdAt: NOW })
			.returning()
			.get().id;
		const { rows } = s.propose('none');
		expect(rows[0]?.payload).toMatchObject({ existingContactId: pat });
		confirmProposal(s.deps, rows[0]?.id ?? 0);
		expect(s.db.select().from(contact).all()).toMatchObject([
			{ id: pat, email: 'pat@gmail.com', otherEmails: ['pat@acme.com'] },
		]);
		expect(s.db.select().from(jobContact).all()).toMatchObject([{ contactId: pat }]);
	});

	it('a decided proposal is not applied again (the state guard, not a prior read)', () => {
		const s = setup();
		const { rows } = s.propose('interview', { proposedTimes: ['2026-11-12T15:00:00-05:00'] });
		const id = rows[0]?.id ?? 0;
		s.db.update(proposal).set({ state: 'dismissed' }).where(eq(proposal.id, id)).run();
		expect(confirmProposal(s.deps, id)).toEqual({ ok: false, error: 'conflict' });
		expect(s.db.select().from(interview).all()).toEqual([]);
		expect(s.db.select().from(dolActivity).all()).toEqual([]);
	});

	it('listProposals filters by state and job, citing the email', () => {
		const s = setup();
		s.propose('offer');
		expect(listProposals(s.db, { state: 'open', jobId: s.jobId })).toMatchObject([
			{
				kind: 'status',
				job: { title: 'Staff Engineer', company: 'Acme' },
				mail: { fromName: 'Pat Doe', subject: 'Next steps' },
			},
			{ kind: 'contact' },
		]);
		expect(listProposals(s.db, { state: 'open', jobId: s.jobId + 1 })).toEqual([]);
	});
});
