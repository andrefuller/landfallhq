import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { WorkingLabel } from '@/components/working-label';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import type { OfferItem, WeighResult } from '../../../shared/api';
import { columnName } from './lines';

const btn = 'h-11 md:h-9';

const madeAt = (at: number, timeZone: string) =>
	new Date(at).toLocaleString('en-US', {
		timeZone,
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
	});

/**
 * Things to weigh: the AI's points about the current offers, every figure in them checked against
 * your numbers. It never recommends one. The result is saved; `stale` says the numbers changed.
 */
export function WeighCard({
	weigh,
	offers,
	timeZone,
	onDone,
}: {
	weigh: WeighResult | null;
	offers: OfferItem[];
	/** The DOL time zone, which the app's times are shown in. */
	timeZone: string;
	onDone: () => void;
}) {
	// The run's own result shows at once; a reload brings the saved one (with its stale flag) back.
	const [local, setLocal] = useState<WeighResult | null>(null);
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<{ text: string; settingsLink?: boolean } | null>(null);
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);
	// A new saved result replaces the local one, from the render it arrives in.
	const [savedSeen, setSavedSeen] = useState(weigh);
	if (savedSeen !== weigh) {
		setSavedSeen(weigh);
		setLocal(null);
	}

	async function run() {
		setBusy(true);
		setProblem(null);
		try {
			const next = await api.send<WeighResult>('POST', '/api/offers/weigh', {});
			if (!alive.current) return;
			setLocal(next);
			onDone();
		} catch (err) {
			if (!alive.current) return;
			setProblem(
				(err instanceof ApiError && aiErrorMessage(err)) || {
					text: "Couldn't write this. Try again.",
				},
			);
		} finally {
			if (alive.current) setBusy(false);
		}
	}

	const shown = local ?? weigh;
	const names = (ids: number[]) =>
		ids
			.map((id) => offers.find((o) => o.id === id))
			.filter((o): o is OfferItem => !!o)
			.map(columnName)
			.join(', ');
	const button = (label: string) => (
		<Button
			type="button"
			variant="outline"
			className={btn}
			disabled={busy}
			onClick={() => void run()}
		>
			{busy ? <WorkingLabel>Working…</WorkingLabel> : label}
		</Button>
	);

	return (
		<div className="grid max-w-3xl justify-items-start gap-g13 rounded-xl border bg-card p-g21">
			<h2 className="font-heading font-semibold">Things to weigh</h2>
			{!shown && button('Things to weigh')}
			{shown && (
				<>
					{shown.points.length === 0 ? (
						<p className="text-body text-muted-foreground">Nothing worth pointing out.</p>
					) : (
						<ul className="grid gap-g8 text-body">
							{shown.points.map((p, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: two points can read the same; the order is the result's
								<li key={`${i}-${p.text}`}>
									{names(p.offerIds) && <b>{names(p.offerIds)}</b>}
									{names(p.offerIds) && ' '}
									{p.text}
								</li>
							))}
						</ul>
					)}
					{shown.dropped > 0 && (
						<p className="text-small text-muted-foreground">
							{shown.dropped === 1
								? "1 point was left out because it didn't stick to your numbers."
								: `${shown.dropped} points were left out because they didn't stick to your numbers.`}
						</p>
					)}
					<p className="text-small text-muted-foreground">Made {madeAt(shown.at, timeZone)}</p>
					<div className="flex flex-wrap items-center gap-g13">
						{shown.stale && !busy && (
							<p className="text-body text-warn">Your numbers changed since this was made</p>
						)}
						{button('Again')}
					</div>
				</>
			)}
			{problem &&
				(problem.settingsLink ? (
					<Link to="/settings/ai" className="text-body underline">
						{problem.text}
					</Link>
				) : (
					<p role="alert" className="text-body text-destructive">
						{problem.text}
					</p>
				))}
		</div>
	);
}
