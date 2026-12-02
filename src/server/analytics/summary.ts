// "This week in words" (spec §6): the AI describes the page's numbers. It never advises, and
// every number it states is checked in code. The prompt holds numbers and fixed labels only.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type {
	AnalyticsRange,
	AnalyticsResponse,
	FIT_LABELS,
	Rate,
} from '../../shared/analytics.js';
import { keepPoint } from '../offers/weigh.js';

export const summarySchema = z.object({
	paragraphs: z.array(z.string().min(1).max(600)).min(1).max(3),
});

export const SUMMARY_SYSTEM = `You describe one person's job-search numbers for the week in two or three short plain paragraphs. Use only the numbers given. Describe; never advise, suggest, encourage or predict. Never compare a group marked "few to compare".`;

/** A summary written while DOL was off is stored apart: the one written with DOL on mentions it. */
export const summaryKey = (range: AnalyticsRange, weekStart: string, dolOn = true) =>
	`${range}:${weekStart}${dolOn ? '' : ':nodol'}`;

/** The bounds a fit-score band's label names ("80–100", "Under 60"): bare numbers, not counts. */
const BAND_BOUNDS: Record<keyof typeof FIT_LABELS, number[]> = {
	high: [80, 100],
	mid: [60, 79],
	low: [60],
	none: [],
};

const val = (n: number | null, unit = '') => (n === null ? 'none' : `${n}${unit}`);

const rateLine = (heading: string, r: Rate) =>
	`${heading} ${r.label}: n ${r.n}, replied ${r.replied}, response rate ${val(r.rate, '%')}${r.few ? ', few to compare' : ''}`;

export function summaryInputs(a: AnalyticsResponse): {
	prompt: string;
	counts: number[];
	plain: number[];
	hash: string;
} {
	const t = a.tiles;
	const counts: number[] = [
		t.applications,
		t.replies,
		t.medianFrom,
		a.recruiter.jobs,
		a.recruiter.screened,
	];
	// DOL numbers are left out while tracking is off, so the summary never mentions them.
	if (a.dolOn)
		counts.push(
			t.activitiesThisWeek,
			t.activitiesLastWeek,
			Math.abs(t.activitiesThisWeek - t.activitiesLastWeek),
			t.weeksMet,
			t.weeks,
			a.required,
		);
	for (const n of [t.rate, t.medianDays]) if (n !== null) counts.push(n);
	const plain: number[] = a.byFit.flatMap(
		(r) => BAND_BOUNDS[r.key as keyof typeof FIT_LABELS] ?? [],
	);

	const lines = [
		`Range: ${a.range}`,
		...(a.dolOn
			? [
					`DOL activities this week: ${t.activitiesThisWeek}`,
					`DOL activities last week: ${t.activitiesLastWeek}`,
				]
			: []),
		`Applications in range: ${t.applications}`,
		`Replies in range: ${t.replies}`,
		`Response rate: ${val(t.rate, '%')}`,
		`Median days to first reply: ${val(t.medianDays)}${t.medianDays === null ? '' : ` (from ${t.medianFrom} replies)`}`,
		...(a.dolOn
			? [
					`DOL weeks met: ${t.weeksMet} of ${t.weeks}`,
					`DOL requirement: ${a.required} activities per week`,
				]
			: []),
		'',
		...a.weeks.map((w) => {
			plain.push(...w.start.split('-').map(Number));
			if (!a.dolOn) return `Week of ${w.start}${w.current ? ' (so far)' : ''}`;
			counts.push(w.activities);
			return `Week of ${w.start}${w.current ? ' (so far)' : ''}: ${w.activities} DOL activities, DOL ${w.met ? 'met' : 'not met'}`;
		}),
		'',
		...a.funnel.map((s) => {
			counts.push(s.total, s.applied, s.recruiter);
			return `Reached ${s.label}: ${s.total} jobs (${s.applied} applied, ${s.recruiter} recruiter reached out)`;
		}),
		'',
		...a.bySource.map((r) => rateLine('Source', r)),
		...a.byFit.map((r) => rateLine('Fit score', r)),
		`Recruiter reached out: ${a.recruiter.jobs} jobs, ${a.recruiter.screened} reached a screen`,
		'',
		'Write two or three short paragraphs.',
	];
	for (const r of [...a.bySource, ...a.byFit]) {
		counts.push(r.n, r.replied);
		if (r.rate !== null) counts.push(r.rate);
	}
	const prompt = lines.join('\n');
	return {
		prompt,
		counts: [...new Set(counts)],
		plain: [...new Set(plain)],
		hash: createHash('sha256').update(prompt).digest('hex'),
	};
}

// Advice, encouragement and prediction; keepPoint's own list is aimed at offers.
const ADVICE =
	/(?<![\p{L}\p{N}])(?:consider|try|keep\s+it\s+up|keep\s+going|aim|focus\s+on|likely|expect|next\s+week)(?![\p{L}\p{N}])/iu;

/** Keeps a paragraph that states only the given numbers, exactly, and doesn't advise or predict. */
export const keepParagraph = (text: string, counts: number[], plain: number[]) =>
	!ADVICE.test(text) && keepPoint(text, [], plain, counts, { exact: true });
