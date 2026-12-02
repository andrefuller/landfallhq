import { m } from 'motion/react';
import { useId } from 'react';
import type { MatchTally } from '../../../shared/matches';
import { useBeats } from './useBeats';

/** The length: the check finishes at about 1.1 s. */
export const TALLY_MS = 1100;

const ease = 'easeOut' as const;

/**
 * Tally (spec §4.2): the review queue is cleared. A ring fills and a check draws inside it, over
 * "All caught up", today's reviewed / saved / dismissed and when new matches come. `play` runs it
 * once; otherwise (or with Reduce Motion, or after a tap or Escape) it rests on the end state.
 * `counts` is null when today's numbers couldn't be loaded: the words still show. Undefined is
 * still loading: the numbers' room is kept, empty, until they come.
 */
export function Tally({ counts, play }: { counts?: MatchTally | null; play: boolean }) {
	const headingId = useId();
	const { playing, skipped, skip } = useBeats(play, {}, TALLY_MS);
	const t = (delay: number, duration: number) =>
		playing ? { delay, duration, ease } : { duration: 0 };
	const from = <T,>(start: T) => (playing ? start : false);
	return (
		<m.section
			// A skip remounts it at the end state: it snaps there rather than finishing the moves.
			key={String(skipped)}
			aria-labelledby={headingId}
			data-state={playing ? 'playing' : 'done'}
			onClick={() => playing && skip()}
			className="grid justify-items-center rounded-xl border border-border bg-card px-g21 py-g21 text-center"
			initial={from({ opacity: 0, y: 8 })}
			animate={{ opacity: 1, y: 0 }}
			transition={t(0.1, 0.25)}
		>
			<svg viewBox="0 0 100 100" className="mb-g8 size-24" aria-hidden>
				<circle cx="50" cy="50" r="45" fill="none" strokeWidth="6" className="stroke-border" />
				<m.circle
					cx="50"
					cy="50"
					r="45"
					fill="none"
					strokeWidth="6"
					strokeLinecap="round"
					transform="rotate(-90 50 50)"
					className="stroke-primary"
					initial={from({ pathLength: 0 })}
					animate={{ pathLength: 1 }}
					transition={t(0.2, 0.6)}
				/>
				<m.path
					d="M32 51 L45 63 L69 38"
					fill="none"
					strokeWidth="7"
					strokeLinecap="round"
					strokeLinejoin="round"
					className="stroke-primary"
					initial={from({ pathLength: 0 })}
					animate={{ pathLength: 1 }}
					transition={t(0.8, 0.3)}
				/>
			</svg>
			<h2 id={headingId} className="font-semibold text-body">
				All caught up
			</h2>
			{counts !== null && (
				// While loading (undefined) the numbers keep their place, hidden, so nothing jumps.
				<dl
					className={`mt-g8 flex justify-center gap-g21 ${counts ? '' : 'invisible'}`}
					aria-hidden={counts ? undefined : true}
					data-loading={counts ? undefined : true}
				>
					{(
						[
							['reviewed', (counts?.saved ?? 0) + (counts?.dismissed ?? 0)],
							['saved', counts?.saved ?? 0],
							['dismissed', counts?.dismissed ?? 0],
						] as const
					).map(([label, n]) => (
						<div key={label} className="flex flex-col-reverse">
							<dt className="text-muted-foreground text-small">{label}</dt>
							<dd className="font-semibold text-sub tabular-nums">{n}</dd>
						</div>
					))}
				</dl>
			)}
			<p className="mt-g13 text-muted-foreground text-body">
				New matches come in tomorrow morning.
			</p>
		</m.section>
	);
}
