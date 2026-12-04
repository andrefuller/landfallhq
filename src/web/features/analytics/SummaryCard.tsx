import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { WorkingLabel } from '@/components/working-label';
import { api } from '@/lib/api';
import { pulseClass } from '@/lib/fold';
import type { AnalyticsRange, SummaryView } from '../../../shared/analytics';

/**
 * "This week in words": the AI's paragraphs about the page's numbers. With none saved it writes
 * once on its own; the page never waits for it.
 */
export function SummaryCard({
	summary,
	range,
	className = '',
}: {
	summary: SummaryView | null;
	range: AnalyticsRange;
	className?: string;
}) {
	// The copy holds a rewrite from Write again (saved on the server too) until the page brings
	// a newer summary: a refetch of the same range replaces it. There are no edits to keep.
	const [view, setView] = useState<SummaryView | null>(summary);
	const [given, setGiven] = useState(summary);
	// A rewrite you asked for flashes as it lands; the first write on its own arrives quietly.
	const [rewrote, setRewrote] = useState(false);
	if (summary !== given) {
		setGiven(summary);
		setView(summary);
		setRewrote(false);
	}
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const alive = useRef(true);
	const started = useRef(false);

	async function write(asked = false) {
		setBusy(true);
		setFailed(false);
		setRewrote(false);
		try {
			const next = await api.send<SummaryView>('POST', '/api/analytics/summary', { range });
			if (!alive.current) return;
			setView(next);
			setRewrote(asked);
		} catch {
			if (alive.current) setFailed(true);
		} finally {
			if (alive.current) setBusy(false);
		}
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: writes once on mount, when nothing is saved
	useEffect(() => {
		alive.current = true;
		if (summary === null && !started.current) {
			started.current = true;
			void write();
		}
		return () => {
			alive.current = false;
		};
	}, []);

	const paragraphs = view?.paragraphs ?? [];
	const ok = !failed && paragraphs.length > 0;
	return (
		<section
			className={`grid content-start justify-items-start gap-g13 rounded-xl border bg-card p-g21 ${className}`}
		>
			<h2 className="font-heading font-semibold">This week in words</h2>
			{busy ? (
				<p className="flex items-center gap-g5 text-body text-muted-foreground">
					<WorkingLabel>Writing…</WorkingLabel>
				</p>
			) : ok ? (
				<>
					<div
						data-pulse={rewrote ? 'ok' : undefined}
						className={`-mx-g5 grid gap-g8 rounded-md px-g5 text-body ${rewrote ? pulseClass : ''}`}
					>
						{paragraphs.map((p, i) => (
							<p
								// biome-ignore lint/suspicious/noArrayIndexKey: the AI may repeat a paragraph; the order is its own
								key={`${i}-${p}`}
							>
								{p}
							</p>
						))}
					</div>
					{(view?.dropped ?? 0) > 0 && (
						<p className="text-small text-muted-foreground">
							{view?.dropped === 1
								? "1 left out because it didn't stick to the numbers."
								: `${view?.dropped} left out because they didn't stick to the numbers.`}
						</p>
					)}
					<p className="text-small text-muted-foreground">
						Written by AI from the numbers above. It describes, it doesn't advise.
					</p>
					{view?.stale && (
						<p className="text-body text-warn">Your numbers changed since this was written</p>
					)}
				</>
			) : (
				(failed || view) && (
					<p className="text-body text-muted-foreground">Couldn't write a summary this time</p>
				)
			)}
			{!busy && (
				<Button
					type="button"
					variant="outline"
					className="h-11 md:h-9"
					onClick={() => void write(true)}
				>
					Write again
				</Button>
			)}
		</section>
	);
}
