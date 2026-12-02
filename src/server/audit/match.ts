import { and, between, eq, isNull, or, sql } from 'drizzle-orm';
import { weekOf } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { auditCandidate, company, dolActivity, job } from '../db/schema.js';
import { normalize, similarTitle } from '../jobs/paste.js';

/** Duplicate checks (spec §11) and the app's company and job for an audit candidate. */

type Q = Pick<Db, 'select'>;
type Cand = { gmailId: string; employer: string; date: string };

const sameEmployer = (a: string, b: string) => normalize(a) !== '' && normalize(a) === normalize(b);

/**
 * The DOL row (logged or suggested) this candidate repeats: the same source email, or the same
 * employer on the same date. Null when it is new.
 */
export function duplicateOf(db: Q, c: Cand): number | null {
	const bySource = db
		.select({ id: dolActivity.id })
		.from(dolActivity)
		.where(eq(dolActivity.sourceMessageId, c.gmailId))
		.get();
	if (bySource) return bySource.id;
	const sameDay = db
		.select({ id: dolActivity.id, employer: dolActivity.employer })
		.from(dolActivity)
		.where(eq(dolActivity.date, c.date))
		.all()
		.find((r) => sameEmployer(r.employer, c.employer));
	return sameDay?.id ?? null;
}

/**
 * A `duplicate` whose DOL row is gone (a dismissed suggestion clears duplicate_of): the candidate
 * is nothing's repeat any more, so it is checked again like an open one (final review 4).
 */
export const lostDuplicate = and(
	eq(auditCandidate.state, 'duplicate'),
	isNull(auditCandidate.duplicateOf),
);
const openOrLost = or(eq(auditCandidate.state, 'open'), lostDuplicate);

/**
 * Checks an open (or lost duplicate) candidate against the DOL rows now: a repeat is marked
 * `duplicate` of it; otherwise it is `open`. True when it stands as new.
 */
export function recheck(db: Pick<Db, 'select' | 'update'>, c: Cand & { id: number }): boolean {
	const dup = duplicateOf(db, c);
	db.update(auditCandidate)
		.set(dup === null ? { state: 'open' } : { state: 'duplicate', duplicateOf: dup })
		.where(and(eq(auditCandidate.id, c.id), openOrLost))
		.run();
	return dup === null;
}

/** Rechecks every lost duplicate (see lostDuplicate). */
export function recheckLost(db: Pick<Db, 'select' | 'update'>): void {
	for (const c of db.select().from(auditCandidate).where(lostDuplicate).all()) recheck(db, c);
}

/** A row for the same employer is logged on another day of the candidate's week. */
export function sameEmployerThisWeek(db: Q, c: Cand): boolean {
	const week = weekOf(c.date);
	return db
		.select({ employer: dolActivity.employer, date: dolActivity.date })
		.from(dolActivity)
		.where(and(eq(dolActivity.state, 'logged'), between(dolActivity.date, week.start, week.end)))
		.all()
		.some((r) => r.date !== c.date && sameEmployer(r.employer, c.employer));
}

/** The company with this name (any case), if the app knows it. */
export function companyNamed(db: Q, name: string): number | null {
	const n = name.trim();
	if (!n) return null;
	return (
		db
			.select({ id: company.id })
			.from(company)
			.where(sql`lower(${company.name}) = lower(${n})`)
			.get()?.id ?? null
	);
}

/** The company's job for this position: the one with a similar title, else its only job. */
export function jobAt(db: Q, companyId: number, position: string): number | null {
	const jobs = db
		.select({ id: job.id, title: job.title })
		.from(job)
		.where(eq(job.companyId, companyId))
		.all();
	const similar = position.trim() ? jobs.filter((j) => similarTitle(j.title, position)) : [];
	if (similar.length === 1) return similar[0]?.id ?? null;
	return jobs.length === 1 && !position.trim() ? (jobs[0]?.id ?? null) : null;
}
