import type { FitBreakdown } from '../../../shared/api';

export type Scored = FitBreakdown['requirements'][number];
export type Kind = Scored['kind'];

/** One line of the job's requirements: a must-have or nice-to-have, and how it scored. */
export type RequirementRow = {
	kind: Kind;
	text: string;
	/** Its place in the job's list, for Remove; null for one only the scoring found. */
	index: number | null;
	/** How it scored; undefined when it hasn't been (added since, or never scored). */
	scored?: Scored;
};

const norm = (s: string) =>
	s
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.replace(/[\s.;:,]+$/, '')
		.trim();

/**
 * The job's own lists, each line with the score it got, then whatever the scoring found that the
 * lists don't hold (it reads the description too, and may word a line its own way).
 */
export function requirementRows(
	lists: { mustHaves: string[]; niceToHaves: string[] },
	breakdown: FitBreakdown | null,
): RequirementRow[] {
	const left = [...(breakdown?.requirements ?? [])];
	const take = (kind: Kind, text: string) => {
		const key = norm(text);
		const sameKind = left.findIndex((r) => r.kind === kind && norm(r.text) === key);
		const at = sameKind >= 0 ? sameKind : left.findIndex((r) => norm(r.text) === key);
		return at >= 0 ? left.splice(at, 1)[0] : undefined;
	};
	const rows: RequirementRow[] = [];
	for (const [kind, items] of [
		['must', lists.mustHaves],
		['nice', lists.niceToHaves],
	] as const) {
		items.forEach((text, index) => {
			rows.push({ kind, text, index, scored: take(kind, text) });
		});
	}
	for (const r of left) rows.push({ kind: r.kind, text: r.text, index: null, scored: r });
	return rows;
}

export type FitCounts = { total: number; met: number; partial: number };

/** How many of each kind were met and partly met. */
export function fitCounts(breakdown: FitBreakdown): Record<Kind, FitCounts> {
	const counts = {
		must: { total: 0, met: 0, partial: 0 },
		nice: { total: 0, met: 0, partial: 0 },
	};
	for (const r of breakdown.requirements) {
		const c = counts[r.kind];
		c.total += 1;
		if (r.result === 'met') c.met += 1;
		if (r.result === 'partial') c.partial += 1;
	}
	return counts;
}

/** What the profile doesn't show: missing must-haves first. */
export const fitGaps = (breakdown: FitBreakdown): Scored[] =>
	[...breakdown.requirements]
		.filter((r) => r.result === 'missing')
		.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'must' ? -1 : 1));
