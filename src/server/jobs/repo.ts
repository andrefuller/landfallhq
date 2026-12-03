import { and, asc, type Column, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
	canStartJobs,
	type JobDeletion,
	type JobInput,
	type JobListItem,
	type JobPatch,
	type JobRow,
	type StatusRow,
} from '../../shared/api.js';
import { dateIn, daysBetween, todayIn } from '../../shared/dates.js';
import { OPEN_DRAFT_STATES } from '../../shared/drafts.js';
import { withoutUndone } from '../analytics/jobs.js';
import { logoUrl } from '../companies/logo.js';
import type { Db } from '../db/client.js';
import {
	application,
	calendarRemoval,
	company,
	contact,
	dolActivity,
	draft,
	draftRemoval,
	interaction,
	interview,
	job,
	jobContact,
	jobStatusEvent,
	mailMessage,
	offer,
	proposal,
	status,
	tailoredDoc,
	tailoredDocVersion,
	task,
} from '../db/schema.js';
import { appliedInfo } from '../docs/apply.js';
import { editInterview } from '../interviews/create.js';
import { readSettings } from '../settings.js';
import { currentFactIds, currentFit } from './fit.js';

// Db or a transaction handle.
type Q = Pick<Db, 'select' | 'insert' | 'update' | 'delete'>;

export function statusByRole(db: Q, role: string): StatusRow {
	const row = db.select().from(status).where(eq(status.role, role)).get();
	if (!row) throw new Error(`no status with role ${role}`);
	return row;
}

type WebsiteSet = (companyId: number) => void;
type WebsiteSource = 'job' | 'evidence';

/** Sets a website from a job (or thread evidence); true when it differs from what the company had. */
function setWebsite(
	db: Q,
	companyId: number,
	website: string,
	prior: string | null,
	source: WebsiteSource = 'job',
): boolean {
	db.update(company).set({ website, websiteSource: source }).where(eq(company.id, companyId)).run();
	return website !== prior;
}

/** The company named `name` (any case), created if missing; a website fills only an empty one. */
export function findOrCreateCompany(
	db: Q,
	name: string,
	website: string | undefined,
	changed: number[],
	source: WebsiteSource = 'job',
): number {
	const existing = db
		.select()
		.from(company)
		.where(sql`lower(${company.name}) = lower(${name})`)
		.get();
	if (existing) {
		if (
			website &&
			!existing.website &&
			setWebsite(db, existing.id, website, existing.website, source)
		)
			changed.push(existing.id);
		return existing.id;
	}
	const id = db
		.insert(company)
		.values({ name, website: website ?? null, websiteSource: website ? source : null })
		.returning({ id: company.id })
		.get().id;
	if (website) changed.push(id);
	// Contacts saved with this company's name before it existed: link them now, as linkCompanyId would.
	db.update(contact)
		.set({ companyId: id })
		.where(
			and(
				isNull(contact.companyId),
				sql`lower(trim(${contact.company})) = ${name.trim().toLowerCase()}`,
			),
		)
		.run();
	return id;
}

export function startStatusId(db: Q): number {
	const configured = readSettings(db).pipeline.startStatusId;
	if (configured !== null) {
		// A start status hidden or ended since it was chosen no longer applies.
		const row = db.select().from(status).where(eq(status.id, configured)).get();
		if (row && canStartJobs(row)) return row.id;
	}
	return statusByRole(db, 'saved').id;
}

const OPTIONAL_TEXT = ['location', 'description', 'applyTarget', 'source', 'notes'] as const;

/** An emptied optional text field is stored as NULL, not ''. */
function nullEmpty<T extends Partial<Record<(typeof OPTIONAL_TEXT)[number], string | null>>>(
	fields: T,
): T {
	const out = { ...fields };
	for (const k of OPTIONAL_TEXT)
		if (typeof out[k] === 'string' && !out[k]?.trim()) (out as Record<string, unknown>)[k] = null;
	return out;
}

export function createJob(db: Db, input: JobInput, now: number, onWebsiteSet?: WebsiteSet): JobRow {
	const changed: number[] = [];
	const created = db.transaction((tx) => {
		const { company: name, website, ...rest } = input;
		const fields = nullEmpty(rest);
		const companyId = findOrCreateCompany(tx, name, website, changed);
		return tx
			.insert(job)
			.values({
				...fields,
				companyId,
				statusId: startStatusId(tx),
				createdAt: now,
				updatedAt: now,
				lastActivityAt: now,
			})
			.returning()
			.get();
	});
	for (const id of changed) onWebsiteSet?.(id);
	return created;
}

export function updateJob(
	db: Db,
	id: number,
	patch: JobPatch,
	now: number,
	onWebsiteSet?: WebsiteSet,
): JobRow | null {
	const changed: number[] = [];
	const updated = db.transaction((tx) => updateJobIn(tx, id, patch, now, changed));
	if (updated) for (const id of changed) onWebsiteSet?.(id);
	return updated;
}

/**
 * `updateJob`'s write, inside a transaction the caller holds (an update from text or PDF applies
 * its changes in the same transaction that read the job). Ids of companies whose website it set
 * go in `changed`.
 */
export function updateJobIn(
	tx: Tx,
	id: number,
	patch: JobPatch,
	now: number,
	changed: number[] = [],
): JobRow | null {
	const current = tx.select({ companyId: job.companyId }).from(job).where(eq(job.id, id)).get();
	if (!current) return null;
	const { company: name, website, ...fields } = patch;
	const set: Partial<typeof job.$inferInsert> = { ...nullEmpty(fields), updatedAt: now };
	const companyId =
		name !== undefined ? findOrCreateCompany(tx, name, undefined, changed) : current.companyId;
	if (name !== undefined) set.companyId = companyId;
	// An explicit website is an edit: it goes on the job's (new or current) company.
	if (website !== undefined) {
		const prior = tx.select().from(company).where(eq(company.id, companyId)).get()?.website ?? null;
		if (setWebsite(tx, companyId, website, prior)) changed.push(companyId);
	}
	return tx.update(job).set(set).where(eq(job.id, id)).returning().get() ?? null;
}

/** Logged DOL rows are records and stay (job_id is cleared by the FK); unconfirmed suggestions go. */
/**
 * Identifies one job across an AI run: its never-reused uid. SQLite reuses the highest id once
 * that row is deleted, so a job deleted while the AI worked could be replaced by a new job with
 * the same id, even in the same millisecond; a run saves only if this still matches when it
 * finishes (Copilot, PRs #2 and #7).
 */
export function jobStamp(db: Pick<Db, 'select'>, id: number): string | null {
	return db.select({ uid: job.uid }).from(job).where(eq(job.id, id)).get()?.uid ?? null;
}

/** Adds a line at the end of the job's notes, a blank line after what is there. */
export function appendJobNote(
	db: Pick<Db, 'select' | 'update'>,
	jobId: number,
	line: string,
	at: number,
	/** Skip the line rather than take the notes past this many characters. */
	max = Number.POSITIVE_INFINITY,
): void {
	const cur = db.select({ notes: job.notes }).from(job).where(eq(job.id, jobId)).get();
	if (!cur) return;
	const notes = cur.notes?.trim() ? `${cur.notes.trimEnd()}\n\n${line}` : line;
	if (notes.length > max) return;
	db.update(job).set({ notes, updatedAt: at }).where(eq(job.id, jobId)).run();
}

/**
 * Closes the job's open follow-ups and thank-yous (Ruling 33): each is dismissed, and a Gmail draft
 * it made is queued in draft_removal for the mail check to delete (it is the app's own draft). The
 * row keeps that Gmail draft's id until then: one already gone may have been sent just before or
 * after the job closed, and the mail check marks it sent when it finds the sent copy.
 */
export function closeJobDrafts(
	tx: Pick<Db, 'select' | 'insert' | 'update'>,
	jobId: number,
	now: number,
): void {
	const open = and(eq(draft.jobId, jobId), inArray(draft.state, [...OPEN_DRAFT_STATES]));
	for (const d of tx.select({ gmailDraftId: draft.gmailDraftId }).from(draft).where(open).all())
		if (d.gmailDraftId)
			tx.insert(draftRemoval)
				.values({ gmailDraftId: d.gmailDraftId, createdAt: now })
				.onConflictDoNothing()
				.run();
	tx.update(draft)
		.set({ state: 'dismissed', gmailMessageId: null, updatedAt: now })
		.where(open)
		.run();
}

/** What `deleteJob` would remove, and the logged DOL entries it keeps. */
export function deletionOf(db: Db, id: number): JobDeletion {
	const n = (q: { get: () => { n: number } | undefined }) => q.get()?.n ?? 0;
	const count = sql<number>`count(*)`.as('n');
	const ivs = eq(interview.jobId, id);
	return {
		interviews: n(db.select({ n: count }).from(interview).where(ivs)),
		calendarEvents: n(
			db
				.select({ n: count })
				.from(interview)
				.where(
					and(
						ivs,
						eq(interview.calendarOwned, true),
						sql`${interview.calendarEventId} is not null`,
					),
				),
		),
		applications: n(db.select({ n: count }).from(application).where(eq(application.jobId, id))),
		documents: n(db.select({ n: count }).from(tailoredDoc).where(eq(tailoredDoc.jobId, id))),
		pdfs: n(
			db
				.select({ n: count })
				.from(tailoredDocVersion)
				.innerJoin(tailoredDoc, eq(tailoredDoc.id, tailoredDocVersion.docId))
				.where(
					and(eq(tailoredDoc.jobId, id), sql`${tailoredDocVersion.pdfStoredName} is not null`),
				),
		),
		gmailDrafts: n(
			db
				.select({ n: count })
				.from(draft)
				.where(
					and(
						eq(draft.jobId, id),
						inArray(draft.state, [...OPEN_DRAFT_STATES]),
						sql`${draft.gmailDraftId} is not null`,
					),
				),
		),
		drafts: n(db.select({ n: count }).from(draft).where(eq(draft.jobId, id))),
		dolSuggested: n(
			db
				.select({ n: count })
				.from(dolActivity)
				.where(and(eq(dolActivity.jobId, id), eq(dolActivity.state, 'suggested'))),
		),
		dolKept: n(
			db
				.select({ n: count })
				.from(dolActivity)
				.where(and(eq(dolActivity.jobId, id), eq(dolActivity.state, 'logged'))),
		),
		offer: n(db.select({ n: count }).from(offer).where(eq(offer.jobId, id))) > 0,
	};
}

/**
 * Deletes the job. Its interviews and drafts go with it (cascade), so the app's own Calendar
 * events and Gmail drafts are queued for removal first (Ruling 33); a recruiter's invite is never
 * touched.
 */
export function deleteJob(db: Db, id: number, now = Date.now()): void {
	db.transaction((tx) => {
		tx.delete(dolActivity)
			.where(and(eq(dolActivity.jobId, id), eq(dolActivity.state, 'suggested')))
			.run();
		// Logged rows stay but forget the interview ids, which SQLite may reuse.
		tx.update(dolActivity)
			.set({ originId: null })
			.where(
				and(
					eq(dolActivity.origin, 'interview'),
					inArray(
						dolActivity.originId,
						tx.select({ id: interview.id }).from(interview).where(eq(interview.jobId, id)),
					),
				),
			)
			.run();
		for (const iv of tx
			.select({ eventId: interview.calendarEventId })
			.from(interview)
			.where(and(eq(interview.jobId, id), eq(interview.calendarOwned, true)))
			.all())
			if (iv.eventId)
				tx.insert(calendarRemoval)
					.values({ eventId: iv.eventId, createdAt: now })
					.onConflictDoNothing()
					.run();
		closeJobDrafts(tx, id, now);
		tx.delete(job).where(eq(job.id, id)).run();
	});
}

/** A filter to one job's rows when `only` is set; none otherwise. */
const onlyJob = (col: Column, only: number | undefined) =>
	only === undefined ? undefined : eq(col, only);

/** Every job, or with `only` just that one (getJob), each with its list details. */
export function listJobs(db: Db, now: number, only?: number): JobListItem[] {
	const rows = db
		.select({
			job,
			status,
			company: {
				id: company.id,
				name: company.name,
				logo: company.logoStoredName,
				logoUpdatedAt: company.logoUpdatedAt,
			},
		})
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.where(onlyJob(job.id, only))
		.orderBy(desc(job.lastActivityAt))
		.all();
	// Earliest-due open task per job: dated first by date, then undated by creation.
	const nextTask = new Map<number, string>();
	const open = db
		.select({ jobId: task.jobId, title: task.title })
		.from(task)
		.where(and(isNull(task.doneAt), onlyJob(task.jobId, only)))
		.orderBy(sql`${task.dueDate} is null`, asc(task.dueDate), asc(task.createdAt), asc(task.id))
		.all();
	for (const t of open)
		if (t.jobId !== null && !nextTask.has(t.jobId)) nextTask.set(t.jobId, t.title);
	// Next upcoming pending interview per job wins over tasks.
	const nextInterview = new Map<number, string>();
	const upcoming = db
		.select()
		.from(interview)
		.where(and(eq(interview.outcome, 'pending'), onlyJob(interview.jobId, only)))
		.all()
		.filter((i) => i.startsAt !== null && Date.parse(i.startsAt) >= now)
		.sort((a, b) => Date.parse(a.startsAt ?? '') - Date.parse(b.startsAt ?? '') || a.id - b.id);
	for (const i of upcoming)
		if (!nextInterview.has(i.jobId))
			nextInterview.set(i.jobId, `Round ${i.round} · ${i.kind.replace('_', ' ')}`);
	// Every job's linked people in one query.
	const peopleByJob = new Map<number, JobListItem['people']>();
	for (const p of db
		.select({ jobId: jobContact.jobId, id: contact.id, name: contact.name, role: jobContact.role })
		.from(jobContact)
		.innerJoin(contact, eq(jobContact.contactId, contact.id))
		.where(onlyJob(jobContact.jobId, only))
		.orderBy(asc(contact.name), asc(contact.id))
		.all()) {
		const list = peopleByJob.get(p.jobId) ?? [];
		list.push({ id: p.id, name: p.name, role: p.role });
		peopleByJob.set(p.jobId, list);
	}
	const tz = readSettings(db).dol.timeZone;
	const lastContact = lastContacts(db, now, tz, only);
	// A closed job's latest move into the end status it is in now. An undone move doesn't count:
	// a slip off Rejected and its Undo leave the day it was rejected.
	const moves = new Map<
		number,
		{ from: number | null; to: number; at: number; reason: string }[]
	>();
	for (const e of db
		.select({
			jobId: jobStatusEvent.jobId,
			from: jobStatusEvent.fromStatusId,
			to: jobStatusEvent.toStatusId,
			at: jobStatusEvent.at,
			reason: jobStatusEvent.reason,
		})
		.from(jobStatusEvent)
		.innerJoin(job, eq(job.id, jobStatusEvent.jobId))
		.innerJoin(status, eq(status.id, job.statusId))
		.where(and(eq(status.isEnd, true), onlyJob(jobStatusEvent.jobId, only)))
		.orderBy(asc(jobStatusEvent.at), asc(jobStatusEvent.id))
		.all()) {
		const list = moves.get(e.jobId) ?? [];
		list.push(e);
		moves.set(e.jobId, list);
	}
	const closedAt = new Map<number, number>();
	for (const r of rows) {
		const into = withoutUndone(moves.get(r.job.id) ?? []).filter((m) => m.to === r.job.statusId);
		const last = into[into.length - 1];
		if (last) closedAt.set(r.job.id, last.at);
	}
	const today = todayIn(tz, new Date(now));
	const factIds = currentFactIds(db);
	const items = rows.map((r) => {
		const last = lastContact.get(r.job.id) ?? dateIn(new Date(r.job.createdAt).toISOString(), tz);
		return { r, last };
	});
	// Most recent contact first; the same day falls back to their last change in the app.
	items.sort((a, b) => (a.last === b.last ? 0 : a.last > b.last ? -1 : 1));
	return items.map(({ r, last }) => ({
		...currentFit(r.job, factIds),
		status: r.status,
		company: {
			id: r.company.id,
			name: r.company.name,
			logoUrl: logoUrl(r.company.id, r.company.logo, r.company.logoUpdatedAt),
		},
		nextStep: nextInterview.get(r.job.id) ?? nextTask.get(r.job.id) ?? null,
		people: peopleByJob.get(r.job.id) ?? [],
		lastContact: last,
		daysQuiet: Math.max(0, daysBetween(last, today)),
		// Added straight into an end status, with no move recorded: its last change.
		closedOn: r.status.isEnd
			? dateIn(new Date(closedAt.get(r.job.id) ?? r.job.updatedAt).toISOString(), tz)
			: null,
	}));
}

/**
 * Each job's last real contact, as a day in `tz`: a logged call, email, message or meeting (not a
 * note), its application, or an interview that has started and wasn't cancelled. Jobs with none
 * are missing; the list falls back to the day the job was added.
 */
function lastContacts(db: Db, now: number, tz: string, only?: number): Map<number, string> {
	const out = new Map<number, string>();
	const note = (jobId: number | null, day: string) => {
		if (jobId === null) return;
		const seen = out.get(jobId);
		if (seen === undefined || day > seen) out.set(jobId, day);
	};
	for (const i of db
		.select({ jobId: interaction.jobId, date: interaction.date })
		.from(interaction)
		.where(and(ne(interaction.kind, 'note'), onlyJob(interaction.jobId, only)))
		.all())
		note(i.jobId, i.date);
	for (const a of db
		.select({ jobId: application.jobId, date: application.date })
		.from(application)
		.where(onlyJob(application.jobId, only))
		.all())
		note(a.jobId, a.date);
	for (const iv of db
		.select({ jobId: interview.jobId, startsAt: interview.startsAt })
		.from(interview)
		.where(and(ne(interview.outcome, 'cancelled'), onlyJob(interview.jobId, only)))
		.all()) {
		const t = Date.parse(iv.startsAt ?? '');
		if (!Number.isNaN(t) && t <= now) note(iv.jobId, dateIn(new Date(t).toISOString(), tz));
	}
	return out;
}

export function getJob(db: Db, id: number, now: number) {
	const item = listJobs(db, now, id)[0];
	if (!item) return null;
	const history = db
		.select()
		.from(jobStatusEvent)
		.where(eq(jobStatusEvent.jobId, id))
		.orderBy(asc(jobStatusEvent.at), asc(jobStatusEvent.id))
		.all();
	const contacts = db
		.select({ contact, role: jobContact.role })
		.from(jobContact)
		.innerJoin(contact, eq(jobContact.contactId, contact.id))
		.where(eq(jobContact.jobId, id))
		.all()
		.map((r) => ({ ...r.contact, role: r.role }));
	// An email interaction carries its message's thread, so the panel can link to it in Gmail.
	const interactions = db
		.select({
			interaction,
			threadId: mailMessage.threadId,
			fromName: mailMessage.fromName,
			fromEmail: mailMessage.fromEmail,
			summary: mailMessage.summary,
			attachments: mailMessage.attachments,
			goneAt: mailMessage.goneAt,
		})
		.from(interaction)
		.leftJoin(mailMessage, eq(mailMessage.gmailId, interaction.gmailMessageId))
		.where(eq(interaction.jobId, id))
		.orderBy(desc(interaction.date), desc(interaction.id))
		.all()
		.map(({ interaction: i, threadId, fromName, fromEmail, summary, attachments, goneAt }) => ({
			...i,
			mail:
				threadId === null
					? null
					: {
							threadId,
							fromName: fromName ?? '',
							fromEmail: fromEmail ?? '',
							summary,
							attachments: attachments ?? null,
							deletedFromGmail: goneAt !== null,
						},
		}));
	const tasks = db
		.select()
		.from(task)
		.where(eq(task.jobId, id))
		.orderBy(asc(task.createdAt), asc(task.id))
		.all();
	const offerId = db.select({ id: offer.id }).from(offer).where(eq(offer.jobId, id)).get()?.id;
	return {
		...item,
		history,
		contacts,
		interactions,
		tasks,
		application: appliedInfo(db, id),
		offerId: offerId ?? null,
	};
}

/**
 * Sets a job's last activity from what is still on it: when it was added, its interactions and its
 * status changes (each of which set it when written). For when one of those is taken away.
 */
export function recomputeLastActivity(tx: Pick<Db, 'select' | 'update'>, jobId: number): void {
	const created = tx.select({ at: job.createdAt }).from(job).where(eq(job.id, jobId)).get()?.at;
	if (created === undefined) return;
	const latest = (at: number | null | undefined) => at ?? 0;
	const logged = tx
		.select({ at: sql<number | null>`max(${interaction.createdAt})` })
		.from(interaction)
		.where(eq(interaction.jobId, jobId))
		.get()?.at;
	const moved = tx
		.select({ at: sql<number | null>`max(${jobStatusEvent.at})` })
		.from(jobStatusEvent)
		.where(eq(jobStatusEvent.jobId, jobId))
		.get()?.at;
	const at = Math.max(created, latest(logged), latest(moved));
	tx.update(job).set({ lastActivityAt: at }).where(eq(job.id, jobId)).run();
}

export function setStatus(
	db: Pick<Db, 'select' | 'insert' | 'update' | 'transaction'>,
	jobId: number,
	toStatusId: number,
	reason: 'manual' | 'applied' | 'interview' | 'undo',
	now: number,
): void {
	db.transaction((tx) => {
		const current = tx.select().from(job).where(eq(job.id, jobId)).get();
		if (!current || current.statusId === toStatusId) return;
		tx.insert(jobStatusEvent)
			.values({ jobId, fromStatusId: current.statusId, toStatusId, at: now, reason })
			.run();
		tx.update(job)
			.set({ statusId: toStatusId, updatedAt: now, lastActivityAt: now })
			.where(eq(job.id, jobId))
			.run();
		const isEnd = (id: number) =>
			tx.select({ isEnd: status.isEnd }).from(status).where(eq(status.id, id)).get()?.isEnd;
		if (isEnd(toStatusId)) closeJob(tx, jobId, now);
		else if (isEnd(current.statusId)) reopenRounds(tx, jobId, current.statusId, now);
	});
}

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * A closed job needs no follow-up or thank-you, no answer to its open proposals, and none of its
 * upcoming rounds: each is cancelled as by hand, so the sync removes the app's own event.
 */
function closeJob(tx: Tx, jobId: number, now: number): void {
	closeJobDrafts(tx, jobId, now);
	tx.update(proposal)
		.set({ state: 'dismissed', decidedAt: now })
		.where(and(eq(proposal.jobId, jobId), eq(proposal.state, 'open')))
		.run();
	const tz = readSettings(tx).dol.timeZone;
	for (const iv of tx
		.select()
		.from(interview)
		.where(and(eq(interview.jobId, jobId), eq(interview.outcome, 'pending')))
		.all())
		if (Date.parse(iv.startsAt ?? '') > now)
			editInterview(tx, iv.id, { outcome: 'cancelled' }, tz, now);
}

/**
 * Leaving an end status puts back the upcoming rounds the move into it cancelled: those still
 * exactly as it left them (cancelled at that very time, untouched since).
 */
function reopenRounds(tx: Tx, jobId: number, endStatusId: number, now: number): void {
	const closedAt = tx
		.select({ at: jobStatusEvent.at })
		.from(jobStatusEvent)
		.where(and(eq(jobStatusEvent.jobId, jobId), eq(jobStatusEvent.toStatusId, endStatusId)))
		.orderBy(desc(jobStatusEvent.at), desc(jobStatusEvent.id))
		.get()?.at;
	if (closedAt === undefined) return;
	const tz = readSettings(tx).dol.timeZone;
	for (const iv of tx
		.select()
		.from(interview)
		.where(
			and(
				eq(interview.jobId, jobId),
				eq(interview.outcome, 'cancelled'),
				eq(interview.updatedAt, closedAt),
				isNull(interview.calendarRemovedAt),
			),
		)
		.all())
		if (Date.parse(iv.startsAt ?? '') > now)
			editInterview(tx, iv.id, { outcome: 'pending' }, tz, now);
}
