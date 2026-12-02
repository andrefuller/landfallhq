import { cn } from 'cn';
import { ChevronRightIcon } from 'lucide-react';

/**
 * A folded list of facts the import won't change. `tip` sits on the summary line but outside
 * `<summary>`, so it is its own control and tapping it doesn't toggle the fold.
 */
export function Fold({
	id,
	summary,
	rows,
	tip,
}: {
	id: string;
	summary: string;
	rows: { key: string; label: string }[];
	tip?: React.ReactNode;
}) {
	return (
		<div className="relative">
			<details id={id} className="group/fold scroll-mt-4 rounded-lg border border-border text-body">
				<summary
					className={cn(
						'flex min-h-11 cursor-pointer list-none items-center gap-g5 px-g13 md:min-h-10 [&::-webkit-details-marker]:hidden',
						tip && 'pr-12 md:pr-9',
					)}
				>
					<ChevronRightIcon
						className="size-4 text-muted-foreground transition-transform group-open/fold:rotate-90"
						aria-hidden
					/>
					{summary}
				</summary>
				<ul className="grid gap-g5 px-g13 pb-g13 pl-9 text-muted-foreground">
					{rows.map((r) => (
						<li key={r.key}>{r.label}</li>
					))}
				</ul>
			</details>
			{tip && (
				<div className="absolute top-0 right-0 flex h-11 items-center pr-0 md:h-10 md:pr-g8">
					{tip}
				</div>
			)}
		</div>
	);
}
