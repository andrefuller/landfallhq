// Offer arithmetic (spec §4). Pure: shared by the Offers page and the server's AI number check.
import type { OfferRow } from './api.js';
import { daysBetween } from './dates.js';

export type OfferMoney = {
	base: number | null;
	signing: number;
	bonus: number;
	equityPerYear: number;
	firstYearEquity: number;
	match: number;
	healthYear: number;
	firstYear: number | null;
	averageYear: number | null;
};

/** Values are unrounded; round only for display. Blanks count as 0. */
export const offerMoney = (o: OfferRow): OfferMoney => {
	const base = o.baseSalary;
	const b = base ?? 0;
	const signing = o.signingBonus ?? 0;
	const bonus = (b * (o.bonusTargetPct ?? 0)) / 100;
	const equityPerYear = o.vestYears > 0 ? (o.equityGrant ?? 0) / o.vestYears : 0;
	const firstYearEquity = o.cliffMonths > 12 ? 0 : equityPerYear;
	const uncapped = (b * (o.matchPct ?? 0)) / 100;
	const match = o.matchCap != null ? Math.min(uncapped, o.matchCap) : uncapped;
	const healthYear = 12 * (o.healthPremiumMonthly ?? 0);
	const common = bonus + match - healthYear;
	return {
		base,
		signing,
		bonus,
		equityPerYear,
		firstYearEquity,
		match,
		healthYear,
		firstYear: base == null ? null : b + signing + firstYearEquity + common,
		averageYear: base == null ? null : b + equityPerYear + common,
	};
};

export type LineKey =
	| 'base'
	| 'signing'
	| 'bonus'
	| 'equityGrant'
	| 'equityPerYear'
	| 'match'
	| 'health'
	| 'pto'
	| 'firstYear'
	| 'averageYear';

type Entry = { id: number; row: OfferRow };

const LINES: LineKey[] = [
	'base',
	'signing',
	'bonus',
	'equityGrant',
	'equityPerYear',
	'match',
	'health',
	'pto',
	'firstYear',
	'averageYear',
];

/** A line's value for one offer, or null when the field is blank ("no value", not 0). */
export const lineValue = (o: OfferRow, line: LineKey): number | null => {
	const m = offerMoney(o);
	switch (line) {
		case 'base':
			return o.baseSalary;
		case 'signing':
			return o.signingBonus;
		case 'bonus':
			return o.bonusTargetPct == null || o.baseSalary == null ? null : m.bonus;
		case 'equityGrant':
			return o.equityGrant;
		case 'equityPerYear':
			return o.equityGrant == null ? null : m.equityPerYear;
		case 'match':
			return o.matchPct == null || o.baseSalary == null ? null : m.match;
		case 'health':
			return o.healthPremiumMonthly == null ? null : m.healthYear;
		case 'pto':
			return o.ptoDays;
		case 'firstYear':
			return m.firstYear;
		case 'averageYear':
			return m.averageYear;
	}
};

/** Compare what is shown: whole dollars (or days), so float noise never decides a winner. */
const whole = (n: number): number => Math.round(n);

/** The id of the strictly best offer per line (lower health wins); null on a tie or under two values. */
export const winners = (offers: Entry[]): Record<LineKey, number | null> => {
	const out = {} as Record<LineKey, number | null>;
	for (const line of LINES) {
		out[line] = null;
		const vals = offers.flatMap((e) => {
			const v = lineValue(e.row, line);
			return v == null ? [] : [{ id: e.id, v: line === 'health' ? -whole(v) : whole(v) }];
		});
		vals.sort((a, b) => b.v - a.v);
		const [first, second] = vals;
		if (first && second && first.v !== second.v) out[line] = first.id;
	}
	return out;
};

/** The best total and its lead over the next; null under two totals. */
export const leader = (
	offers: Entry[],
	which: 'firstYear' | 'averageYear',
): { id: number; margin: number } | null => {
	const totals = offers
		.flatMap((e) => {
			const v = offerMoney(e.row)[which];
			return v == null ? [] : [{ id: e.id, v: whole(v) }];
		})
		.sort((a, b) => b.v - a.v);
	const [first, second] = totals;
	if (!first || !second) return null;
	return { id: first.id, margin: first.v - second.v };
};

/** Calendar days from today to the deadline; negative once passed. */
export const daysLeft = (answerBy: string, today: string): number => daysBetween(today, answerBy);

/** The id with the smallest non-negative days left. */
export const nearestDeadline = (offers: Entry[], today: string): number | null => {
	let best: { id: number; d: number } | null = null;
	for (const e of offers) {
		if (!e.row.answerBy) continue;
		const d = daysLeft(e.row.answerBy, today);
		if (d >= 0 && (best == null || d < best.d)) best = { id: e.id, d };
	}
	return best?.id ?? null;
};

export const vsBaseline = (total: number | null, baseline: number | null): number | null =>
	total == null || baseline == null ? null : total - baseline;

export const formatDollars = (n: number): string => {
	const r = Math.round(Math.abs(n));
	return `${n < 0 && r !== 0 ? '−' : ''}$${r.toLocaleString('en-US')}`;
};
