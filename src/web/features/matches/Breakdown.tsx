import type { Breakdown as BreakdownParts } from '../../../shared/matches';

const LABELS = [
	['title', 'Title'],
	['location', 'Location'],
	['level', 'Level'],
	['pipeline', 'Company'],
] as const;

/** The four parts of a quick fit, as "<points>/<max> <note>". */
export function Breakdown({ breakdown }: { breakdown: BreakdownParts }) {
	return (
		<ul className="grid gap-g3 rounded-lg border border-border bg-muted/40 px-g8 py-g8 text-small tabular-nums">
			{LABELS.map(([key, label]) => {
				const p = breakdown[key];
				return <li key={key}>{`${label} ${p.points}/${p.max} ${p.note}`}</li>;
			})}
		</ul>
	);
}
