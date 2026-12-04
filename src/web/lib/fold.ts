import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GROW_MS, PULSE_MS } from './motion-timing';

/** Shut: no height, wiped from the bottom up. Open: its own height, fully shown. */
export const SHUT = { height: 0, clipPath: 'inset(0 0 100% 0)' };
export const OPEN = { height: 'auto', clipPath: 'inset(0 0 0% 0)' };

/**
 * A row or card that folds shut while it leaves: at once out of reach of screen readers and clicks,
 * and fading as it shrinks, so its padding never lingers.
 */
export function foldMotion(leaving: boolean, still: boolean) {
	return {
		initial: false as const,
		animate: leaving ? { ...SHUT, opacity: 0 } : { ...OPEN, opacity: 1 },
		transition: { duration: still ? 0 : GROW_MS / 1000, ease: 'easeOut' as const },
		'aria-hidden': leaving || undefined,
		inert: leaving || undefined,
	};
}

/** A flash marker for something just saved: the attribute tests read, and its CSS pulse. */
export const pulseClass = 'motion-safe:animate-pulse-ok';

/** Timers that are cleared when the component goes. */
function useLater() {
	const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
	useEffect(() => {
		const all = timers.current;
		return () => {
			for (const t of all) clearTimeout(t);
		};
	}, []);
	return useCallback((f: () => void, ms: number) => {
		const t = setTimeout(() => {
			timers.current.delete(t);
			f();
		}, ms);
		timers.current.add(t);
	}, []);
}

function toggled<K>(set: ReadonlySet<K>, k: K, on: boolean): ReadonlySet<K> {
	if (set.has(k) === on) return set;
	const next = new Set(set);
	if (on) next.add(k);
	else next.delete(k);
	return next;
}

/** What is folding away: fold it before the server answers, unfold it on failure, drop it once gone. */
export function useFold<K>() {
	const still = useReducedMotion() ?? false;
	const later = useLater();
	const [leaving, setLeaving] = useState<ReadonlySet<K>>(new Set());
	const fold = useCallback((k: K) => setLeaving((s) => toggled(s, k, true)), []);
	const unfold = useCallback((k: K) => setLeaving((s) => toggled(s, k, false)), []);
	/** Gone for good: `drop` takes it out once the fold has played (at once with Reduce Motion). */
	const gone = useCallback(
		(k: K, drop: () => void) => {
			fold(k);
			later(
				() => {
					drop();
					unfold(k);
				},
				still ? 0 : GROW_MS,
			);
		},
		[fold, unfold, later, still],
	);
	return { leaving, fold, unfold, gone, still };
}

/** What just changed and flashes once; each flash keeps its own timer, so none cuts another short. */
export function usePulses<K>() {
	const later = useLater();
	const [pulses, setPulses] = useState<ReadonlyMap<K, number>>(new Map());
	const pulse = useCallback(
		(k: K) => {
			let n = 0;
			setPulses((p) => {
				n = (p.get(k) ?? 0) + 1;
				return new Map(p).set(k, n);
			});
			later(
				() =>
					setPulses((p) => {
						if (p.get(k) !== n) return p;
						const next = new Map(p);
						next.delete(k);
						return next;
					}),
				PULSE_MS,
			);
		},
		[later],
	);
	return { pulsing: (k: K) => pulses.has(k), pulse };
}
