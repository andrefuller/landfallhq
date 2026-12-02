import { and, eq, isNull, ne } from 'drizzle-orm';
import { dateIn } from '../../shared/dates.js';
import type {
	ContactPayload,
	FillContactPayload,
	InterviewPayload,
	PersonRoundPayload,
	StatusPayload,
	TaskPayload,
} from '../../shared/mail.js';
import {
	application,
	calendarRemoval,
	company,
	contact,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	status,
	task,
} from '../db/schema.js';
import { deleteLogged, deleteSuggested, unlinkLogged } from '../dol/record.js';
import { renumberRounds } from '../interviews/create.js';
import { setStatus, statusByRole } from '../jobs/repo.js';
import { editRound, type ProposalRow, type Tx, type Undo } from './apply.js';

/**
 * Reverses one applied or confirmed item from its undo record (spec §5). Only what the app did is
 * reversed, and only while it is still as the app left it: anything already gone or changed by
 * hand is skipped, never an error. The caller owns the transaction and the proposal's state.
 */
export function undoItem(tx: Tx, p: ProposalRow, u: Undo, at: number, tz: string): void {
	switch (u.kind) {
		case 'link_round':
			tx.update(mailMessage)
				.set({ interviewId: null })
				.where(and(eq(mailMessage.id, p.mailMessageId), eq(mailMessage.interviewId, u.interviewId)))
				.run();
			return;
		case 'fill_contact': {
			const { fields } = p.payload as FillContactPayload;
			const c = tx.select().from(contact).where(eq(contact.id, u.contactId)).get();
			if (!c) return;
			const clear: { email?: null; phone?: null; title?: null } = {};
			for (const f of u.filled as (keyof typeof fields)[])
				if (c[f] !== null && c[f] === fields[f]?.trim()) clear[f] = null;
			if (Object.keys(clear).length > 0)
				tx.update(contact).set(clear).where(eq(contact.id, u.contactId)).run();
			return;
		}
		case 'person_round': {
			const { contactId } = p.payload as PersonRoundPayload;
			const round = tx.select().from(interview).where(eq(interview.id, u.interviewId)).get();
			const people =
				round && u.addedName !== null ? withoutName(round.people, u.addedName) : undefined;
			if (round && people !== undefined) editRound(tx, round.id, { people }, at, tz);
			if (u.jobContactAdded) removeJobContact(tx, p.jobId, contactId, 'interviewer');
			return;
		}
		case 'interview': {
			const { startsAt, kind } = p.payload as InterviewPayload;
			const round = tx.select().from(interview).where(eq(interview.id, u.interviewId)).get();
			// Kept once they have changed it: its time, kind or outcome, or anything they wrote on it.
			const asMade =
				round !== undefined &&
				round.outcome === 'pending' &&
				round.kind === kind &&
				Date.parse(round.startsAt ?? '') === Date.parse(startsAt ?? '') &&
				!round.location?.trim() &&
				!round.people?.trim() &&
				!round.prepNotes?.trim();
			if (!round || !asMade) return;
			// The status the new round moved the job to, only while the job still has it.
			// Records from before this was kept have no status.
			const st = u.status ?? null;
			const now = tx.select({ statusId: job.statusId }).from(job).where(eq(job.id, p.jobId)).get();
			if (st && now?.statusId === st.to) setStatus(tx, p.jobId, st.from, 'undo', at);
			// As deleting it by hand: the suggested DOL row goes (a logged one stays, unlinked, so a
			// round that reuses this id isn't taken as already logged), and the app's event.
			deleteSuggested(tx, 'interview', round.id);
			unlinkLogged(tx, 'interview', round.id);
			tx.delete(interview).where(eq(interview.id, round.id)).run();
			renumberRounds(tx, round.jobId);
			if (round.calendarOwned && round.calendarEventId)
				tx.insert(calendarRemoval)
					.values({ eventId: round.calendarEventId, createdAt: at })
					.onConflictDoNothing()
					.run();
			return;
		}
		case 'task': {
			const { title, dueDate } = p.payload as TaskPayload;
			const t = tx.select().from(task).where(eq(task.id, u.taskId)).get();
			const due = dueDate ? (dueDate.includes('T') ? dateIn(dueDate, tz) : dueDate) : null;
			if (t && t.doneAt === null && t.title === title && t.dueDate === due)
				tx.delete(task).where(eq(task.id, u.taskId)).run();
			return;
		}
		case 'prep': {
			if (u.interviewId !== null) {
				const round = tx.select().from(interview).where(eq(interview.id, u.interviewId)).get();
				const prepNotes = round ? cut(round.prepNotes, u.appended) : undefined;
				if (round && prepNotes !== undefined) editRound(tx, round.id, { prepNotes }, at, tz);
				return;
			}
			const j = tx.select({ notes: job.notes }).from(job).where(eq(job.id, p.jobId)).get();
			const notes = j ? cut(j.notes, u.appended) : undefined;
			if (notes !== undefined)
				tx.update(job).set({ notes, updatedAt: at }).where(eq(job.id, p.jobId)).run();
			return;
		}
		case 'contact':
			undoContact(tx, p, u);
			return;
		case 'status': {
			const { statusRole } = p.payload as StatusPayload;
			const now = tx.select({ statusId: job.statusId }).from(job).where(eq(job.id, p.jobId)).get();
			// Only while the job still has the status the app set; never over one chosen since, and
			// never back to a status deleted since (skipped, like anything else already gone).
			const from = tx
				.select({ id: status.id })
				.from(status)
				.where(eq(status.id, u.fromStatusId))
				.get();
			if (!from || now?.statusId !== statusByRole(tx, statusRole).id) return;
			setStatus(tx, p.jobId, u.fromStatusId, 'undo', at);
			// Marked Applied from an email: the application and its DOL row go too.
			if (u.application) {
				if (u.application.dolId !== null) deleteLogged(tx, u.application.dolId, at);
				if (u.application.created)
					tx.delete(application).where(eq(application.id, u.application.id)).run();
			}
			return;
		}
	}
}

/**
 * `text` without the block apply appended (and the blank line it added before it), the rest
 * byte for byte; undefined when that exact block isn't there.
 */
function cut(text: string | null, part: string): string | null | undefined {
	if (!text) return undefined;
	const ends = (at: number) => at === text.length || text[at] === '\n';
	const i = text.lastIndexOf(`\n\n${part}`);
	let out: string;
	if (i >= 0 && ends(i + 2 + part.length)) out = text.slice(0, i) + text.slice(i + 2 + part.length);
	else if (text.startsWith(part) && ends(part.length)) {
		const rest = text.slice(part.length);
		out = rest.startsWith('\n\n') ? rest.slice(2) : rest;
	} else return undefined;
	return out === '' ? null : out;
}

/**
 * `people` without the name apply added, as it wrote it, and the one ", " beside it; the rest
 * byte for byte. Undefined when that exact name is no longer one of the entries.
 */
function withoutName(people: string | null, name: string): string | null | undefined {
	if (!people) return undefined;
	for (let i = people.lastIndexOf(name); i >= 0; i = people.lastIndexOf(name, i - 1)) {
		const before = people.slice(0, i);
		const after = people.slice(i + name.length);
		const sepBefore = /,\s*$/.exec(before);
		const sepAfter = /^\s*,\s*/.exec(after);
		if (!(before.trim() === '' || sepBefore) || !(after.trim() === '' || sepAfter)) {
			if (i === 0) break;
			continue;
		}
		const out = sepBefore
			? before.slice(0, sepBefore.index) + after
			: before + after.slice(sepAfter?.[0].length ?? 0);
		return out.trim() === '' ? null : out;
	}
	return undefined;
}

/** The job link the app added, while it still has the role the app gave it. */
function removeJobContact(
	tx: Tx,
	jobId: number,
	contactId: number,
	role: (typeof jobContact.$inferSelect)['role'],
) {
	tx.delete(jobContact)
		.where(
			and(
				eq(jobContact.jobId, jobId),
				eq(jobContact.contactId, contactId),
				role === null ? isNull(jobContact.role) : eq(jobContact.role, role),
			),
		)
		.run();
}

function undoContact(tx: Tx, p: ProposalRow, u: Extract<Undo, { kind: 'contact' }>) {
	const pl = p.payload as ContactPayload;
	const id = u.contactId;
	if (u.mailContact)
		tx.update(mailMessage)
			.set({ contactId: null })
			.where(and(eq(mailMessage.id, p.mailMessageId), eq(mailMessage.contactId, id)))
			.run();
	if (u.interactionContact) {
		const msg = tx
			.select({ gmailId: mailMessage.gmailId })
			.from(mailMessage)
			.where(eq(mailMessage.id, p.mailMessageId))
			.get();
		if (msg)
			tx.update(interaction)
				.set({ contactId: null })
				.where(and(eq(interaction.gmailMessageId, msg.gmailId), eq(interaction.contactId, id)))
				.run();
	}
	if (u.jobContactAdded) removeJobContact(tx, p.jobId, id, pl.role ?? null);
	const c = tx.select().from(contact).where(eq(contact.id, id)).get();
	if (!c) return;
	if (u.addedEmail?.field === 'email' && c.email === u.addedEmail.value)
		tx.update(contact).set({ email: null }).where(eq(contact.id, id)).run();
	if (u.addedEmail?.field === 'otherEmails' && c.otherEmails.includes(u.addedEmail.value))
		tx.update(contact)
			.set({ otherEmails: c.otherEmails.filter((e) => e !== u.addedEmail?.value) })
			.where(eq(contact.id, id))
			.run();
	// A person the app made goes only while every field is still as the app set it (final review
	// M1: no phone, notes or link they added, no rename) and nothing else of theirs names them.
	if (!u.created || !asMade(tx, c, pl, p.jobId)) return;
	const used =
		tx
			.select({ id: jobContact.jobId })
			.from(jobContact)
			.where(eq(jobContact.contactId, id))
			.get() ??
		tx.select({ id: task.id }).from(task).where(eq(task.contactId, id)).get() ??
		tx
			.select({ id: interaction.id })
			.from(interaction)
			.where(eq(interaction.contactId, id))
			.get() ??
		tx
			.select({ id: mailMessage.id })
			.from(mailMessage)
			.where(and(eq(mailMessage.contactId, id), ne(mailMessage.id, p.mailMessageId)))
			.get();
	if (!used) tx.delete(contact).where(eq(contact.id, id)).run();
}

/** The contact still exactly as applyContact made it from this payload, on this job's company. */
function asMade(
	tx: Tx,
	c: typeof contact.$inferSelect,
	pl: ContactPayload,
	jobId: number,
): boolean {
	const co = tx
		.select({ id: company.id, name: company.name })
		.from(job)
		.innerJoin(company, eq(job.companyId, company.id))
		.where(eq(job.id, jobId))
		.get();
	const blank = (v: string | null) => !v?.trim();
	return (
		c.name === pl.name &&
		c.email === (pl.email?.trim() || null) &&
		c.title === (pl.title?.trim() || null) &&
		c.company === (co?.name ?? null) &&
		c.companyId === (co?.id ?? null) &&
		c.otherEmails.length === 0 &&
		blank(c.phone) &&
		blank(c.linkedinUrl) &&
		blank(c.bookingUrl) &&
		blank(c.notes)
	);
}
