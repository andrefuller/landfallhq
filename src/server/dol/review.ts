import { and, asc, count, eq, gte, inArray, lt } from 'drizzle-orm';
import { addDays, todayIn, zonedIso } from '../../shared/dates.js';
import type { MatchTally } from '../../shared/matches.js';
import type { Db } from '../db/client.js';
import { dolActivity, dolReviewDismissed, match } from '../db/schema.js';
import { readSettings } from '../settings.js';
import { dolOn } from './enabled.js';
import { recordDol } from './record.js';

/** Saves and dismissals on Review during `day`, cut at midnight in the DOL time zone. */
export function decisionsOn(db: Pick<Db, 'select'>, day: string, timeZone: string): MatchTally {
	const from = Date.parse(zonedIso(day, '00:00', timeZone));
	const to = Date.parse(zonedIso(addDays(day, 1), '00:00', timeZone));
	const counted = db
		.select({ state: match.state, n: count() })
		.from(match)
		.where(
			and(
				inArray(match.state, ['saved', 'dismissed']),
				gte(match.decidedAt, from),
				lt(match.decidedAt, to),
			),
		)
		.groupBy(match.state)
		.all();
	const n = (state: string) => counted.find((r) => r.state === state)?.n ?? 0;
	return { saved: n('saved'), dismissed: n('dismissed') };
}

/** The jobs saved on Review during `day`, earliest first. */
export function savedOn(
	db: Pick<Db, 'select'>,
	day: string,
	timeZone: string,
): Array<{ title: string; company: string }> {
	const from = Date.parse(zonedIso(day, '00:00', timeZone));
	const to = Date.parse(zonedIso(addDays(day, 1), '00:00', timeZone));
	return db
		.select({ title: match.title, company: match.company })
		.from(match)
		.where(and(eq(match.state, 'saved'), gte(match.decidedAt, from), lt(match.decidedAt, to)))
		.orderBy(asc(match.decidedAt))
		.all();
}

const SHOWN_LEADS = 3;

/**
 * The suggestion's text for `n` matches reviewed in a day, naming the leads saved. The DOL doesn't
 * count looking at job sites without searching for leads, so it says what the search turned up.
 */
export function reviewActivity(
	n: number,
	saved: Array<{ title: string; company: string }>,
): string {
	const reviewed = `Searched job alerts and company job boards for leads in landfallhq: reviewed ${n} job ${n === 1 ? 'match' : 'matches'}`;
	if (saved.length === 0) return `${reviewed}, none a fit to apply to`;
	const named = saved.slice(0, SHOWN_LEADS).map((s) => `${s.title.trim()} at ${s.company.trim()}`);
	const more = saved.length - named.length;
	const leads = `${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}`;
	return `${reviewed} and saved ${saved.length} to apply to: ${leads}`.slice(0, 500);
}

/**
 * Keeps the day's "Searched for jobs" suggestion in step with their reviews: reviewing matches is
 * using an online job matching system to search for jobs (WS 5 11/26). One suggestion a day,
 * naming how many they saved or dismissed; it never counts until they log it (H2). A logged one is
 * their record and is left alone; a day they marked not applicable gets no new one; a day with no
 * decisions left (all undone) loses its suggestion.
 */
export function suggestReview(db: Db, at: number, now: number): void {
	if (!dolOn(db)) return;
	const { timeZone } = readSettings(db).dol;
	const day = todayIn(timeZone, new Date(at));
	db.transaction((tx) => {
		const rows = tx
			.select()
			.from(dolActivity)
			.where(and(eq(dolActivity.origin, 'review'), eq(dolActivity.date, day)))
			.all();
		if (rows.some((r) => r.state === 'logged')) return;
		const open = rows.find((r) => r.state === 'suggested');
		const dismissed = tx
			.select()
			.from(dolReviewDismissed)
			.where(eq(dolReviewDismissed.date, day))
			.get();
		const { saved, dismissed: passed } = decisionsOn(tx, day, timeZone);
		const n = saved + passed;
		if (dismissed || n === 0) {
			if (open) tx.delete(dolActivity).where(eq(dolActivity.id, open.id)).run();
			return;
		}
		if (open) {
			tx.update(dolActivity)
				.set({ activity: reviewActivity(n, savedOn(tx, day, timeZone)), updatedAt: now })
				.where(eq(dolActivity.id, open.id))
				.run();
			return;
		}
		recordDol(
			tx,
			{
				type: 'other',
				state: 'suggested',
				date: day,
				activity: reviewActivity(n, savedOn(tx, day, timeZone)),
				section: 'job_search',
				origin: 'review',
			},
			now,
		);
	});
}

/** They marked a day's review suggestion not applicable: no new one is made for that day. */
export function dismissReviewDay(db: Pick<Db, 'select' | 'insert'>, date: string): void {
	if (!dolOn(db)) return;
	db.insert(dolReviewDismissed).values({ date }).onConflictDoNothing().run();
}
