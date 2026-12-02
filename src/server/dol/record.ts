import { and, between, eq } from 'drizzle-orm';
import type { DolRow } from '../../shared/api.js';
import { sectionOf } from '../../shared/ws5.js';
import type { Db } from '../db/client.js';
import { auditLog, dolActivity } from '../db/schema.js';
import { dolOn } from './enabled.js';

// Db or a transaction handle, so callers can commit this with their own writes.
type Q = Pick<Db, 'select' | 'insert'>;

export type DolInput = {
	type: DolRow['type'];
	state: DolRow['state'];
	date: string;
	position?: string;
	employer?: string;
	employerAddress?: string;
	personNameTitle?: string;
	method?: string;
	contactInfo?: string;
	result?: string;
	activity?: string;
	choice?: string;
	testActivity?: string;
	/** A WS 5 section that fits `type`; left out, the row takes its origin's default. */
	section?: string;
	origin: DolRow['origin'];
	originId?: number;
	jobId?: number;
	/** The Gmail message an `email` suggestion came from. */
	sourceMessageId?: string;
};

/** The only place that creates dol_activity rows. Unknown WS5 fields stay ''. Null while DOL is off. */
export function recordDol(db: Q, input: DolInput, now: number): DolRow | null {
	if (!dolOn(db)) return null;
	const row = db
		.insert(dolActivity)
		.values({
			...input,
			originId: input.originId ?? null,
			jobId: input.jobId ?? null,
			sourceMessageId: input.sourceMessageId ?? null,
			loggedAt: input.state === 'logged' ? now : null,
			createdAt: now,
			updatedAt: now,
		})
		.returning()
		.get();
	db.insert(auditLog)
		.values({
			at: now,
			actor: 'user',
			action: 'dol.create',
			detail: JSON.stringify({ id: row.id, origin: row.origin }),
		})
		.run();
	return row;
}

const sameEmployer = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A suggestion from their sent mail, folded so the log keeps one entry per employer per day and one
 * email suggestion per employer per week (`week` holds `input.date`):
 * - that employer already has an entry that day: a suggested one gets `note` on its Result (once);
 *   a logged one is their record and is left alone, since an app-written Result isn't told apart;
 * - else an email suggestion for that employer earlier this week moves to this day (the latest), a
 *   later one stays as it is; a logged entry is never merged;
 * - else a new suggested row.
 */
export function suggestEmail(
	db: Pick<Db, 'select' | 'insert' | 'update'>,
	input: DolInput,
	{ note, week }: { note: string; week: { start: string; end: string } },
	now: number,
): void {
	if (!dolOn(db)) return;
	const employer = input.employer ?? '';
	const found = employer.trim()
		? db
				.select()
				.from(dolActivity)
				.where(between(dolActivity.date, week.start, week.end))
				.orderBy(dolActivity.id)
				.all()
				.filter((r) => sameEmployer(r.employer, employer))
		: [];
	const sameDay = found.filter((r) => r.date === input.date);
	if (sameDay.length > 0) {
		const open = sameDay.find((r) => r.state === 'suggested');
		if (!open) return;
		// A resume sent that day makes a plain email suggestion an application; an interview stays one.
		const apply = input.section === 'application' && sectionOf(open) === 'other';
		const noted = open.result.toLowerCase().includes(note.toLowerCase());
		if (noted && !apply) return;
		db.update(dolActivity)
			.set({
				...(noted ? {} : { result: open.result.trim() ? `${open.result}; ${note}` : note }),
				...(apply ? { section: 'application' } : {}),
				updatedAt: now,
			})
			.where(eq(dolActivity.id, open.id))
			.run();
		return;
	}
	const earlier = found.find((r) => r.state === 'suggested' && r.origin === 'email');
	if (earlier) {
		if (earlier.date > input.date) return;
		const { result: _kept, ...latest } = input;
		db.update(dolActivity)
			.set({
				...latest,
				originId: input.originId ?? null,
				jobId: input.jobId ?? null,
				sourceMessageId: input.sourceMessageId ?? null,
				updatedAt: now,
			})
			.where(eq(dolActivity.id, earlier.id))
			.run();
		return;
	}
	recordDol(db, input, now);
}

type Origin = DolRow['origin'];
const suggestedOf = (origin: Origin, originId: number) =>
	and(
		eq(dolActivity.origin, origin),
		eq(dolActivity.originId, originId),
		eq(dolActivity.state, 'suggested'),
	);

/** Edits a still-suggested row; a logged row is a record and is never touched. */
export function updateSuggested(
	db: Pick<Db, 'update'>,
	origin: Origin,
	originId: number,
	patch: Partial<Pick<DolInput, 'date' | 'method' | 'personNameTitle'>>,
	now: number,
): void {
	if (Object.keys(patch).length === 0) return;
	db.update(dolActivity)
		.set({ ...patch, updatedAt: now })
		.where(suggestedOf(origin, originId))
		.run();
}

/** Removes an unconfirmed suggestion; a logged row stays. */
export function deleteSuggested(db: Pick<Db, 'delete'>, origin: Origin, originId: number): void {
	db.delete(dolActivity).where(suggestedOf(origin, originId)).run();
}

type Tx = Pick<Db, 'select' | 'insert' | 'update' | 'delete'>;
type Ws5Patch = Partial<
	Pick<
		DolInput,
		| 'date'
		| 'position'
		| 'employer'
		| 'employerAddress'
		| 'personNameTitle'
		| 'method'
		| 'contactInfo'
		| 'result'
		| 'activity'
		| 'choice'
		| 'testActivity'
		| 'section'
	>
>;

export const writeAudit = (db: Pick<Db, 'insert'>, action: string, detail: unknown, now: number) =>
	db
		.insert(auditLog)
		.values({ at: now, actor: 'user', action, detail: JSON.stringify(detail) })
		.run();

const byIdIn = (id: number, state: DolRow['state']) =>
	and(eq(dolActivity.id, id), eq(dolActivity.state, state));

/** "Log it": a suggestion becomes a logged record, with the user's corrections. */
export function confirmSuggested(
	db: Tx,
	id: number,
	patch: Ws5Patch,
	now: number,
): DolRow | undefined {
	return db
		.update(dolActivity)
		.set({ ...patch, state: 'logged', loggedAt: now, updatedAt: now })
		.where(byIdIn(id, 'suggested'))
		.returning()
		.get();
}

/** Edits a logged row; the audit row keeps what it said before. */
export function updateLogged(db: Tx, id: number, patch: Ws5Patch, now: number): DolRow | undefined {
	const before = db.select().from(dolActivity).where(byIdIn(id, 'logged')).get();
	if (!before) return undefined;
	const after = db
		.update(dolActivity)
		.set({ ...patch, updatedAt: now })
		.where(eq(dolActivity.id, id))
		.returning()
		.get();
	writeAudit(db, 'dol.update', { before, after }, now);
	return after;
}

/** Dismisses one suggestion. Never touches a logged row; no audit (it never counted). */
export function dismissSuggested(db: Pick<Db, 'delete'>, id: number): boolean {
	return db.delete(dolActivity).where(byIdIn(id, 'suggested')).run().changes > 0;
}

/** Manual delete of a logged row; the audit row keeps the full row. */
export function deleteLogged(db: Tx, id: number, now: number): DolRow | undefined {
	const row = db.delete(dolActivity).where(byIdIn(id, 'logged')).returning().get();
	if (row) writeAudit(db, 'dol.delete', row, now);
	return row;
}

/** Its source is deleted: a logged row stays but forgets the id, which SQLite may reuse for a
 *  new interview that would then look already recorded. */
export function unlinkLogged(db: Pick<Db, 'update'>, origin: Origin, originId: number): void {
	db.update(dolActivity)
		.set({ originId: null })
		.where(and(eq(dolActivity.origin, origin), eq(dolActivity.originId, originId)))
		.run();
}
