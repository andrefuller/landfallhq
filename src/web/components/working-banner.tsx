import { LoaderCircleIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useElapsed } from '@/lib/use-elapsed';

/**
 * A long AI wait: what is happening, an indeterminate bar (the server reports no progress) and
 * seconds so far. Only the title is a live region; `label` names the progress bar.
 */
export function WorkingBanner({
	title,
	detail,
	startedAt,
	label,
}: {
	title: string;
	detail: ReactNode;
	startedAt: number;
	label: string;
}) {
	const seconds = useElapsed(startedAt);
	return (
		<div className="rounded-xl border border-primary/40 bg-card p-g21 shadow-sm">
			<div className="flex items-center gap-g13">
				<LoaderCircleIcon
					aria-hidden
					className="size-5 shrink-0 text-primary motion-safe:animate-spin"
				/>
				<p role="status" className="min-w-0 flex-1 truncate font-medium">
					{title}
				</p>
				{/* Hidden from screen readers: a count read out every second is noise. */}
				<span aria-hidden className="shrink-0 text-body text-muted-foreground tabular-nums">
					{seconds} s
				</span>
			</div>
			<div
				role="progressbar"
				aria-label={label}
				className="mt-g13 h-1.5 overflow-hidden rounded-full bg-accent"
			>
				<div className="h-full w-1/3 rounded-full bg-primary motion-safe:animate-indeterminate motion-reduce:w-full motion-reduce:opacity-50" />
			</div>
			<p className="mt-g13 text-body text-muted-foreground">{detail}</p>
		</div>
	);
}
