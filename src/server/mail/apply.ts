import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { dateIn } from '../../shared/dates.js';
import type {
	ContactPayload,
	FillContactPayload,
	InterviewPayload,
	LinkRoundPayload,
	PersonRoundPayload,
	PrepPayload,
	StatusPayload,
	TaskPayload,
} from '../../shared/mail.js';
import { contactByEmail, hasEmail } from '../contacts/match.js';
import type { Db } from '../db/client.js';
import {
	company,
	contact,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	type proposal,
	task,
} from '../db/schema.js';
import { createInterview, patchInterview } from '../interviews/create.js';
import { recordApplication } from '../jobs/applied.js';
import { appendJobNote, setStatus, statusByRole } from '../jobs/repo.js';
import { squash } from './quote.js';
import type { MailRow } from './read.js';

/** Doing one proposal: shared by the automatic path (planReply) and their confirm. */

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type ProposalRow = typeof proposal.$inferSelect;

/** Exactly what applying an item changed, so undo removes only that. */
export type Undo =
	| { kind: 'link_round'; interviewId: number }
	| { kind: 'fill_contact'; contactId: number; filled: string[] }
	| {
			kind: 'person_round';
			interviewId: number;
			addedName: string | null;
			jobContactAdded: boolean;
	  }
	| {
			kind: 'interview';
			interviewId: number;
			/** The status a new round moved the job from and to; null when it didn't move it. */
			status: { from: number; to: number } | null;
	  }
	| { kind: 'task'; taskId: number }
	| { kind: 'prep'; interviewId: number | null; appended: string }
	| {
			kind: 'contact';
			contactId: number;
			created: boolean;
			jobContactAdded: boolean;
			/** The address it gave an existing contact, and where it put it. */
			addedEmail: { field: 'email' | 'otherEmails'; value: string } | null;
			/** The contact_id the reply and its interaction had before (null), when it named them. */
			mailContact: { previous: null } | null;
			interactionContact: { previous: null } | null;
	  }
	| {
			kind: 'status';
			fromStatusId: number;
			/** Applied only: the application it wrote (`created`, else reused) and its DOL row. */
			application?: { id: number; created: boolean; dolId: number | null };
	  };

/** A round within this of a time the email gives is the round it means. */
export const ROUND_WINDOW = 2 * 60 * 60 * 1000;

/** Prep tips as applying them appends them. */
const tipList = (tips: string[]) => tips.map((t) => `- ${t.trim()}`).join('\n');

/**
 * The job already has what this item would add: an open task with the same title, a round at
 * the new round's exact time (say, one an earlier email's copy of it added), or the same prep tips
 * in the round's prep notes or the job's notes (spacing and case aside). Not a round merely near
 * it: they may be adding the next session of a loop.
 */
export function alreadyOnJob(
	tx: Pick<Db, 'select'>,
	jobId: number,
	kind: ProposalRow['kind'],
	payload: Record<string, unknown>,
): boolean {
	if (kind === 'task') {
		const { title } = payload as TaskPayload;
		return tx
			.select({ title: task.title })
			.from(task)
			.where(and(eq(task.jobId, jobId), isNull(task.doneAt)))
			.all()
			.some((t) => squash(t.title) === squash(title ?? ''));
	}
	if (kind === 'interview') {
		const at = Date.parse((payload as InterviewPayload).startsAt ?? '');
		if (Number.isNaN(at)) return false;
		return tx
			.select({ startsAt: interview.startsAt })
			.from(interview)
			.where(and(eq(interview.jobId, jobId), ne(interview.outcome, 'cancelled')))
			.all()
			.some((r) => Date.parse(r.startsAt ?? '') === at);
	}
	if (kind === 'prep') {
		const { interviewId, tips } = payload as PrepPayload;
		const round =
			interviewId === null
				? undefined
				: tx
						.select({ prepNotes: interview.prepNotes })
						.from(interview)
						.where(eq(interview.id, interviewId))
						.get();
		// Where applyItem would put them: the round, else (none, or deleted) the job's notes.
		const notes = round
			? round.prepNotes
			: tx.select({ notes: job.notes }).from(job).where(eq(job.id, jobId)).get()?.notes;
		return squash(notes ?? '').includes(squash(tipList(tips)));
	}
	return false;
}

/** An interview proposal with no time can't be applied until they give one. */
export class NeedsTime extends Error {}

const blank = (s: string | null | undefined) => !s?.trim();
const lower = (s: string) => s.trim().toLowerCase();

/** True when `name` already appears in a round's free-text people (case and spacing aside). */
export const namedIn = (people: string | null, name: string): boolean =>
	squash(people ?? '').includes(squash(name));

/**
 * A people or prep change on a round, kept in step with its DOL row as an edit would be. People
 * are in the Calendar event, so they mark it for a push; prep notes aren't, so they don't.
 */
export function editRound(
	tx: Tx,
	id: number,
	patch: { people?: string | null; prepNotes?: string | null },
	at: number,
	tz: string,
) {
	const push = patch.people !== undefined ? { calendarDirty: true, calendarFailCount: 0 } : {};
	patchInterview(tx, id, patch, { ...push, updatedAt: at }, tz, at);
}

/** Does the item and returns exactly what it changed. The caller owns the transaction and the proposal's state. */
export function applyItem(tx: Tx, p: ProposalRow, msg: MailRow, at: number, tz: string): Undo {
	const jobId = p.jobId;
	switch (p.kind) {
		case 'link_round': {
			const { interviewId } = p.payload as LinkRoundPayload;
			tx.update(mailMessage).set({ interviewId }).where(eq(mailMessage.id, msg.id)).run();
			return { kind: 'link_round', interviewId };
		}
		case 'fill_contact': {
			const { contactId, fields } = p.payload as FillContactPayload;
			const c = tx.select().from(contact).where(eq(contact.id, contactId)).get();
			const set: { email?: string; phone?: string; title?: string } = {};
			if (c) {
				// Read again now: only a field still empty is filled, never one they have set since.
				const email = fields.email?.trim();
				const taken = email ? contactByEmail(tx, email) : null;
				if (email && blank(c.email) && (taken === null || taken === contactId)) set.email = email;
				if (fields.phone?.trim() && blank(c.phone)) set.phone = fields.phone.trim();
				if (fields.title?.trim() && blank(c.title)) set.title = fields.title.trim();
				if (Object.keys(set).length > 0)
					tx.update(contact).set(set).where(eq(contact.id, contactId)).run();
			}
			return { kind: 'fill_contact', contactId, filled: Object.keys(set) };
		}
		case 'person_round': {
			const { interviewId, contactId, name, addToJob } = p.payload as PersonRoundPayload;
			const round = tx.select().from(interview).where(eq(interview.id, interviewId)).get();
			let addedName: string | null = null;
			if (round && !namedIn(round.people, name)) {
				addedName = name;
				const people = blank(round.people) ? name : `${round.people?.trim()}, ${name}`;
				editRound(tx, interviewId, { people }, at, tz);
			}
			const jobContactAdded =
				addToJob &&
				tx
					.insert(jobContact)
					.values({ jobId, contactId, role: 'interviewer' })
					.onConflictDoNothing()
					.run().changes > 0;
			return { kind: 'person_round', interviewId, addedName, jobContactAdded };
		}
		case 'interview': {
			const pl = p.payload as InterviewPayload;
			if (!pl.startsAt) throw new NeedsTime();
			const statusOf = () =>
				tx.select({ id: job.statusId }).from(job).where(eq(job.id, jobId)).get()?.id;
			const from = statusOf();
			const row = createInterview(
				tx,
				jobId,
				{ kind: pl.kind, startsAt: pl.startsAt, durationMin: 60 },
				at,
				tz,
			);
			const to = statusOf();
			const status = from !== undefined && to !== undefined && from !== to ? { from, to } : null;
			return { kind: 'interview', interviewId: row.id, status };
		}
		case 'task': {
			const { title, dueDate } = p.payload as TaskPayload;
			const due = dueDate ? (dueDate.includes('T') ? dateIn(dueDate, tz) : dueDate) : null;
			const taskId = tx
				.insert(task)
				.values({ title, jobId, contactId: msg.contactId, dueDate: due, createdAt: at })
				.returning({ id: task.id })
				.get().id;
			return { kind: 'task', taskId };
		}
		case 'prep': {
			const { interviewId, tips } = p.payload as PrepPayload;
			const list = tipList(tips);
			const round =
				interviewId === null
					? undefined
					: tx.select().from(interview).where(eq(interview.id, interviewId)).get();
			if (round) {
				const prepNotes = blank(round.prepNotes)
					? list
					: `${round.prepNotes?.trimEnd()}\n\n${list}`;
				editRound(tx, round.id, { prepNotes }, at, tz);
				return { kind: 'prep', interviewId: round.id, appended: list };
			}
			// No round (an assessment, say), or it was deleted: the job's notes.
			const note = `Prep tips from “${msg.subject.trim() || '(no subject)'}”:\n${list}`;
			appendJobNote(tx, jobId, note, at);
			return { kind: 'prep', interviewId: null, appended: note };
		}
		case 'contact': {
			const r = applyContact(tx, jobId, p.payload as ContactPayload, msg, at);
			return { kind: 'contact', ...r };
		}
		case 'status': {
			const { statusRole, date } = p.payload as StatusPayload;
			const from = tx.select({ statusId: job.statusId }).from(job).where(eq(job.id, jobId)).get();
			const fromStatusId = from?.statusId ?? 0;
			if (statusRole === 'applied') {
				// The Applied flow, as Mark as Applied runs it: the application and its DOL row.
				const r = recordApplication(
					tx,
					jobId,
					{
						date: date ?? dateIn(new Date(msg.date).toISOString(), tz),
						method: 'Web site',
						contactInfo: null,
					},
					at,
				);
				const application = { id: r.created.id, created: !r.replaced, dolId: r.dol?.id ?? null };
				return { kind: 'status', fromStatusId, application };
			}
			setStatus(tx, jobId, statusByRole(tx, statusRole).id, 'manual', at);
			return { kind: 'status', fromStatusId };
		}
	}
}

/**
 * The person, never twice: whoever already has this address (as email or another address), else
 * the proposal's existing contact (given the address as email, or as another address when it has
 * one), else a new contact. Linked to the job with its role. When the person is the sender, the
 * reply and its interaction then name them.
 */
function applyContact(
	tx: Tx,
	jobId: number,
	p: ContactPayload,
	msg: MailRow,
	at: number,
): Omit<Extract<Undo, { kind: 'contact' }>, 'kind'> {
	const email = lower(p.email ?? '');
	const byEmail = email ? contactByEmail(tx, email) : null;
	const existing =
		byEmail ??
		(p.existingContactId === undefined
			? null
			: (tx
					.select({ id: contact.id })
					.from(contact)
					.where(eq(contact.id, p.existingContactId))
					.get()?.id ?? null));
	let contactId: number;
	let created = false;
	let addedEmail: { field: 'email' | 'otherEmails'; value: string } | null = null;
	if (existing !== null) {
		contactId = existing;
		const c = tx.select().from(contact).where(eq(contact.id, existing)).get();
		if (c && email && !hasEmail(c, email)) {
			const value = p.email.trim();
			if (blank(c.email)) {
				tx.update(contact).set({ email: value }).where(eq(contact.id, existing)).run();
				addedEmail = { field: 'email', value };
			} else {
				tx.update(contact)
					.set({ otherEmails: [...c.otherEmails, value] })
					.where(eq(contact.id, existing))
					.run();
				addedEmail = { field: 'otherEmails', value };
			}
		}
	} else {
		const co = tx
			.select({ id: company.id, name: company.name })
			.from(job)
			.innerJoin(company, eq(job.companyId, company.id))
			.where(eq(job.id, jobId))
			.get();
		contactId = tx
			.insert(contact)
			.values({
				name: p.name,
				email: email ? p.email.trim() : null,
				title: p.title?.trim() || null,
				company: co?.name ?? null,
				companyId: co?.id ?? null,
				createdAt: at,
			})
			.returning({ id: contact.id })
			.get().id;
		created = true;
	}
	const jobContactAdded =
		tx
			.insert(jobContact)
			.values({ jobId, contactId, role: p.role ?? null })
			.onConflictDoNothing()
			.run().changes > 0;
	let mailContact: { previous: null } | null = null;
	let interactionContact: { previous: null } | null = null;
	if (email && email === lower(msg.fromEmail)) {
		// Only one that names nobody yet is set, so what it had before is always null.
		if (
			tx
				.update(mailMessage)
				.set({ contactId })
				.where(and(eq(mailMessage.id, msg.id), sql`${mailMessage.contactId} is null`))
				.run().changes > 0
		)
			mailContact = { previous: null };
		if (
			tx
				.update(interaction)
				.set({ contactId })
				.where(
					and(eq(interaction.gmailMessageId, msg.gmailId), sql`${interaction.contactId} is null`),
				)
				.run().changes > 0
		)
			interactionContact = { previous: null };
	}
	return { contactId, created, jobContactAdded, addedEmail, mailContact, interactionContact };
}
