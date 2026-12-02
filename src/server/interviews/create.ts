import { and, eq, max } from 'drizzle-orm';
import type { z } from 'zod';
import type {
	InterviewKind,
	interviewInput,
	interviewPatch,
	StatusRow,
	Ws5Method,
} from '../../shared/api.js';
import { dateIn } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { company, dolActivity, interview, job, status } from '../db/schema.js';
import { deleteSuggested, recordDol, updateSuggested } from '../dol/record.js';
import { setStatus } from '../jobs/repo.js';

/** The handle `db.transaction` passes in. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const VIDEO: [RegExp, Ws5Method][] = [
	[/\bzoom\.us\b/i, 'Zoom'],
	[/\bmeet\.google\.com\b/i, 'Google Meet'],
	[/\bteams\.(microsoft|live)\.com\b/i, 'Microsoft Teams'],
];

/**
 * A round's WS5 method: in person on site, else the video service its Where links to, else Phone
 * for a phone screen. Otherwise none: they pick the real one when they log it.
 */
export const methodFor = (kind: string, location?: string | null): Ws5Method | '' =>
	kind === 'onsite'
		? 'In person'
		: (VIDEO.find(([re]) => re.test(location ?? ''))?.[1] ??
			(kind === 'phone_screen' ? 'Phone' : ''));

/** Suggested only: it counts once the user confirms "Log it". None for a closed job. */
export function suggest(
	tx: Pick<Db, 'select' | 'insert' | 'update' | 'delete'>,
	row: typeof interview.$inferSelect,
	tz: string,
	at: number,
) {
	const found = tx
		.select({ title: job.title, company: company.name, closed: status.isEnd })
		.from(job)
		.innerJoin(company, eq(job.companyId, company.id))
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.id, row.jobId))
		.get();
	if (found?.closed) return;
	recordDol(
		tx,
		{
			type: 'employer_contact',
			state: 'suggested',
			date: row.startsAt ? dateIn(row.startsAt, tz) : '',
			position: found?.title ?? '',
			employer: found?.company ?? '',
			personNameTitle: row.people ?? '',
			method: methodFor(row.kind, row.location),
			result: 'Interview',
			origin: 'interview',
			originId: row.id,
			jobId: row.jobId,
		},
		at,
	);
}

function interviewing(db: Pick<Db, 'select'>) {
	const row = db.select().from(status).where(eq(status.role, 'interviewing')).get();
	if (!row) throw new Error('no status with role interviewing');
	return row;
}

/** Forward only: never out of an end state, never back from an offer or past the target. */
export function interviewTargetStatus(
	db: Pick<Db, 'select'>,
	current: StatusRow,
	kind: InterviewKind,
): number | null {
	if (current.isEnd) return null;
	if (kind === 'phone_screen') {
		const screen = db.select().from(status).where(eq(status.role, 'screen')).get();
		if (screen && !screen.hidden) return current.position < screen.position ? screen.id : null;
		// No Recruiter Screen to show: a phone screen is still an interview, forward only.
		const next = interviewing(db);
		return current.position < next.position ? next.id : null;
	}
	return current.role === 'offer' ? null : interviewing(db).id;
}

/**
 * The Rejected status to offer once a round is rejected, when the job has no round still pending
 * and isn't closed; null otherwise. Only asks: the job moves when you say so.
 */
export function rejectJobAsk(db: Pick<Db, 'select'>, jobId: number): number | null {
	const pending = db
		.select({ id: interview.id })
		.from(interview)
		.where(and(eq(interview.jobId, jobId), eq(interview.outcome, 'pending')))
		.get();
	const current = db
		.select({ isEnd: status.isEnd })
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.id, jobId))
		.get();
	if (pending || !current || current.isEnd) return null;
	return (
		db.select({ id: status.id }).from(status).where(eq(status.role, 'rejected')).get()?.id ?? null
	);
}

/**
 * Numbers a job's rounds 1, 2, 3… by start time (rounds with no time last, then by id), so a round
 * added late or moved still reads in date order. The caller owns the transaction.
 */
export function renumberRounds(tx: Tx, jobId: number): void {
	const at = (s: string | null) => {
		const t = Date.parse(s ?? '');
		return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
	};
	const rows = tx
		.select({ id: interview.id, round: interview.round, startsAt: interview.startsAt })
		.from(interview)
		.where(eq(interview.jobId, jobId))
		.all()
		.sort((a, b) => {
			const ta = at(a.startsAt);
			const tb = at(b.startsAt);
			return ta === tb ? a.id - b.id : ta < tb ? -1 : 1;
		});
	rows.forEach((r, i) => {
		if (r.round !== i + 1)
			tx.update(interview)
				.set({ round: i + 1 })
				.where(eq(interview.id, r.id))
				.run();
	});
}

/** Inserts a round (numbered by date), moves the job's status, suggests the DOL row. The caller owns the transaction. */
export function createInterview(
	tx: Tx,
	jobId: number,
	input: z.infer<typeof interviewInput>,
	at: number,
	timeZone: string,
): typeof interview.$inferSelect {
	const last = tx
		.select({ round: max(interview.round) })
		.from(interview)
		.where(eq(interview.jobId, jobId))
		.get();
	const inserted = tx
		.insert(interview)
		.values({
			jobId,
			round: (last?.round ?? 0) + 1,
			kind: input.kind,
			startsAt: input.startsAt,
			durationMin: input.durationMin,
			location: input.location ?? null,
			people: input.people ?? null,
			prepNotes: input.prepNotes ?? null,
			askedFor: input.askedFor || null,
			remindEvening: input.remindEvening ?? null,
			remindMinutes: input.remindMinutes ?? null,
			createdAt: at,
			updatedAt: at,
			timeUpdatedAt: at,
			calendarDirty: true,
		})
		.returning()
		.get();
	renumberRounds(tx, jobId);
	const row = tx.select().from(interview).where(eq(interview.id, inserted.id)).get() ?? inserted;
	const current = tx
		.select({ status })
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.id, jobId))
		.get();
	// The rollback undoes the insert: a job without a status is broken data, not a round to keep.
	if (!current) throw new Error(`job ${jobId} has no current status`);
	const target = interviewTargetStatus(tx, current.status, input.kind);
	if (target !== null) setStatus(tx, jobId, target, 'interview', at);
	suggest(tx, row, timeZone, at);
	return row;
}

/**
 * An edit they make in the app (the PATCH route): the round is pushed to Calendar again with a fresh
 * count of tries. Null when the interview is gone. The caller owns the transaction.
 */
export const editInterview = (
	tx: Tx,
	id: number,
	patch: z.infer<typeof interviewPatch>,
	timeZone: string,
	at: number,
) =>
	patchInterview(
		tx,
		id,
		patch,
		{ calendarDirty: true, calendarFailCount: 0, updatedAt: at },
		timeZone,
		at,
	);

/**
 * Changes an interview and keeps its suggested DOL row in step: a cancel drops the suggestion
 * (a logged row stays), an un-cancel suggests it again, a new time or kind updates it. The PATCH
 * route and the calendar sync both come through here. `extra` sets the calendar columns.
 * Null when the interview is gone. The caller owns the transaction.
 */
export function patchInterview(
	tx: Tx,
	id: number,
	patch: z.infer<typeof interviewPatch>,
	extra: Partial<
		Pick<
			typeof interview.$inferInsert,
			| 'updatedAt'
			| 'calendarDirty'
			| 'calendarFailCount'
			| 'calendarSyncedAt'
			| 'calendarEventId'
			| 'calendarOwned'
			| 'calendarRemovedAt'
		>
	>,
	timeZone: string,
	at: number,
): typeof interview.$inferSelect | null {
	const current = tx.select().from(interview).where(eq(interview.id, id)).get();
	if (!current) return null;
	// Only a real change of start or length counts as a time edit (conflicts with Calendar).
	const timeChanged =
		(patch.startsAt !== undefined &&
			Date.parse(patch.startsAt) !== Date.parse(current.startsAt ?? '')) ||
		(patch.durationMin !== undefined && patch.durationMin !== current.durationMin);
	// Back on after a cancel: "Removed from Google Calendar" no longer describes it.
	const uncancelled =
		current.outcome === 'cancelled' && patch.outcome !== undefined && patch.outcome !== 'cancelled';
	const set = {
		...patch,
		...extra,
		...(timeChanged ? { timeUpdatedAt: at } : {}),
		...(uncancelled ? { calendarRemovedAt: null } : {}),
	};
	let row =
		Object.keys(set).length === 0
			? current
			: (tx.update(interview).set(set).where(eq(interview.id, id)).returning().get() ?? current);
	if (timeChanged && patch.startsAt !== undefined) {
		renumberRounds(tx, current.jobId);
		row = tx.select().from(interview).where(eq(interview.id, id)).get() ?? row;
	}
	// A cancelled interview never happened: drop its suggestion (a logged row stays).
	if (patch.outcome === 'cancelled') {
		deleteSuggested(tx, 'interview', id);
		return row;
	}
	// Still cancelled (an edit of its notes, people or time): it still didn't happen.
	if (current.outcome === 'cancelled' && patch.outcome === undefined) return row;
	// Back on after a cancel: suggest it again, unless a row already records it.
	const recorded = tx
		.select({ id: dolActivity.id })
		.from(dolActivity)
		.where(and(eq(dolActivity.origin, 'interview'), eq(dolActivity.originId, id)))
		.get();
	if (current.outcome === 'cancelled' && !recorded) {
		suggest(tx, row, timeZone, at);
		return row;
	}
	updateSuggested(
		tx,
		'interview',
		id,
		{
			...(patch.startsAt !== undefined ? { date: dateIn(patch.startsAt, timeZone) } : {}),
			...(patch.kind !== undefined || patch.location !== undefined
				? { method: methodFor(row.kind, row.location) }
				: {}),
			...(patch.people !== undefined ? { personNameTitle: patch.people ?? '' } : {}),
		},
		at,
	);
	return row;
}
