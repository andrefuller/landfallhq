import { and, desc, eq, inArray } from 'drizzle-orm';
import {
	AUTO_KINDS,
	editablePayload,
	type InterviewPayload,
	type ProposalItem,
	type ProposalKind,
	type ProposalState,
	type StatusPayload,
	timeOf,
} from '../../shared/mail.js';
import type { Db } from '../db/client.js';
import { company, job, mailMessage, proposal } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { applicationOf } from '../jobs/applied.js';
import { JOB } from '../schedule/names.js';
import { readSettings, writeSettingKey } from '../settings.js';
import { alreadyOnJob, applyItem, type ProposalRow, type Tx, type Undo } from './apply.js';
import type { MailRow } from './read.js';
import { undoItem } from './undo.js';

/** Proposals from company replies (spec §4): listed, confirmed or dismissed by them. */

const mailRef = {
	id: mailMessage.id,
	gmailId: mailMessage.gmailId,
	threadId: mailMessage.threadId,
	fromName: mailMessage.fromName,
	fromEmail: mailMessage.fromEmail,
	subject: mailMessage.subject,
	date: mailMessage.date,
	summary: mailMessage.summary,
};

export function listProposals(
	db: Pick<Db, 'select'>,
	q: { state: ProposalState | ProposalState[]; jobId?: number; id?: number; mailIds?: number[] },
): ProposalItem[] {
	const states = Array.isArray(q.state) ? q.state : [q.state];
	return db
		.select({
			id: proposal.id,
			kind: proposal.kind,
			payload: proposal.payload,
			state: proposal.state,
			jobId: proposal.jobId,
			createdAt: proposal.createdAt,
			decidedAt: proposal.decidedAt,
			title: job.title,
			company: company.name,
			mail: mailRef,
		})
		.from(proposal)
		.innerJoin(job, eq(proposal.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.innerJoin(mailMessage, eq(proposal.mailMessageId, mailMessage.id))
		.where(
			and(
				q.id === undefined ? inArray(proposal.state, states) : eq(proposal.id, q.id),
				q.jobId === undefined ? undefined : eq(proposal.jobId, q.jobId),
				q.mailIds === undefined ? undefined : inArray(proposal.mailMessageId, q.mailIds),
			),
		)
		.orderBy(desc(mailMessage.date), proposal.id)
		.all()
		.map(({ title, company: co, ...p }) => ({ ...p, job: { title, company: co } }) as ProposalItem);
}

export type ConfirmError = 'not_found' | 'conflict' | 'needs_time' | 'bad_payload';

/**
 * The payload with the fields they edited, checked against the kind's editable fields (never an id
 * it points at); null when an edit doesn't fit. A null edit clears that field.
 */
export function editedPayload(
	row: Pick<ProposalRow, 'kind' | 'payload'>,
	edits: Record<string, unknown> | undefined,
): Record<string, unknown> | null {
	if (!edits) return row.payload;
	const r = editablePayload[row.kind].safeParse(edits);
	if (!r.success) return null;
	const out: Record<string, unknown> = { ...row.payload, ...r.data };
	for (const [k, v] of Object.entries(r.data)) if (v === null) delete out[k];
	return out;
}

/** An interview needs a usable time before it can be applied (free text is none). */
export const needsTime = (kind: ProposalKind, payload: Record<string, unknown>) =>
	kind === 'interview' && !timeOf((payload as InterviewPayload).startsAt);

/** An interview whose time is set, but not to a usable one: a bad request, as the card checks it. */
const badTime = (kind: ProposalKind, payload: Record<string, unknown>) =>
	kind === 'interview' &&
	(payload as InterviewPayload).startsAt !== undefined &&
	!timeOf((payload as InterviewPayload).startsAt);

/** Rounds it changed go into Google Calendar now, not at the next sync. */
export const touchesCalendar = (kind: ProposalKind) =>
	// A status change may close the job, which cancels its upcoming rounds (or reopen it).
	kind === 'interview' || kind === 'person_round' || kind === 'status';

/** A status proposal whose job is no longer at the status it was proposed from. */
function statusMovedOn(tx: Tx, row: ProposalRow): boolean {
	const from = (row.payload as Partial<StatusPayload>).fromStatusId;
	if (from === undefined) return false;
	const now = tx.select({ id: job.statusId }).from(job).where(eq(job.id, row.jobId)).get();
	return now?.id !== from;
}

/**
 * Claims an open item as `state` and does it with `payload`, keeping the payload and its undo
 * record; false when it was no longer open (or, for a status, the job's status has moved on). A task or round the job already has (a copy from
 * another email, confirmed first) is dismissed instead, adding nothing. The caller owns the
 * transaction.
 */
export function applyOpen(
	tx: Tx,
	row: ProposalRow,
	msg: MailRow,
	payload: Record<string, unknown>,
	state: 'confirmed' | 'applied',
	at: number,
	tz: string,
): boolean {
	// They changed the status themselves since it was proposed: their change stands. Applied is never
	// logged twice.
	if (row.kind === 'status' && statusMovedOn(tx, row)) return false;
	if (
		row.kind === 'status' &&
		(payload as StatusPayload).statusRole === 'applied' &&
		applicationOf(tx, row.jobId)?.logged
	)
		return false;
	if (alreadyOnJob(tx, row.jobId, row.kind, payload)) return decide(tx, row.id, 'dismissed', at);
	if (!decide(tx, row.id, state, at)) return false;
	const undo = applyItem(tx, { ...row, payload }, msg, at, tz);
	tx.update(proposal).set({ payload, undo }).where(eq(proposal.id, row.id)).run();
	return true;
}

/**
 * Does what the proposal says (through applyItem, with any edited payload fields), then marks it
 * confirmed with its undo record, in one transaction. An interview without a usable time needs
 * `startsAt`.
 */
export function confirmProposal(
	deps: Deps,
	id: number,
	opts: { startsAt?: string; payload?: Record<string, unknown> } = {},
): { ok: true; proposal: ProposalItem } | { ok: false; error: ConfirmError } {
	const { db } = deps;
	const at = (deps.now ?? Date.now)();
	const row = db.select().from(proposal).where(eq(proposal.id, id)).get();
	if (!row) return { ok: false, error: 'not_found' };
	const msg = db.select().from(mailMessage).where(eq(mailMessage.id, row.mailMessageId)).get();
	if (!msg) return { ok: false, error: 'not_found' };
	const edited = editedPayload(row, opts.payload);
	if (!edited) return { ok: false, error: 'bad_payload' };
	const payload = { ...edited, ...(opts.startsAt ? { startsAt: opts.startsAt } : {}) };
	if (needsTime(row.kind, payload))
		return { ok: false, error: row.state === 'open' ? 'needs_time' : 'conflict' };
	const tz = readSettings(db).dol.timeZone;
	try {
		db.transaction((tx) => {
			// Claimed first: a proposal already decided changes nothing and rolls back.
			if (!applyOpen(tx, row, msg, payload, 'confirmed', at, tz)) throw CONFLICT;
		});
	} catch (e) {
		if (e === CONFLICT) return { ok: false, error: 'conflict' };
		throw e;
	}
	if (touchesCalendar(row.kind)) deps.scheduler?.kick(JOB.calendar);
	const [item] = listProposals(db, { state: 'confirmed', id });
	if (!item) return { ok: false, error: 'not_found' };
	return { ok: true, proposal: item };
}

/**
 * Reverses an applied or confirmed item from its undo record and marks it undone; false when it
 * was not applied or confirmed (or has no record). The caller owns the transaction.
 */
export function undoApplied(tx: Tx, row: ProposalRow, at: number, tz: string): boolean {
	if (!row.undo) return false; // Confirmed before undo records were kept: nothing to go on.
	const claimed =
		tx
			.update(proposal)
			.set({ state: 'undone' })
			.where(and(eq(proposal.id, row.id), inArray(proposal.state, ['applied', 'confirmed'])))
			.run().changes > 0;
	if (claimed) undoItem(tx, row, row.undo as Undo, at, tz);
	return claimed;
}

/** Undo on a card or the job: only what the app did, never their own edits (spec §5). */
export function undoProposal(
	deps: Deps,
	id: number,
): ProposalItem | 'not_found' | 'conflict' | 'no_undo' {
	const { db } = deps;
	const row = db.select().from(proposal).where(eq(proposal.id, id)).get();
	if (!row) return 'not_found';
	if ((row.state === 'applied' || row.state === 'confirmed') && !row.undo) return 'no_undo';
	const tz = readSettings(db).dol.timeZone;
	const done = db.transaction((tx) => undoApplied(tx, row, (deps.now ?? Date.now)(), tz));
	if (!done) return 'conflict';
	if (touchesCalendar(row.kind)) deps.scheduler?.kick(JOB.calendar);
	return listProposals(db, { state: 'undone', id })[0] ?? 'not_found';
}

export type AutomaticError = 'not_found' | 'not_auto' | 'conflict' | 'needs_time' | 'bad_payload';

/**
 * "Make this automatic" (spec §6): that kind applies on its own from now on, and this item now.
 * Only the kinds they can choose; never a status change, and not the ones that already always are.
 */
export function makeAutomatic(
	deps: Deps,
	id: number,
	edits?: Record<string, unknown>,
): { ok: true; mailId: number } | { ok: false; error: AutomaticError } {
	const { db } = deps;
	const at = (deps.now ?? Date.now)();
	const row = db.select().from(proposal).where(eq(proposal.id, id)).get();
	if (!row) return { ok: false, error: 'not_found' };
	const msg = db.select().from(mailMessage).where(eq(mailMessage.id, row.mailMessageId)).get();
	if (!msg) return { ok: false, error: 'not_found' };
	const kind = AUTO_KINDS.find((k) => k === row.kind);
	if (!kind) return { ok: false, error: 'not_auto' };
	if (row.state !== 'open') return { ok: false, error: 'conflict' };
	// Their in-place edit counts, checked like Confirm's (never an id it points at).
	const payload = editedPayload(row, edits);
	if (!payload || badTime(row.kind, payload)) return { ok: false, error: 'bad_payload' };
	if (needsTime(row.kind, payload)) return { ok: false, error: 'needs_time' };
	const settings = readSettings(db);
	const google = settings.google;
	const value = { ...google, whenEmailArrives: { ...google.whenEmailArrives, [kind]: 'auto' } };
	try {
		db.transaction((tx) => {
			if (!applyOpen(tx, row, msg, payload, 'applied', at, settings.dol.timeZone)) throw CONFLICT;
			writeSettingKey(tx, 'google', value, at);
		});
	} catch (e) {
		if (e === CONFLICT) return { ok: false, error: 'conflict' };
		throw e;
	}
	if (touchesCalendar(row.kind)) deps.scheduler?.kick(JOB.calendar);
	return { ok: true, mailId: msg.id };
}

export const CONFLICT = Symbol('conflict');

/** Marks an open proposal decided; false when it was no longer open. */
export function decide(
	tx: Pick<Db, 'update'>,
	id: number,
	state: ProposalState,
	at: number,
): boolean {
	return (
		tx
			.update(proposal)
			.set({ state, decidedAt: at })
			.where(and(eq(proposal.id, id), eq(proposal.state, 'open')))
			.run().changes > 0
	);
}

/** Dismissed: nothing is written but the proposal's state. */
export function dismissProposal(
	db: Db,
	id: number,
	at: number,
): ProposalItem | 'not_found' | 'conflict' {
	const row = db.select().from(proposal).where(eq(proposal.id, id)).get();
	if (!row) return 'not_found';
	if (!decide(db, id, 'dismissed', at)) return 'conflict';
	return listProposals(db, { state: 'dismissed', id })[0] ?? 'not_found';
}
