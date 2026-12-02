import { useEffect, useRef, useState } from 'react';
import { useAnnounce } from './announce';
import { useBeats } from './useBeats';
import { useOnce } from './useOnce';

/**
 * The beats, in ms from the start, about 1.3 s:
 * the number ticks to 3/3 as the arc closes, "Requirement met" fades in after the ripple starts,
 * then (DOL page only) this week's square fills and the run line appears.
 */
const RING_MS = { count: 550, met: 800, square: 1100, line: 1300 } as const;
/** The end: the run line has faded in. */
export const RING_END_MS = RING_MS.line + 250;

/** "6 weeks in a row." under the strip; one week reads "Met this week." */
export const runLine = (n: number) => (n === 1 ? 'Met this week.' : `${n} weeks in a row.`);

/**
 * Ring closes (spec §4.3), the first time a view (the DOL page or the Today tile) shows the
 * current DOL week met, on this device: remembered as `ring:{weekStart}`. A view that shows the
 * current week not met forgets it, so meeting it again plays again. Past weeks do nothing.
 */
export function useRingMoment({
	weekStart,
	current,
	met,
	inARow,
}: {
	weekStart: string;
	current: boolean;
	met: boolean;
	inARow: number;
}) {
	const key = `ring:${weekStart}`;
	const once = useOnce(key);
	const say = useAnnounce();
	// The week being played. Set in render, so the first frame of a met week is the moment's start.
	const [playing, setPlaying] = useState<string | null>(null);
	if (current && met && !once.seen && playing !== key) setPlaying(key);
	const play = playing === key && current && met;
	const spoke = useRef<string | null>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: once's functions are rebuilt each render; key covers them
	useEffect(() => {
		// Another week in view: the played one is done, so coming back shows its end state.
		if (!current) {
			setPlaying(null);
			return;
		}
		if (!met) {
			if (once.seen) once.clear();
			setPlaying(null);
			spoke.current = null;
			return;
		}
		if (!play || spoke.current === key) return;
		spoke.current = key;
		once.mark();
		say(`Requirement met, ${inARow} ${inARow === 1 ? 'week' : 'weeks'} in a row`);
	}, [key, current, met, play, inARow, say]);

	return useBeats(play, RING_MS, RING_END_MS);
}
