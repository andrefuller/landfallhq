import { and, desc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import type { EmailCard } from '../../shared/mail.js';
import { logoUrl } from '../companies/logo.js';
import type { Db } from '../db/client.js';
import { company, interaction, interview, job, mailMessage, proposal } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { recomputeLastActivity } from '../jobs/repo.js';
import { JOB } from '../schedule/names.js';
import { readSettings } from '../settings.js';
import {
	applyOpen,
	CONFLICT,
	editedPayload,
	listProposals,
	needsTime,
	touchesCalendar,
	undoApplied,
} from './proposals.js';

/** One card per email (spec §5): what the app did for it, and what waits for their OK. */

/**
 * Every email on a job not yet handled that the app planned (even if it only logged it) or that has
 * something done or waiting, newest first; or the one card `mailId` names, handled or not. A
 * message with no job has no card.
 */
export function listCards(db: Pick<Db, 'select'>, mailId?: number): EmailCard[] {
	const live = db
		.select({ id: proposal.mailMessageId })
		.from(proposal)
		.where(inArray(proposal.state, ['open', 'applied']));
	const rows = db
		.select({
			mail: {
				id: mailMessage.id,
				gmailId: mailMessage.gmailId,
				threadId: mailMessage.threadId,
				fromName: mailMessage.fromName,
				fromEmail: mailMessage.fromEmail,
				subject: mailMessage.subject,
				date: mailMessage.date,
				summary: mailMessage.summary,
				interviewId: mailMessage.interviewId,
			},
			job: { id: job.id, title: job.title, company: company.name },
			logo: {
				companyId: company.id,
				storedName: company.logoStoredName,
				at: company.logoUpdatedAt,
			},
			round: {
				id: interview.id,
				round: interview.round,
				kind: interview.kind,
				startsAt: interview.startsAt,
			},
		})
		.from(mailMessage)
		.innerJoin(job, eq(mailMessage.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.leftJoin(interview, eq(mailMessage.interviewId, interview.id))
		.where(
			mailId === undefined
				? and(
						isNull(mailMessage.handledAt),
						// A planned reply has a card even when the app only logged it, so a misfiled
						// one still has Not this job. Old mail, never planned, stays off Today.
						or(inArray(mailMessage.id, live), isNotNull(mailMessage.plannedAt)),
					)
				: eq(mailMessage.id, mailId),
		)
		.orderBy(desc(mailMessage.date), desc(mailMessage.id))
		.all();
	if (rows.length === 0) return [];
	const items = listProposals(db, {
		state: ['open', 'applied'],
		mailIds: rows.map((r) => r.mail.id),
	});
	return rows.map(({ mail, job: j, logo, round }) => {
		const mine = items.filter((p) => p.mail.id === mail.id);
		return {
			mail,
			job: { ...j, logoUrl: logoUrl(logo.companyId, logo.storedName, logo.at) },
			round: round ?? null,
			done: mine.filter((p) => p.state === 'applied'),
			ask: mine.filter((p) => p.state === 'open'),
		};
	});
}

/** Every open item on the message is dismissed. */
function dismissOpen(tx: Pick<Db, 'update'>, mailId: number, at: number) {
	tx.update(proposal)
		.set({ state: 'dismissed', decidedAt: at })
		.where(and(eq(proposal.mailMessageId, mailId), eq(proposal.state, 'open')))
		.run();
}

export type CardError = 'not_found' | 'bad_request' | 'conflict' | 'needs_time';

/**
 * Confirm N: the ticked items, each with their edits checked against its kind, are done; every other
 * open item on the email is dismissed and the card is handled. All or nothing.
 */
export function confirmCard(
	deps: Deps,
	mailId: number,
	ticked: { id: number; payload?: Record<string, unknown> }[],
): { ok: true; card: EmailCard } | { ok: false; error: CardError } {
	const { db } = deps;
	const at = (deps.now ?? Date.now)();
	const msg = db.select().from(mailMessage).where(eq(mailMessage.id, mailId)).get();
	if (!msg) return { ok: false, error: 'not_found' };
	if (msg.jobId === null) return { ok: false, error: 'conflict' };
	const rows = db.select().from(proposal).where(eq(proposal.mailMessageId, mailId)).all();
	const todo: { row: typeof proposal.$inferSelect; payload: Record<string, unknown> }[] = [];
	for (const t of ticked) {
		const row = rows.find((r) => r.id === t.id);
		const payload = row ? editedPayload(row, t.payload) : null;
		if (!row || !payload) return { ok: false, error: 'bad_request' };
		if (row.state !== 'open') return { ok: false, error: 'conflict' };
		if (needsTime(row.kind, payload)) return { ok: false, error: 'needs_time' };
		todo.push({ row, payload });
	}
	const tz = readSettings(db).dol.timeZone;
	try {
		db.transaction((tx) => {
			for (const { row, payload } of todo)
				if (!applyOpen(tx, row, msg, payload, 'confirmed', at, tz)) throw CONFLICT;
			dismissOpen(tx, mailId, at);
			tx.update(mailMessage).set({ handledAt: at }).where(eq(mailMessage.id, mailId)).run();
		});
	} catch (e) {
		if (e === CONFLICT) return { ok: false, error: 'conflict' };
		throw e;
	}
	if (todo.some((t) => touchesCalendar(t.row.kind))) deps.scheduler?.kick(JOB.calendar);
	const [card] = listCards(db, mailId);
	return card ? { ok: true, card } : { ok: false, error: 'not_found' };
}

/**
 * Not this job (spec §5): everything the email did is undone, its logged interaction removed and
 * what waits dismissed; it goes to Unmatched for them to attach to the right job. The job's last
 * activity goes back to what is left on it.
 */
export function notThisJob(
	deps: Deps,
	mailId: number,
): { ok: true; notUndone: number[] } | { ok: false; error: 'not_found' | 'conflict' } {
	const { db } = deps;
	const at = (deps.now ?? Date.now)();
	const msg = db.select().from(mailMessage).where(eq(mailMessage.id, mailId)).get();
	if (!msg) return { ok: false, error: 'not_found' };
	if (msg.kind !== 'reply' || msg.jobId === null) return { ok: false, error: 'conflict' };
	const jobId = msg.jobId;
	const tz = readSettings(db).dol.timeZone;
	const rows = db
		.select()
		.from(proposal)
		.where(
			and(eq(proposal.mailMessageId, mailId), inArray(proposal.state, ['applied', 'confirmed'])),
		)
		.orderBy(desc(proposal.id))
		.all();
	// Confirmed before undo records were kept: left as they are, and named for them.
	const notUndone: number[] = [];
	db.transaction((tx) => {
		// Newest first, so a later item's change comes off before the one it built on.
		for (const row of rows) if (!undoApplied(tx, row, at, tz)) notUndone.push(row.id);
		dismissOpen(tx, mailId, at);
		tx.delete(interaction).where(eq(interaction.gmailMessageId, msg.gmailId)).run();
		// The email no longer counts as the job's latest activity.
		recomputeLastActivity(tx, jobId);
		tx.update(mailMessage)
			.set({
				jobId: null,
				contactId: null,
				interviewId: null,
				state: 'unmatched',
				handledAt: null,
			})
			.where(eq(mailMessage.id, mailId))
			.run();
	});
	if (rows.some((r) => touchesCalendar(r.kind))) deps.scheduler?.kick(JOB.calendar);
	return { ok: true, notUndone };
}

/** Got it, or Nothing else to do (`dismiss`): the card leaves Today. False when there's no such email. */
export function markHandled(db: Db, mailId: number, at: number, dismiss: boolean): boolean {
	return db.transaction((tx) => {
		const changed = tx
			.update(mailMessage)
			.set({ handledAt: at })
			.where(eq(mailMessage.id, mailId))
			.run().changes;
		if (changed > 0 && dismiss) dismissOpen(tx, mailId, at);
		return changed > 0;
	});
}
