import type { ReactNode } from 'react';
import type { OfferItem } from '../../../shared/api';
import {
	daysLeft,
	formatDollars,
	type LineKey,
	leader,
	nearestDeadline,
	offerMoney,
	vsBaseline,
	winners,
} from '../../../shared/offers';
import { shortDate } from '../../components/form';

/** What the table and the phone cards both take. `menu` is the ⋯ slot Task 6 fills. */
export type OfferColumnsProps = {
	current: OfferItem[];
	past: OfferItem[];
	baseline: OfferItem | null;
	today: string;
	menu: (o: OfferItem) => ReactNode;
	/** Just saved: its column (or card) flashes once. */
	pulsing?: (o: OfferItem) => boolean;
};

type Which = 'firstYear' | 'averageYear';

/** Columns in display order: the baseline, the current offers, then past ones. */
export const columnsOf = ({ current, past, baseline }: OfferColumnsProps): OfferItem[] => [
	...(baseline ? [baseline] : []),
	...current,
	...past,
];

const dash = '—';
const usd = (n: number | null) => (n == null ? dash : formatDollars(n));
/** The phone's short dollars: $225k, $8.4k, $1.2m (one decimal at most, no ".0"). */
export const shortDollars = (n: number): string => {
	const r = Math.round(n);
	const trim = (x: number) => x.toFixed(1).replace(/\.0$/, '');
	const sign = r < 0 ? '−' : '';
	// Thousands to one decimal; 999,950 rounds to 1000.0k, so it shows as $1m.
	const k = Math.round(Math.abs(r) / 100) / 10;
	if (k >= 1000) return `${sign}$${trim(Math.abs(r) / 1_000_000)}m`;
	if (Math.abs(r) >= 1000) return `${sign}$${trim(k)}k`;
	return formatDollars(r);
};
const sd = (n: number | null) => (n == null ? dash : shortDollars(n));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export type Line = {
	label: string;
	note?: string;
	/** Set when the better value is judged and shown green. */
	key?: LineKey;
	/** The phone's compact form; the table uses `text`. */
	short?: (o: OfferItem) => string;
	text: (o: OfferItem) => string;
};
export type Section = { title: string; lines: Line[] };

const pctAndDollars = (pct: number | null, base: number | null, dollars: number) =>
	pct == null ? dash : base == null ? `${pct}%` : `${pct}% · ${usd(dollars)}`;

export const SECTIONS: Section[] = [
	{
		title: 'Cash',
		lines: [
			{
				label: 'Base salary',
				key: 'base',
				short: (o) => sd(o.baseSalary),
				text: (o) => usd(o.baseSalary),
			},
			{
				label: 'Signing bonus',
				note: 'first year only',
				key: 'signing',
				short: (o) => sd(o.signingBonus),
				text: (o) => usd(o.signingBonus),
			},
			{
				label: 'Bonus target',
				key: 'bonus',
				short: (o) => (o.bonusTargetPct == null ? dash : `${o.bonusTargetPct}%`),
				text: (o) => pctAndDollars(o.bonusTargetPct, o.baseSalary, offerMoney(o).bonus),
			},
		],
	},
	{
		title: 'Equity',
		lines: [
			{
				label: 'Equity grant',
				key: 'equityGrant',
				short: (o) => sd(o.equityGrant),
				text: (o) =>
					o.equityGrant == null
						? dash
						: `${usd(o.equityGrant)} · ${plural(o.vestYears, 'year')}, ${o.cliffMonths}-month cliff`,
			},
			{
				label: 'Per year',
				key: 'equityPerYear',
				short: (o) => sd(o.equityGrant == null ? null : offerMoney(o).equityPerYear),
				text: (o) => usd(o.equityGrant == null ? null : offerMoney(o).equityPerYear),
			},
		],
	},
	{
		title: 'Benefits',
		lines: [
			{
				label: '401(k) match',
				key: 'match',
				short: (o) => (o.matchPct == null ? dash : `${o.matchPct}%`),
				text: (o) => pctAndDollars(o.matchPct, o.baseSalary, offerMoney(o).match),
			},
			{
				label: 'Health premium',
				note: 'you pay',
				key: 'health',
				short: (o) =>
					o.healthPremiumMonthly == null
						? dash
						: `−$${o.healthPremiumMonthly.toLocaleString('en-US')}/mo`,
				text: (o) =>
					o.healthPremiumMonthly == null
						? dash
						: `−$${o.healthPremiumMonthly.toLocaleString('en-US')}/mo · −${usd(offerMoney(o).healthYear)}`,
			},
		],
	},
	{
		title: 'Not counted in the totals',
		lines: [
			{
				label: 'PTO',
				key: 'pto',
				text: (o) => (o.ptoDays == null ? dash : plural(o.ptoDays, 'day')),
			},
			{
				label: 'Where',
				short: (o) => (o.workMode ? cap(o.workMode) : dash),
				text: (o) => [o.workMode && cap(o.workMode), o.workNote].filter(Boolean).join(', ') || dash,
			},
			{ label: 'Start date', text: (o) => (o.startDate ? shortDate(o.startDate) : dash) },
		],
	},
];

/** Who is green, who leads, the vs-baseline lines and the deadlines. Only current offers are judged. */
export function compare({ current, baseline, today }: OfferColumnsProps) {
	const entries = current.map((o) => ({ id: o.id, row: o }));
	const win = winners(entries);
	const lead = (which: Which) => {
		const l = leader(entries, which);
		// An exact tie has margin 0: nobody leads.
		return l && l.margin > 0 ? l : null;
	};
	const leaders = { firstYear: lead('firstYear'), averageYear: lead('averageYear') };
	const nearest = nearestDeadline(entries, today);
	const baseMoney = baseline ? offerMoney(baseline) : null;
	const year = Number(today.slice(0, 4));

	return {
		wins: (o: OfferItem, key?: LineKey) => key != null && win[key] === o.id,
		/** The leader's margin over the next, for the one offer that leads. */
		marginOf: (which: Which, o: OfferItem): number | null =>
			leaders[which]?.id === o.id ? leaders[which].margin : null,
		/** "+$42,300 vs Current job" for a current offer; null without a baseline or a total. */
		vsLine: (which: Which, o: OfferItem): string | null => {
			if (!baseline || !baseMoney || !current.includes(o)) return null;
			const total = offerMoney(o)[which];
			const base = baseMoney[which];
			// Whole dollars on each side first, as leader() does, so it matches the shown totals.
			const diff =
				total == null || base == null ? null : vsBaseline(Math.round(total), Math.round(base));
			return diff == null
				? null
				: `${diff > 0 ? '+' : ''}${formatDollars(diff)} vs ${baseline.label}`;
		},
		answerBy: (o: OfferItem): { text: string; warn: boolean } | null => {
			if (!o.answerBy) return null;
			const d = daysLeft(o.answerBy, today);
			const when = d < 0 ? 'Passed' : plural(d, 'day');
			return { text: `${shortDate(o.answerBy, year)} · ${when}`, warn: nearest === o.id };
		},
	};
}

export const columnName = (o: OfferItem) => o.job?.company ?? o.label ?? 'Baseline';
export const columnSub = (o: OfferItem) => o.job?.title ?? 'Baseline';

export const totalText = (o: OfferItem, which: Which) => {
	const v = offerMoney(o)[which];
	return v == null ? 'Add the base salary' : formatDollars(v);
};

export const TOTALS: { which: Which; label: string }[] = [
	{ which: 'firstYear', label: 'First year' },
	{ which: 'averageYear', label: 'Average year' },
];

export const hasNotes = (cols: OfferItem[]) => cols.some((o) => o.notes);
