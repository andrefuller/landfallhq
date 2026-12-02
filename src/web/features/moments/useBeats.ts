import { useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

type Clock<B extends string> = { reached: ReadonlySet<B>; ended: boolean; skipped: boolean };
const fresh = <B extends string>(): Clock<B> => ({
	reached: new Set(),
	ended: false,
	skipped: false,
});

/**
 * A moment's timeline: named beats (ms from the start) and an end. `at(beat)` is true once the
 * beat is reached, and always while not playing, so the resting view is the end state. A tap
 * (`skip`) or Escape jumps to the end; with Reduce Motion it never plays. The first Escape is
 * caught on window in the capture phase, as FlagRaised does, so a sheet around it stays open.
 */
export function useBeats<B extends string>(play: boolean, beats: Record<B, number>, endMs: number) {
	const still = useReducedMotion() ?? false;
	const [clock, setClock] = useState<Clock<B>>(fresh);
	// A new play starts from the top in the same render, never flashing the last one's end.
	const [was, setWas] = useState(play);
	if (play !== was) {
		setWas(play);
		if (play) setClock(fresh());
	}
	const ended = useRef(false);
	const skipRef = useRef<() => void>(() => {});
	const timeline = useRef(beats);
	timeline.current = beats;

	useEffect(() => {
		if (!play || still) return;
		ended.current = false;
		const end = (skipped: boolean) => {
			if (ended.current) return;
			ended.current = true;
			setClock((c) => ({ ...c, ended: true, skipped }));
		};
		const timers = (Object.entries(timeline.current) as [B, number][]).map(([beat, ms]) =>
			setTimeout(() => setClock((c) => ({ ...c, reached: new Set(c.reached).add(beat) })), ms),
		);
		timers.push(setTimeout(() => end(false), endMs));
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== 'Escape' || ended.current) return;
			e.stopPropagation();
			e.preventDefault();
			end(true);
		};
		window.addEventListener('keydown', onKey, { capture: true });
		skipRef.current = () => end(true);
		return () => {
			for (const t of timers) clearTimeout(t);
			window.removeEventListener('keydown', onKey, { capture: true });
			skipRef.current = () => {};
		};
	}, [play, still, endMs]);

	const playing = play && !still && !clock.ended;
	return {
		/** Still moving: show the beats as they come. */
		playing,
		/** Ended by a tap or Escape: snap, don't ease, to the end state. */
		skipped: clock.skipped,
		at: (beat: B) => !playing || clock.reached.has(beat),
		skip: () => skipRef.current(),
	};
}
