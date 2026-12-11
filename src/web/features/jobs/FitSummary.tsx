import { useState } from 'react';
import { Link } from 'react-router';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import type { JobRow } from '../../../shared/api';
import { type FitCounts, fitCounts, fitGaps } from './fit';

type Fit = Pick<JobRow, 'id' | 'fitScore' | 'fitBreakdown'>;
type Problem = 'no_profile' | { key: string } | 'nothing' | 'failed';

const GAPS_SHOWN = 3;

/** "4 of 7 met · 3 partly", over a bar: met solid, partly lighter. */
function CountRow({ label, c }: { label: string; c: FitCounts }) {
	if (c.total === 0) return null;
	const pct = (n: number) => `${(100 * n) / c.total}%`;
	return (
		<div className="grid gap-g5">
			<p className="flex flex-wrap items-baseline justify-between gap-x-g8 text-body">
				<span>{label}</span>
				<span className="text-muted-foreground">
					{`${c.met} of ${c.total} met`}
					{c.partial > 0 && ` · ${c.partial} partly`}
				</span>
			</p>
			<div aria-hidden className="flex h-1.5 overflow-hidden rounded-full bg-muted">
				<div className="bg-ok" style={{ width: pct(c.met) }} />
				<div className="bg-warn" style={{ width: pct(c.partial) }} />
			</div>
		</div>
	);
}

/**
 * How well the job fits the profile, in brief: the score, must-haves and nice-to-haves met, and
 * the gaps. Each requirement's mark and evidence is in the job's Requirements list.
 */
export function FitSummary({
	job,
	onScored,
	fold,
	onShowAll,
}: {
	job: Fit;
	onScored: () => Promise<void>;
	/** Opens and closes from its heading (the stacked page's sections). */
	fold?: { defaultOpen?: boolean };
	/** Stacked, the list is on another tab: a link there. */
	onShowAll?: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<Problem | null>(null);
	const b = job.fitBreakdown;

	async function score() {
		setBusy(true);
		setProblem(null);
		try {
			await api.send<JobRow>('POST', `/api/jobs/${job.id}/fit`);
			await onScored();
		} catch (err) {
			const code = err instanceof ApiError ? err.code : null;
			const keyMsg = err instanceof ApiError ? aiErrorMessage(err) : null;
			setProblem(
				code === 'no_profile'
					? 'no_profile'
					: keyMsg
						? { key: keyMsg.text }
						: code === 'bad_request'
							? 'nothing'
							: 'failed',
			);
		}
		setBusy(false);
	}

	const counts = b ? fitCounts(b) : null;
	const gaps = b ? fitGaps(b) : [];
	return (
		<SectionCard
			title={job.fitScore !== null ? `Fit ${job.fitScore}` : 'Fit'}
			fold={fold}
			actions={
				problem === 'no_profile' ? null : (
					<Button
						type="button"
						variant="outline"
						className="h-11 md:h-9"
						disabled={busy}
						onClick={() => void score()}
					>
						{busy ? 'Scoring…' : job.fitScore !== null ? 'Rescore' : 'Score fit'}
					</Button>
				)
			}
		>
			<div className="grid gap-g13 px-g21 py-g13">
				{!b && <p className="text-body text-muted-foreground">Not scored yet.</p>}
				{b && b.requirements.length === 0 && (
					<p className="text-body text-muted-foreground">No requirements to score</p>
				)}
				{counts && (
					<>
						<CountRow label="Must-haves" c={counts.must} />
						<CountRow label="Nice-to-haves" c={counts.nice} />
					</>
				)}
				{gaps.length > 0 && (
					<div className="grid gap-g5 text-body">
						<p className="font-medium">Gaps</p>
						<ul className="grid gap-g3 text-muted-foreground">
							{gaps.slice(0, GAPS_SHOWN).map((g, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: two requirements may share text
								<li key={`${i}-${g.text}`} className="line-clamp-2">
									{g.kind === 'must' && <span className="text-destructive">Must-have: </span>}
									{g.text}
								</li>
							))}
							{gaps.length > GAPS_SHOWN && <li>{`and ${gaps.length - GAPS_SHOWN} more`}</li>}
						</ul>
					</div>
				)}
				{onShowAll && b && b.requirements.length > 0 && (
					<button
						type="button"
						onClick={onShowAll}
						className="min-h-11 w-fit text-body text-primary underline md:min-h-0"
					>
						See all requirements
					</button>
				)}
				{problem === 'no_profile' && (
					<Link to="/profile" className="text-body underline">
						Import your profile to score fit
					</Link>
				)}
				{typeof problem === 'object' && problem !== null && (
					<Link to="/settings/ai" className="text-body underline">
						{problem.key}
					</Link>
				)}
				{problem === 'nothing' && (
					<p role="alert" className="text-body text-destructive">
						Add a description or requirements to score fit
					</p>
				)}
				{problem === 'failed' && (
					<p role="alert" className="text-body text-destructive">
						Couldn't score fit. Try again.
					</p>
				)}
			</div>
		</SectionCard>
	);
}
