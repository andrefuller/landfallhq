import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GROW_MS, PULSE_MS } from './motion-timing';

/** Shut: no height, wiped from the bottom up. Open: its own height, fully shown. */
export const SHUT = { height: 0, clipPath: 'inset(0 0 100% 0)' };
export const OPEN = { height: 'auto', clipPath: 'inset(0 0 0% 0)' };

/**
 * A row or card that folds shut while it leaves: at once out of reach of screen readers and clicks,
 * and fading as it shrinks, so its padding never lingers. `back`: it has just come back (an undo),
 * so it grows open from shut.
 */
export function foldMotion(leaving: boolean, still: boolean, back = false) {
	return {
		initial: back && !still ? { ...SHUT, opacity: 0 } : (false as const),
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

/** The set with `k` in it (`on`) or out of it; the same set when nothing changes. */
export function toggled<K>(set: ReadonlySet<K>, k: K, on: boolean): ReadonlySet<K> {
	if (set.has(k) === on) return set;
	const next = new Set(set);
	if (on) next.add(k);
	else next.delete(k);
	return next;
}

/** What is folding away: fold it before the server answers, unfold it on failure, drop it once gone. */
export function useFold<K>() {
	const still = useReducedMotion() ?? false;
	const [leaving, setLeaving] = useState<ReadonlySet<K>>(new Set());
	// Each key's pending drop, so an unfold can still cancel it.
	const drops = useRef(new Map<K, ReturnType<typeof setTimeout>>());
	useEffect(() => {
		const all = drops.current;
		return () => {
			for (const t of all.values()) clearTimeout(t);
		};
	}, []);
	const fold = useCallback((k: K) => setLeaving((s) => toggled(s, k, true)), []);
	/** Grows it back. True when its drop was still pending, so it is still in the list. */
	const unfold = useCallback((k: K) => {
		const t = drops.current.get(k);
		if (t !== undefined) {
			clearTimeout(t);
			drops.current.delete(k);
		}
		setLeaving((s) => toggled(s, k, false));
		return t !== undefined;
	}, []);
	/** Gone for good: `drop` takes it out once the fold has played (at once with Reduce Motion). */
	const gone = useCallback(
		(k: K, drop: () => void) => {
			fold(k);
			const old = drops.current.get(k);
			if (old !== undefined) clearTimeout(old);
			drops.current.set(
				k,
				setTimeout(
					() => {
						drops.current.delete(k);
						drop();
						setLeaving((s) => toggled(s, k, false));
					},
					still ? 0 : GROW_MS,
				),
			);
		},
		[fold, still],
	);
	return { leaving, fold, unfold, gone, still };
}

/** What just changed and flashes once; each flash keeps its own timer, so none cuts another short. */
export function usePulses<K>() {
	const later = useLater();
	const count = useRef(0);
	const [pulses, setPulses] = useState<ReadonlyMap<K, number>>(new Map());
	/** Ends its flash now (or only the flash numbered `only`, when that is still the one showing). */
	const end = useCallback(
		(k: K, only?: number) =>
			setPulses((p) => {
				if (!p.has(k) || (only !== undefined && p.get(k) !== only)) return p;
				const next = new Map(p);
				next.delete(k);
				return next;
			}),
		[],
	);
	const pulse = useCallback(
		(k: K) => {
			const n = ++count.current;
			setPulses((p) => new Map(p).set(k, n));
			later(() => end(k, n), PULSE_MS);
		},
		[later, end],
	);
	const unpulse = useCallback((k: K) => end(k), [end]);
	return { pulses, pulsing: (k: K) => pulses.has(k), pulse, unpulse };
}
