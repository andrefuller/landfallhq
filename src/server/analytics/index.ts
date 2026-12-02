import {
	type AnalyticsRange,
	type AnalyticsResponse,
	FEW,
	FIT_LABELS,
	type Rate,
	SOURCE_LABELS,
	STAGE_LABELS,
	type Stage,
} from '../../shared/analytics.js';
import { addDays, daysBetween, todayIn } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { firstLoggedDate } from '../dol/first-logged.js';
import { readSettings } from '../settings.js';
import { type JobFact, jobFacts } from './jobs.js';
import { dolWeeks, rangeWeeks } from './weeks.js';

const percent = (part: number, whole: number) =>
	whole === 0 ? null : Math.round((part / whole) * 100);

const rateOf = (key: string, label: string, facts: JobFact[]): Rate => {
	const replied = facts.filter((f) => f.replyOn !== null).length;
	return {
		key,
		label,
		n: facts.length,
		replied,
		rate: percent(replied, facts.length),
		few: facts.length < FEW,
	};
};

/** A reply whose wait counts toward the median days. */
const hasKnownWait = (f: JobFact): f is JobFact & { startedOn: string; replyOn: string } =>
	f.waitKnown && f.startedOn !== null && f.replyOn !== null;

/** Median rounded to a whole number; the mean of the middle two for an even count. */
const median = (xs: number[]): number | null => {
	if (xs.length === 0) return null;
	const sorted = [...xs].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	const value = sorted.length % 2 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
	return Math.round(value ?? 0);
};

export function analyticsFor(db: Db, asked: AnalyticsRange, nowMs: number): AnalyticsResponse {
	const { dol } = readSettings(db);
	// "Since layoff" is a DOL idea: with tracking off it is answered as the last 8 weeks.
	const range = !dol.enabled && asked === 'layoff' ? '8w' : asked;
	const today = todayIn(dol.timeZone, new Date(nowMs));
	const firstLogged = firstLoggedDate(db);
	const weeks = dolWeeks(db, rangeWeeks(range, today, dol, firstLogged), today, dol.required);
	const from = weeks[0]?.start ?? today;
	const to = weeks[weeks.length - 1]?.end ?? today;

	const facts = jobFacts(db, dol.timeZone).filter(
		(f) => f.kind !== null && f.startedOn !== null && f.startedOn >= from && f.startedOn <= to,
	);
	const applied = facts.filter((f) => f.kind === 'applied');
	const recruiter = facts.filter((f) => f.kind === 'recruiter');
	const replied = applied.filter((f) => f.replyOn !== null);
	const waits = applied.filter(hasKnownWait).map((f) => daysBetween(f.startedOn, f.replyOn));

	for (const week of weeks) {
		const inWeek = applied.filter(
			(f) => f.startedOn !== null && f.startedOn >= week.start && f.startedOn <= week.end,
		);
		week.applications = inWeek.length;
		week.replies = inWeek.filter((f) => f.replyOn !== null).length;
	}

	const thisWeek = weeks[weeks.length - 1];
	let lastWeek = weeks[weeks.length - 2];
	if (!lastWeek && thisWeek)
		lastWeek = dolWeeks(
			db,
			[{ start: addDays(thisWeek.start, -7), end: addDays(thisWeek.start, -1) }],
			today,
			dol.required,
		)[0];

	const stageKeys: Stage['key'][] = ['started', 'screen', 'interviews', 'offer'];
	const funnel = stageKeys.map((key, index): Stage => {
		const at = facts.filter((f) => f.stage >= index);
		return {
			key,
			label: STAGE_LABELS[key],
			total: at.length,
			applied: at.filter((f) => f.kind === 'applied').length,
			recruiter: at.filter((f) => f.kind === 'recruiter').length,
		};
	});

	const groups = <K extends string>(labels: Record<K, string>, keyOf: (f: JobFact) => K) =>
		(Object.keys(labels) as K[])
			.map((key) =>
				rateOf(
					key,
					labels[key],
					applied.filter((f) => keyOf(f) === key),
				),
			)
			.filter((r) => r.n > 0);

	return {
		range,
		today,
		dolOn: dol.enabled,
		required: dol.required,
		layoffSet: dol.laidOffOn !== null,
		weeks,
		tiles: {
			activitiesThisWeek: thisWeek?.activities ?? 0,
			activitiesLastWeek: lastWeek?.activities ?? 0,
			applications: applied.length,
			replies: replied.length,
			rate: percent(replied.length, applied.length),
			medianDays: median(waits),
			medianFrom: waits.length,
			weeksMet: weeks.filter((w) => w.met).length,
			weeks: weeks.length,
		},
		funnel,
		bySource: groups(SOURCE_LABELS, (f) => f.source),
		byFit: groups(FIT_LABELS, (f) => f.fit),
		recruiter: { jobs: recruiter.length, screened: recruiter.filter((f) => f.stage >= 1).length },
		summary: null,
	};
}
