// Plain-date math on YYYY-MM-DD strings. Uses Date.UTC only, never local time.

const DAY_MS = 86_400_000;

const toUtc = (date: string) => {
	return Date.UTC(
		Number(date.slice(0, 4)),
		Number(date.slice(5, 7)) - 1,
		Number(date.slice(8, 10)),
	);
};

const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (date: string, n: number): string => fromUtc(toUtc(date) + n * DAY_MS);

/** Whole days from a to b (negative when b is before a). */
export const daysBetween = (a: string, b: string): number =>
	Math.round((toUtc(b) - toUtc(a)) / DAY_MS);

const zones = new Set<string>(Intl.supportedValuesOf('timeZone'));

/** True for real IANA zone names (and UTC); rejects offsets like '+01:00'. */
export const isTimeZone = (timeZone: string): boolean => zones.has(timeZone) || timeZone === 'UTC';

export const dateIn = (iso: string, timeZone: string): string =>
	new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(iso));

export const todayIn = (timeZone: string, now = new Date()): string =>
	dateIn(now.toISOString(), timeZone);

/**
 * The inclusive Monday–Sunday week containing `date`: NY DOL's certification week, which every
 * week in the app follows.
 */
export const weekOf = (date: string): { start: string; end: string } => {
	const dow = new Date(toUtc(date)).getUTCDay();
	const start = addDays(date, -((dow + 6) % 7));
	return { start, end: addDays(start, 6) };
};

export type DeadlineState = 'ok' | 'due_soon' | 'last_day' | 'missed';

export const deadlineState = (
	today: string,
	week: { start: string; end: string },
	met: boolean,
): DeadlineState => {
	if (met) return 'ok';
	const left = daysBetween(today, week.end);
	if (left < 0) return 'missed';
	if (left === 0) return 'last_day';
	return left <= 2 ? 'due_soon' : 'ok';
};

/** The zone's UTC offset (ms) at an instant. */
const offsetAt = (ms: number, timeZone: string): number => {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
	}).formatToParts(new Date(ms));
	const n = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((x) => x.type === type)?.value);
	const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
	return wall - Math.floor(ms / 1000) * 1000;
};

/**
 * The UTC ISO string for a local wall time (`HH:MM`) in a zone. A time skipped by daylight
 * saving moves forward by the gap; a repeated time takes the first occurrence.
 */
export const zonedIso = (date: string, time: string, timeZone: string): string => {
	const wall = toUtc(date) + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))) * 60_000;
	// Offsets a day either side: the only two a wall time can have.
	const before = offsetAt(wall - DAY_MS, timeZone);
	const after = offsetAt(wall + DAY_MS, timeZone);
	const valid = [wall - before, wall - after].filter((t) => wall - offsetAt(t, timeZone) === t);
	return new Date(valid.length ? Math.min(...valid) : wall - before).toISOString();
};

/** A letter's date line, like `November 9, 2026`, in the zone. */
export const letterDate = (ms: number, timeZone: string): string =>
	new Intl.DateTimeFormat('en-US', {
		timeZone,
		year: 'numeric',
		month: 'long',
		day: 'numeric',
	}).format(new Date(ms));
