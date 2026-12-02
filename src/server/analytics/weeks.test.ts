import { describe, expect, it } from 'vitest';
import { dolSettings } from '../../shared/api.js';
import { addDays } from '../../shared/dates.js';
import { dolWeek } from '../db/schema.js';
import { recordDol } from '../dol/record.js';
import { weekView } from '../routes/dol.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { dolWeeks, rangeWeeks } from './weeks.js';

const dol = (over: object = {}) => dolSettings.parse(over);
const starts = (w: { start: string }[]) => w.map((x) => x.start);
/** Seven-day weeks, each starting the day after the last one ends: no gap and no overlap. */
const expectContiguous = (w: { start: string; end: string }[]) => {
	for (const [i, x] of w.entries()) {
		expect(addDays(x.start, 6)).toBe(x.end);
		if (i > 0) expect(x.start).toBe(addDays(w[i - 1]?.end ?? '', 1));
	}
};
const NOW = Date.parse('2026-11-12T17:00:00Z');
const REQUIRED = dol().required;

describe('rangeWeeks', () => {
	it('4 and 8 weeks end with the current week, Monday starts', () => {
		expect(starts(rangeWeeks('4w', '2026-11-12', dol(), null))).toEqual([
			'2026-10-19',
			'2026-10-26',
			'2026-11-02',
			'2026-11-09',
		]);
		expect(rangeWeeks('8w', '2026-11-12', dol(), null)).toHaveLength(8);
	});

	it('since layoff starts at the laid-off week, else the first logged week, else this week', () => {
		const first = (d: object, logged: string | null) =>
			rangeWeeks('layoff', '2026-11-12', dol(d), logged);
		expect(first({ laidOffOn: '2026-09-02' }, null)[0]?.start).toBe('2026-08-31');
		expect(first({}, '2026-09-14')[0]?.start).toBe('2026-09-14');
		expect(first({}, null)).toHaveLength(1);
		expect(first({ laidOffOn: '2026-12-01' }, null)).toHaveLength(1);
		expectContiguous(first({ laidOffOn: '2026-09-02' }, null));
		expectContiguous(first({}, '2026-09-14'));
	});

	it('since layoff reaches back at most 104 weeks before this week', () => {
		const w = rangeWeeks('layoff', '2026-11-12', dol({ laidOffOn: '1990-01-01' }), null);
		expect(w).toHaveLength(105);
		expect(w[0]?.start).toBe('2024-11-11');
		expect(w.at(-1)?.start).toBe('2026-11-09');
		expectContiguous(w);
		expect(rangeWeeks('layoff', '2026-11-12', dol(), '1990-01-01')).toHaveLength(105);
	});

	it('across the clock change', () => {
		const w = rangeWeeks('8w', '2026-11-12', dol(), null);
		expect(w).toHaveLength(8);
		expect(w[0]?.start).toBe('2026-09-21');
		expect(w[7]?.start).toBe('2026-11-09');
		for (const x of w) expect(Date.parse(x.end) - Date.parse(x.start)).toBe(6 * 86_400_000);
	});
});

describe('dolWeeks', () => {
	const contact = (db: ReturnType<typeof tempDb>, employer: string, date: string) =>
		recordDol(
			db,
			{ type: 'employer_contact', state: 'logged', date, employer, origin: 'manual' },
			NOW,
		);
	const week = { start: '2026-11-02', end: '2026-11-08' };

	it('activities and met match the DOL page, collapse and other activities included', () => {
		const db = tempDb();
		enableDol(db);
		contact(db, 'Acme', '2026-11-02');
		contact(db, 'Acme', '2026-11-08');
		recordDol(
			db,
			{
				type: 'other',
				state: 'logged',
				date: '2026-11-04',
				activity: 'Workshop',
				origin: 'manual',
			},
			NOW,
		);
		db.insert(dolWeek).values({ weekStart: week.start, collapseRepeats: true }).run();
		const check = (activities: number, met: boolean) => {
			const [row] = dolWeeks(db, [week], '2026-11-12', REQUIRED);
			expect(row).toMatchObject({ activities, met, current: false, applications: 0, replies: 0 });
			const { summary } = weekView(db, week.start, NOW);
			expect(summary.count).toBe(activities);
			expect(summary.met).toBe(met);
		};
		check(2, false);
		contact(db, 'Beta', '2026-11-05');
		check(3, true);
	});

	it('each week finds its own settings as the DOL page does, from one read for all weeks', () => {
		const db = tempDb();
		enableDol(db);
		const weeks = rangeWeeks('8w', '2026-11-12', dol(), null);
		// Repeats in every week: a collapsed week counts 1, an expanded one 2.
		for (const w of weeks) {
			contact(db, 'Acme', w.start);
			contact(db, 'Acme', w.end);
		}
		// Reported work adds one, with no row.
		db.insert(dolWeek)
			.values([
				{ weekStart: '2026-09-21', collapseRepeats: true },
				{ weekStart: '2026-10-05', collapseRepeats: true },
				{ weekStart: '2026-10-12', collapseRepeats: false },
				{ weekStart: '2026-10-19', reportedWork: true },
				{ weekStart: '2026-11-09', collapseRepeats: true, reportedWork: true },
			])
			.run();
		const rows = dolWeeks(db, weeks, '2026-11-12', REQUIRED);
		expect(rows.map((r) => r.activities)).toEqual(
			weeks.map((w) => weekView(db, w.start, NOW).summary.count),
		);
		expect(rows.map((r) => r.activities)).toEqual([1, 2, 1, 2, 3, 2, 2, 2]);
	});

	it('met uses the requirement it is given', () => {
		const db = tempDb();
		enableDol(db);
		contact(db, 'Acme', '2026-11-02');
		contact(db, 'Beta', '2026-11-03');
		expect(dolWeeks(db, [week], '2026-11-12', 2)[0]?.met).toBe(true);
		expect(dolWeeks(db, [week], '2026-11-12', 3)[0]?.met).toBe(false);
	});

	it('suggested rows never count', () => {
		const db = tempDb();
		enableDol(db);
		recordDol(
			db,
			{ type: 'employer_contact', state: 'suggested', date: '2026-11-03', origin: 'manual' },
			NOW,
		);
		expect(dolWeeks(db, [week], '2026-11-12', REQUIRED)[0]?.activities).toBe(0);
	});

	it('marks the week containing today as current', () => {
		const db = tempDb();
		enableDol(db);
		const rows = dolWeeks(db, rangeWeeks('4w', '2026-11-12', dol(), null), '2026-11-12', REQUIRED);
		expect(rows.map((r) => r.current)).toEqual([false, false, false, true]);
	});
});
