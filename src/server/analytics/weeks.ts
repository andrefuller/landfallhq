import type { z } from 'zod';
import type { AnalyticsRange, WeekRow } from '../../shared/analytics.js';
import type { dolSettings } from '../../shared/api.js';
import { addDays, weekOf } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { dolWeekRows, loggedBetween, summarizeWeek, weekOptionsIn } from '../dol/week.js';

type DolSettings = z.infer<typeof dolSettings>;
type Week = { start: string; end: string };

/** "Since layoff" starts no earlier than this many weeks before the current week. */
const MAX_BACK = 104;

/** Weeks oldest first, ending with the week containing `today`. */
export function rangeWeeks(
	range: AnalyticsRange,
	today: string,
	dol: DolSettings,
	firstLogged: string | null,
): Week[] {
	const last = weekOf(today);
	let from = last.start;
	if (range === 'layoff') {
		const since = dol.laidOffOn ?? firstLogged ?? today;
		from = weekOf(since > today ? today : since).start;
		// A typo like 1990 can't make thousands of weeks: two years back at most.
		const earliest = addDays(last.start, -7 * MAX_BACK);
		if (from < earliest) from = earliest;
	} else from = addDays(last.start, -7 * (range === '4w' ? 3 : 7));
	const weeks: Week[] = [];
	for (let start = from; start <= last.start; start = addDays(start, 7))
		weeks.push({ start, end: addDays(start, 6) });
	return weeks;
}

/**
 * Each week's DOL total and met flag, counted exactly as the DOL page counts them. `required` is
 * the weekly requirement from the settings the caller already read.
 */
export function dolWeeks(db: Db, weeks: Week[], today: string, required: number): WeekRow[] {
	const first = weeks[0];
	const last = weeks[weeks.length - 1];
	if (!first || !last) return [];
	const rows = loggedBetween(db, first.start, last.end);
	// Every week's collapse setting in one read, not one query per week.
	const settings = dolWeekRows(db, first.start, last.start);
	return weeks.map((week) => {
		const { count, met } = summarizeWeek(rows, week, required, weekOptionsIn(settings, week));
		return {
			...week,
			current: today >= week.start && today <= week.end,
			activities: count,
			met,
			applications: 0,
			replies: 0,
		};
	});
}
