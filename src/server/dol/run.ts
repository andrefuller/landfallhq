import type { DolRun } from '../../shared/api.js';
import { dolWeeks, rangeWeeks } from '../analytics/weeks.js';
import type { Db } from '../db/client.js';
import { readSettings } from '../settings.js';
import { firstLoggedDate } from './first-logged.js';

const SHOWN = 7;

/** The last weeks of the search and how many met weeks end with this one, counted as Analytics counts. */
export function dolRun(db: Db, today: string): DolRun {
	const { dol } = readSettings(db);
	const weeks = dolWeeks(
		db,
		rangeWeeks('layoff', today, dol, firstLoggedDate(db)),
		today,
		dol.required,
	);
	let inARow = 0;
	for (let i = weeks.length - 1; i >= 0 && weeks[i]?.met; i--) inARow++;
	return {
		weeks: weeks.slice(-SHOWN).map(({ start, met, current }) => ({ start, met, current })),
		inARow,
	};
}
