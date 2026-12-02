import { describe, expect, it } from 'vitest';
import { addDays } from '../../shared/dates.js';
import { dolWeeks, rangeWeeks } from '../analytics/weeks.js';
import { setting } from '../db/schema.js';
import { readSettings } from '../settings.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { recordDol } from './record.js';
import { dolRun } from './run.js';

const TODAY = '2026-11-12';
const THIS_WEEK = '2026-11-09';
const NOW = Date.parse('2026-11-12T17:00:00Z');
type TestDb = ReturnType<typeof tempDb>;

/** Logs `n` distinct employer contacts in the week `ago` weeks before this one. */
const log = (db: TestDb, ago: number, n: number) => {
	for (let i = 0; i < n; i++)
		recordDol(
			db,
			{
				type: 'employer_contact',
				state: 'logged',
				date: addDays(THIS_WEEK, -7 * ago + i),
				employer: `E${ago}-${i}`,
				origin: 'manual',
			},
			NOW,
		);
};
/** Weeks `ago` weeks back, oldest first, met where the flag says so. */
const pattern = (db: TestDb, flags: boolean[]) =>
	flags.forEach((met, i) => {
		if (met) log(db, flags.length - 1 - i, 3);
		else if (i === 0) log(db, flags.length - 1, 1); // anchors the search start
	});
const layoff = (db: TestDb, laidOffOn: string) =>
	db
		.insert(setting)
		.values({
			key: 'dol',
			value: JSON.stringify({ ...readSettings(db).dol, laidOffOn }),
			updatedAt: NOW,
		})
		.onConflictDoUpdate({
			target: setting.key,
			set: { value: JSON.stringify({ ...readSettings(db).dol, laidOffOn }) },
		})
		.run();

describe('dolRun', () => {
	it('counts weeks in a row back from the current week', () => {
		const db = tempDb();
		enableDol(db);
		pattern(db, [true, true, false, true, true, true]);
		const run = dolRun(db, TODAY);
		expect(run.weeks.map((w) => w.met)).toEqual([true, true, false, true, true, true]);
		expect(run.weeks.at(-1)).toMatchObject({ start: THIS_WEEK, current: true });
		expect(run.weeks.slice(0, -1).every((w) => !w.current)).toBe(true);
		expect(run.inARow).toBe(3);
	});

	it('is 0 when the current week is not met', () => {
		const db = tempDb();
		enableDol(db);
		pattern(db, [true, true, true, false]);
		const run = dolRun(db, TODAY);
		expect(run.weeks).toHaveLength(4);
		expect(run.inARow).toBe(0);
	});

	it('leaves out weeks before the search start', () => {
		const db = tempDb();
		enableDol(db);
		log(db, 5, 3);
		log(db, 3, 3);
		layoff(db, addDays(THIS_WEEK, -14));
		const run = dolRun(db, TODAY);
		expect(run.weeks.map((w) => w.start)).toEqual([
			addDays(THIS_WEEK, -14),
			addDays(THIS_WEEK, -7),
			THIS_WEEK,
		]);
	});

	it('shows 7 weeks but counts the whole run', () => {
		const db = tempDb();
		enableDol(db);
		pattern(db, Array(10).fill(true));
		const run = dolRun(db, TODAY);
		expect(run.weeks).toHaveLength(7);
		expect(run.inARow).toBe(10);
	});

	it('met flags agree with dolWeeks', () => {
		const db = tempDb();
		enableDol(db);
		pattern(db, [true, false, true, false, false, true, true]);
		const { dol } = readSettings(db);
		const all = dolWeeks(db, rangeWeeks('layoff', TODAY, dol, '2026-09-28'), TODAY, dol.required);
		expect(dolRun(db, TODAY).weeks.map((w) => w.met)).toEqual(all.slice(-7).map((w) => w.met));
	});
});
