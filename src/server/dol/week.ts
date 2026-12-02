import { and, asc, between, eq } from 'drizzle-orm';
import type { DolRow, WeekSummary, Ws5Row } from '../../shared/api.js';
import { sectionOf, type Ws5Section, weekMet } from '../../shared/ws5.js';
import type { Db } from '../db/client.js';
import { dolActivity, dolWeek } from '../db/schema.js';

type DolWeekRow = typeof dolWeek.$inferSelect;

/** Logged rows dated from..to inclusive, by date then id. */
export const loggedBetween = (db: Db, from: string, to: string) =>
	db
		.select()
		.from(dolActivity)
		.where(and(eq(dolActivity.state, 'logged'), between(dolActivity.date, from, to)))
		.orderBy(asc(dolActivity.date), asc(dolActivity.id))
		.all();

const key = (employer: string) => employer.trim().toLowerCase();
const byDate = (a: DolRow, b: DolRow) => a.date.localeCompare(b.date) || a.id - b.id;

/** Distinct non-empty values (trimmed, compared case-insensitively), first spelling kept. */
const joinDistinct = (values: string[]) => {
	const seen = new Map<string, string>();
	for (const v of values.map((s) => s.trim()).filter(Boolean))
		if (!seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
	return [...seen.values()].join('; ');
};

const toWs5 = (r: DolRow): Ws5Row => ({
	section: sectionOf(r),
	date: r.date,
	position: r.position,
	employer: r.employer.trim(),
	employerAddress: r.employerAddress,
	personNameTitle: r.personNameTitle,
	method: r.method,
	contactInfo: r.contactInfo,
	result: r.result,
	activity: r.activity,
	choice: r.choice,
	testActivity: r.testActivity,
});

/** A merged row takes the strongest section among its parts: an interview outranks an application. */
const RANK: Partial<Record<Ws5Section, number>> = { interview: 2, application: 1, other: 0 };
const strongest = (sections: Ws5Section[]) =>
	sections.reduce((a, b) => ((RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a));

/** One row per repeated employer: earliest date, joined distinct values, latest result. */
const merge = (group: DolRow[]): Ws5Row => {
	const first = group[0] as DolRow;
	const last = group[group.length - 1] as DolRow;
	const join = (f: 'position' | 'employerAddress' | 'personNameTitle' | 'method' | 'contactInfo') =>
		joinDistinct(group.map((r) => r[f]));
	return {
		section: strongest(group.map(sectionOf)),
		date: first.date,
		position: join('position'),
		employer: first.employer.trim(),
		employerAddress: join('employerAddress'),
		personNameTitle: join('personNameTitle'),
		method: join('method'),
		contactInfo: join('contactInfo'),
		result: last.result,
		activity: '',
		choice: '',
		testActivity: '',
	};
};

/** WS5 view of a week. Only logged rows count (H2); suggestions are listed, never counted. */
export function summarizeWeek(
	rows: DolRow[],
	week: { start: string; end: string },
	required: number,
	{ collapse, worked }: WeekOptions,
): WeekSummary {
	const inWeek = rows.filter((r) => r.date >= week.start && r.date <= week.end).sort(byDate);
	const logged = inWeek.filter((r) => r.state === 'logged');
	const employer = logged.filter((r) => r.type === 'employer_contact');

	const groups = new Map<string, DolRow[]>();
	for (const r of employer) {
		const k = key(r.employer);
		groups.set(k, [...(groups.get(k) ?? []), r]);
	}
	const repeated = [...groups.entries()].filter(([k, g]) => k !== '' && g.length > 1);
	const repeats = repeated.map(([, g]) => ({
		employer: (g[0] as DolRow).employer.trim(),
		count: g.length,
	}));

	const merged = collapse ? new Map(repeated) : new Map<string, DolRow[]>();
	const emitted = new Set<string>();
	const ws5Rows: Ws5Row[] = [];
	for (const r of logged) {
		const g = r.type === 'employer_contact' ? merged.get(key(r.employer)) : undefined;
		if (!g) ws5Rows.push(toWs5(r));
		else if (!emitted.has(key(r.employer))) {
			emitted.add(key(r.employer));
			ws5Rows.push(merge(g));
		}
	}
	ws5Rows.sort((a, b) => a.date.localeCompare(b.date));

	const { met, sameDay } = weekMet(
		ws5Rows.map((r) => r.date),
		required,
		worked,
	);
	return {
		ws5Rows,
		// Work reported on the certification counts as one activity, with no row of its own.
		count: ws5Rows.length + (worked ? 1 : 0),
		reportedWork: worked,
		met,
		sameDay,
		repeats,
		suggested: inWeek.filter((r) => r.state === 'suggested'),
	};
}

/** A week's own settings: whether repeats collapse, and whether work was reported. */
export type WeekOptions = { collapse: boolean; worked: boolean };

/** The week's settings, saved under its Monday; a week never set has neither. */
export const weekOptionsOf = (db: Db, week: { start: string }): WeekOptions =>
	weekOptionsIn(dolWeekRows(db, week.start, week.start), week);

/** Every stored week setting for weeks starting between `from` and `to`. */
export const dolWeekRows = (db: Db, from: string, to: string): DolWeekRow[] =>
	db
		.select()
		.from(dolWeek)
		.where(between(dolWeek.weekStart, from, to))
		.orderBy(asc(dolWeek.weekStart))
		.all();

/** `weekOptionsOf` over rows already read (`dolWeekRows`), for many weeks at once. */
export const weekOptionsIn = (rows: DolWeekRow[], week: { start: string }): WeekOptions => {
	const row = rows.find((r) => r.weekStart === week.start);
	return { collapse: row?.collapseRepeats ?? false, worked: row?.reportedWork ?? false };
};
