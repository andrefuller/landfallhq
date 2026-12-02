// "Things to weigh" (spec §7): the AI points out gaps, trade-offs and timing between offers.
// It never recommends, and every number it states must be one they entered or the code worked out.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { OfferItem } from '../../shared/api.js';
import { daysBetween } from '../../shared/dates.js';
import { daysLeft, formatDollars, offerMoney } from '../../shared/offers.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { asciiDigits, type FoundNumber, numbersIn } from '../tailor/numbers.js';

export const weighSchema = z.object({
	points: z
		.array(z.object({ text: z.string().min(1).max(300), offerIds: z.array(z.number().int()) }))
		.max(8),
});

export const SYSTEM = `You compare job offers for the person who received them. Point out gaps (blank fields), trade-offs and timing between the offers below, in short plain sentences. Use only the numbers given. Never recommend, rank or say which offer is better overall. Never estimate a number that isn't given.\n\n${UNTRUSTED_RULE}`;

export const RECOMMEND_WORDS = [
	'recommend',
	'should',
	'should take',
	'should accept',
	'better offer',
	'stronger offer',
	'weaker offer',
	'overall',
	'lean toward',
	'prefer',
	'the winner',
	'clear winner',
	'go with',
	'go for',
	'choose',
	'chose',
	'choosing',
	'pick',
	'picks',
	'best choice',
];

// Words that also match their forms. The cheap backstop errs toward dropping.
const FORMS: Record<string, string> = {
	recommend: 'recommend(?:s|ed|ing|ations?)?',
	prefer: 'prefer(?:s|red|ring|able|ence)?',
};

// Whole words or phrases, any case, any spacing.
export const RECOMMEND = new RegExp(
	`(?<![\\p{L}\\p{N}])(?:${RECOMMEND_WORDS.map((w) => FORMS[w] ?? w.replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`,
	'iu',
);

// Ranking across lines. "Wins", "ahead" and "leads" on one line are a trade-off and stay;
// on every line, on total pay or across the board they rank the offers.
const SPREAD = String.raw`(?:every|all|most|each|total|overall|balance|the\s+whole)`;
const RANKING = new RegExp(
	[
		String.raw`\b(?:wins?|winning|ahead|leads?|leading)\s+(?:on|in|across)\s+${SPREAD}\b`,
		String.raw`\bcomes?\s+out\s+(?:ahead|on\s+top|in\s+front)\b`,
		String.raw`\bwins?\s+out\b`,
		String.raw`\bacross\s+the\s+board\b`,
		String.raw`\bon\s+(?:all|every)\s+fronts?\b`,
		String.raw`\bon\s+balance\b`,
		String.raw`\ball\s+things\s+considered\b`,
	].join('|'),
	'i',
);

// "401(k)" and "401k" name a plan, not a number of dollars ("$401k" still is one).
export const PLAN_NAME = /(?<![\p{L}\p{N}$])401\s*\(?k\)?(?![\p{L}\p{N}])/giu;

const SCALE: Record<string, number> = {
	k: 1e3,
	thousand: 1e3,
	m: 1e6,
	million: 1e6,
	b: 1e9,
	bn: 1e9,
	billion: 1e9,
};
/**
 * How far a written number may sit from a given one: $1 for a full number ("$200,000"), half its
 * last digit for a rounded one ("$33k" ±500, "$1.2M" ±50,000).
 */
function slack(raw: string): number {
	const m = /\d(?:\.(\d+))?\s*(k|m|bn|b|thousand|million|billion)(?!\p{L})/iu.exec(raw);
	const scale = m ? SCALE[(m[2] as string).toLowerCase()] : undefined;
	return scale ? (scale * 10 ** -(m?.[1]?.length ?? 0)) / 2 : 1;
}
const near = (n: FoundNumber) => (a: number) => Math.abs(n.value - a) <= slack(n.raw);
const same = (n: FoundNumber) => (a: number) => n.value === a;

/**
 * False when the point recommends, or states a number that isn't given or worked out.
 * `plain` numbers (date parts, days left, day and week gaps) only match a bare number: not a
 * percent, not a dollar amount.
 * `counts` (percents, days, years, months) match a bare number or a percent, never a dollar amount.
 * `exact` (analytics): a number must equal a given one, with no tolerance and no free pass for 0 to 10.
 */
export function keepPoint(
	text: string,
	allowed: number[],
	plain: number[] = [],
	counts: number[] = [],
	opts: { exact?: boolean } = {},
): boolean {
	const match = opts.exact ? same : near;
	if (RECOMMEND.test(text)) return false;
	// Ranking is about offers; the analytics summary (`exact`) has its own advice filter.
	if (!opts.exact && RANKING.test(text)) return false;
	return numbersIn(asciiDigits(text).replace(PLAN_NAME, (m) => ' '.repeat(m.length))).every((n) => {
		if (Number.isNaN(n.value)) return false;
		const bare = !n.percent && !/^[$€£]/.test(n.raw);
		if (!opts.exact && bare && Number.isInteger(n.value) && n.value >= 0 && n.value <= 10)
			return true;
		return (
			allowed.some(match(n)) ||
			(bare && plain.some(match(n))) ||
			(!/^[$€£]/.test(n.raw) && counts.some(match(n)))
		);
	});
}

/** Not dollars: percents, days, years and months. */
const COUNT_FIELDS = ['bonusTargetPct', 'vestYears', 'cliffMonths', 'matchPct', 'ptoDays'] as const;
const MONEY_FIELDS = [
	'baseSalary',
	'signingBonus',
	'equityGrant',
	'matchCap',
	'healthPremiumMonthly',
] as const;

/** Each money line of an offer, by key, so differences are only taken like for like. */
const moneyLines = (o: OfferItem): Record<string, number | null> => ({
	...Object.fromEntries(MONEY_FIELDS.map((f) => [f, o[f]])),
	...offerMoney(o),
});

/** |a − b| for every pair. */
const gaps = (xs: number[]): number[] =>
	xs.flatMap((a, i) => xs.slice(i + 1).map((b) => Math.abs(a - b)));

const blank = '(blank)';
const dollars = (n: number | null) => (n == null ? blank : formatDollars(n));
const plain = (v: number | string | null, unit = '') => (v == null ? blank : `${v}${unit}`);

function block(o: OfferItem, heading: string): string {
	const m = offerMoney(o);
	const lines = [
		heading,
		`Base salary: ${dollars(o.baseSalary)}`,
		`Signing bonus: ${dollars(o.signingBonus)}`,
		`Bonus target: ${plain(o.bonusTargetPct, '% of base')}`,
		`Equity grant (total): ${dollars(o.equityGrant)}`,
		`Vesting: ${o.vestYears} years, cliff ${o.cliffMonths} months`,
		`401(k) match: ${plain(o.matchPct, '% of base')}, cap ${dollars(o.matchCap)}`,
		`Health premium per month: ${dollars(o.healthPremiumMonthly)}`,
		`Paid time off: ${plain(o.ptoDays, ' days')}`,
		`Work mode: ${o.workMode ?? blank}`,
		`Work note: ${o.workNote ? untrusted('work_note', o.workNote) : blank}`,
		`Start date: ${plain(o.startDate)}`,
		`Answer by: ${plain(o.answerBy)}`,
		`Worked out per year: bonus ${dollars(m.bonus)}, equity ${dollars(m.equityPerYear)}, first-year equity ${dollars(m.firstYearEquity)}, 401(k) match ${dollars(m.match)}, health premiums ${dollars(m.healthYear)}`,
		`First-year total: ${dollars(m.firstYear)}`,
		`Average-year total: ${dollars(m.averageYear)}`,
		`Notes: ${o.notes ? untrusted('offer_notes', o.notes) : blank}`,
	];
	return lines.join('\n');
}

const dateParts = (d: string) => d.split('-').map(Number);
const dayGap = (a: string, b: string) => {
	const days = Math.abs(daysBetween(a, b));
	return [days, days / 7];
};
const dated = (xs: (string | null)[]) => xs.filter((d): d is string => Boolean(d));

/**
 * The prompt; the numbers a point may state (`allowed`), plus date parts that may only appear
 * as bare numbers (`plain`); and a hash of the inputs for staleness.
 */
export function weighInputs(
	current: OfferItem[],
	baseline: OfferItem | null,
	today: string,
): { prompt: string; allowed: number[]; plain: number[]; counts: number[]; hash: string } {
	const all = baseline ? [...current, baseline] : current;
	const allowed: number[] = [];
	const plain: number[] = [];
	const counts: number[] = [];
	for (const o of all) {
		for (const f of MONEY_FIELDS) if (o[f] != null) allowed.push(o[f]);
		for (const f of COUNT_FIELDS) if (o[f] != null) counts.push(o[f]);
		for (const d of dated([o.startDate, o.answerBy])) plain.push(...dateParts(d));
		if (o.answerBy) plain.push(daysLeft(o.answerBy, today));
	}
	// Money: every value, and differences only between the same line of two offers (or the baseline).
	const lines = all.map(moneyLines);
	for (const key of Object.keys(lines[0] ?? {})) {
		const xs = lines.map((l) => l[key]).filter((v): v is number => v != null);
		allowed.push(...xs, ...gaps(xs));
	}
	// Days off: the gap between two offers' PTO, like for like.
	counts.push(...gaps(all.map((o) => o.ptoDays).filter((v): v is number => v != null)));
	// Timing: gaps between start dates, between answer-by dates, and from answering to starting.
	// Days and weeks are bare numbers only, so a gap of 28 days never backs "$28 more".
	const pairs = (ds: string[]) =>
		ds.flatMap((a, i) => ds.slice(i + 1).flatMap((b) => dayGap(a, b)));
	plain.push(...pairs(dated(current.map((o) => o.startDate))));
	plain.push(...pairs(dated(current.map((o) => o.answerBy))));
	for (const o of current)
		if (o.answerBy && o.startDate) plain.push(...dayGap(o.answerBy, o.startDate));

	const parts = current.map((o) =>
		block(
			o,
			`Offer id ${o.id}: ${untrusted('job', `Company: ${o.job?.company ?? ''}\nTitle: ${o.job?.title ?? ''}`)}`,
		),
	);
	if (baseline)
		parts.push(
			block(
				baseline,
				`Baseline (not an offer): ${untrusted('baseline_label', baseline.label ?? '')}`,
			),
		);
	parts.push(
		'Return up to 8 points. In each point, list the ids of the offers it is about in offerIds.',
	);
	const prompt = parts.join('\n\n');
	return {
		prompt,
		allowed: [...new Set(allowed.map(Math.abs))],
		plain: [...new Set(plain)],
		counts: [...new Set(counts.map(Math.abs))],
		hash: createHash('sha256').update(prompt).digest('hex'),
	};
}
