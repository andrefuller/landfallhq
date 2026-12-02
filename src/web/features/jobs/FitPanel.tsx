import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import type { FactRow, FitBreakdown, JobRow } from '../../../shared/api';

type Fit = Pick<JobRow, 'id' | 'fitScore' | 'fitBreakdown'>;
type Problem = 'no_profile' | { key: string } | 'nothing' | 'failed';

const RESULT = { met: 'Met', partial: 'Partly', missing: 'Missing' } as const;
const factLabel = (f: FactRow) => f.text ?? [f.title, f.company].filter(Boolean).join(' at ');

function Requirements({ breakdown }: { breakdown: FitBreakdown }) {
	const [facts, setFacts] = useState<Map<number, string>>(new Map());
	const cites = breakdown.requirements.some((r) => r.factIds.length > 0);

	useEffect(() => {
		if (!cites) return;
		api.get<{ facts: FactRow[] }>('/api/profile').then(
			(r) => setFacts(new Map(r.facts.map((f) => [f.id, factLabel(f)]))),
			() => {},
		);
	}, [cites]);

	return (
		<ul className="grid gap-g8">
			{breakdown.requirements.map((r, i) => {
				const cited = r.factIds.map((id) => facts.get(id)).filter(Boolean);
				return (
					<li
						// biome-ignore lint/suspicious/noArrayIndexKey: two requirements may share text
						key={`${i}-${r.kind}-${r.text}`}
						className="grid gap-g5 rounded-md border p-g13 text-body"
					>
						<span className="flex items-start gap-g8">
							<b className="min-w-0 flex-1 font-semibold">{r.text}</b>
							<span className="text-small text-muted-foreground">
								{r.kind === 'must' ? 'Must-have' : 'Nice-to-have'}
							</span>
							<span className="text-small font-semibold">{RESULT[r.result]}</span>
						</span>
						{r.downgraded ? (
							<span className="text-muted-foreground">No evidence in your profile</span>
						) : (
							<>
								{r.note && <span className="text-muted-foreground">{r.note}</span>}
								{r.result !== 'missing' && cited.length > 0 && (
									<ul className="list-disc pl-g21">
										{cited.map((t, i) => (
											<li
												// biome-ignore lint/suspicious/noArrayIndexKey: a fact may be cited twice; the order is the AI's
												key={`${i}-${t}`}
											>
												{t}
											</li>
										))}
									</ul>
								)}
							</>
						)}
					</li>
				);
			})}
		</ul>
	);
}

/** How well the job fits the profile: score, per-requirement evidence, and a (re)score button. */
export function FitPanel({ job, onScored }: { job: Fit; onScored: (job: JobRow) => void }) {
	const [scored, setScored] = useState<Fit | null>(null);
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<Problem | null>(null);
	const cur = scored?.id === job.id ? scored : job;

	async function score() {
		setBusy(true);
		setProblem(null);
		try {
			const next = await api.send<JobRow>('POST', `/api/jobs/${job.id}/fit`);
			setScored(next);
			onScored(next);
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

	return (
		<section aria-label="Fit" className="grid gap-g13 border-b pb-g21">
			<div className="flex items-center gap-g13">
				<h3 className="flex-1 text-body font-semibold">
					{cur.fitScore !== null
						? `Fit ${cur.fitScore}`
						: cur.fitBreakdown
							? 'No requirements to score'
							: 'Fit'}
				</h3>
				{problem === 'no_profile' ? (
					<Link to="/profile" className="text-body underline">
						Import your profile to score fit
					</Link>
				) : (
					<Button
						type="button"
						variant="outline"
						className="h-11 md:h-9"
						disabled={busy}
						onClick={() => void score()}
					>
						{cur.fitScore !== null ? 'Rescore' : 'Score fit'}
					</Button>
				)}
			</div>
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
			{cur.fitBreakdown && cur.fitBreakdown.requirements.length > 0 && (
				<Requirements breakdown={cur.fitBreakdown} />
			)}
		</section>
	);
}
