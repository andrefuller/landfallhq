import { cn } from 'cn';
import { m } from 'motion/react';
import type { DeadlineState } from '../../../shared/dates';
import { daysBetween } from '../../../shared/dates';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The deadline as words and a tone, shared by the DOL page and the Today tile. */
export function Deadline({
	deadline,
	today,
	weekEnd,
	met,
	pending = false,
}: {
	deadline: DeadlineState;
	today: string;
	weekEnd: string;
	met: boolean;
	/**
	 * The ring moment hasn't reached "Requirement met" yet: hold its place with nothing in it,
	 * rather than show the not-met words ("0 days left") of a week that is already met.
	 */
	pending?: boolean;
}) {
	if (pending)
		return (
			<span data-tone="pending" aria-hidden className="font-semibold">
				{'\u00a0'}
			</span>
		);
	const left = daysBetween(today, weekEnd);
	const [text, tone] =
		deadline === 'due_soon'
			? [`${plural(left, 'day')} left`, 'warn']
			: deadline === 'last_day'
				? ['Last day', 'bad']
				: deadline === 'missed'
					? ['Missed', 'bad']
					: met
						? ['Requirement met', 'ok']
						: [`${plural(left, 'day')} left`, undefined];
	const cls = { warn: 'text-warn', bad: 'text-destructive', ok: 'text-primary' }[tone ?? ''] ?? '';
	return (
		<span data-tone={tone} className={`font-semibold ${cls}`}>
			{text}
		</span>
	);
}

/**
 * "2/3" in a progress ring. With `celebrate` (Ring closes, spec §4.3) it starts one short of the
 * requirement in amber; the arc sweeps closed, the number ticks over and the arc turns blue when
 * `counted`, and one soft ripple leaves the ring. Without it, the ring rests on the real count.
 */
export function Ring({
	count,
	required,
	met = count >= required,
	celebrate,
}: {
	count: number;
	required: number;
	/** The week counts as met: enough, and not all on one day. Amber until then, even at 3/3. */
	met?: boolean;
	celebrate?: { counted: boolean };
}) {
	const r = 22;
	const c = 2 * Math.PI * r;
	const done = Math.min(count / required, 1);
	const before = celebrate && !celebrate.counted;
	const shown = before ? Math.max(required - 1, 0) : count;
	const arc = (n: number) => `${Math.min(n / required, 1) * c} ${c}`;
	return (
		<div
			className="relative grid size-16 shrink-0 place-items-center"
			role="img"
			aria-label={`${count} of ${required} activities logged`}
			data-celebrate={Boolean(celebrate)}
		>
			<svg viewBox="0 0 56 56" className="absolute inset-0 -rotate-90" aria-hidden>
				<circle cx="28" cy="28" r={r} fill="none" strokeWidth="5" className="stroke-border" />
				{count > 0 && (
					<m.circle
						// Remounted when the moment ends, so a skip snaps the arc closed.
						key={String(Boolean(celebrate))}
						cx="28"
						cy="28"
						r={r}
						fill="none"
						strokeWidth="5"
						strokeLinecap="round"
						initial={celebrate ? { strokeDasharray: arc(required - 1) } : false}
						animate={{ strokeDasharray: `${done * c} ${c}` }}
						transition={
							celebrate ? { delay: 0.3, duration: 0.45, ease: 'easeOut' } : { duration: 0 }
						}
						className={cn(
							met && !before ? 'stroke-primary' : 'stroke-warn',
							celebrate && 'transition-[stroke] duration-200 ease-out',
						)}
					/>
				)}
			</svg>
			{celebrate && (
				<m.span
					aria-hidden
					className="pointer-events-none absolute inset-1 rounded-full border-2 border-primary"
					initial={{ opacity: 0, scale: 1 }}
					animate={{ opacity: [0.7, 0], scale: [1, 1.45] }}
					transition={{ delay: 0.6, duration: 0.65, ease: 'easeOut' }}
				/>
			)}
			<span aria-hidden className="text-body font-bold">{`${shown}/${required}`}</span>
		</div>
	);
}
