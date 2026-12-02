import type { DolRow } from '../../shared/api.js';
import { sectionOf } from '../../shared/ws5.js';

/** WS5 columns in form order, then the record's own fields. Never identity numbers. */
export const CSV_HEADER = [
	'date',
	'position_applied_for',
	'employer',
	'employer_address',
	'person_contacted_name_title',
	'method_of_contact',
	'contact_information',
	'result',
	'type',
	'ws5_section',
	'activity',
	'choice',
	'test_activity',
	'origin',
	'logged_at',
] as const;

/** Starts each CSV file, so Excel reads it as UTF-8 and doesn't garble names like José. */
export const BOM = '\uFEFF';

/**
 * RFC 4180 cell. A ' goes in front of anything a spreadsheet might run as a formula: = + - @
 * (also after leading spaces, which spreadsheets may skip), or a leading tab, CR or LF.
 */
export const cell = (value: unknown) => {
	let s = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
	if (/^(?:\s*[=+\-@]|[\t\r\n])/.test(s)) s = `'${s}`;
	return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** An instant as local time with its offset in the zone, like `2026-11-17T21:00:00-05:00`. */
const localIso = (ms: number, timeZone: string): string => {
	const p = Object.fromEntries(
		new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			timeZoneName: 'longOffset',
		})
			.formatToParts(new Date(ms))
			.map((x) => [x.type, x.value]),
	);
	// longOffset is "GMT-05:00", or plain "GMT" at UTC.
	const offset = p.timeZoneName?.slice(3) || '+00:00';
	return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`;
};

/**
 * Full-text log of DOL rows (no truncation), BOM first, CRLF line endings. `logged_at` is local time in the
 * DOL time zone with its offset, so it reads the same day as the date column.
 */
export function toCsv(rows: DolRow[], timeZone: string): string {
	const lines = rows.map((r) =>
		[
			r.date,
			r.position,
			r.employer,
			r.employerAddress,
			r.personNameTitle,
			r.method,
			r.contactInfo,
			r.result,
			r.type,
			sectionOf(r),
			r.activity,
			r.choice,
			r.testActivity,
			r.origin,
			r.loggedAt === null ? '' : localIso(r.loggedAt, timeZone),
		]
			.map(cell)
			.join(','),
	);
	return BOM + [CSV_HEADER.join(','), ...lines].map((l) => `${l}\r\n`).join('');
}
