import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';

/** The name a job's Pipeline row and its page share while one grows into the other. */
export const JOB_MORPH = 'job-page';
/** Longest the page waits for the next view to show before the morph is given up. */
export const MORPH_WAIT_MS = 1000;

const rowOf = (id: number) => document.querySelector<HTMLElement>(`li[data-job-id="${id}"]`);
const name = (el: HTMLElement | null | undefined, to: string) => {
	if (el) el.style.viewTransitionName = to;
};
const canMorph = () => typeof document.startViewTransition === 'function';

/**
 * Opening a job grows its Pipeline row into the job's page (from the row, or by the browser's
 * Forward); ← Pipeline and the browser's Back shrink the page back into the row. It's a view transition: the row and the page's `<article>`
 * share `JOB_MORPH` and the browser morphs one into the other. Without view transitions, or with
 * Reduce Motion, the view just changes. Either way focus follows: to the job's title on open, to
 * its row on the way back.
 *
 * `url` is the job the address names (null: the list). The hook returns `shown`, the job on
 * screen, which follows `url` at once, except for a Back or Forward the page didn't start itself:
 * the browser has already changed the address, so the view on screen stays up while the browser
 * captures it, then gives way to the other inside the transition.
 */
export function useJobMorph(url: number | null) {
	const still = useReducedMotion() ?? false;
	const [shown, setShown] = useState(url);
	// The address a morph of ours is changing to (undefined: none): that change shows at once.
	const [expect, setExpect] = useState<number | null | undefined>(undefined);
	// A Back (from this job to the list) or Forward (from the list to this job) waiting to play.
	const [pending, setPending] = useState<{ id: number; opening: boolean } | null>(null);
	const [seen, setSeen] = useState(url);
	if (url !== seen) {
		setSeen(url);
		if (url === expect) setExpect(undefined);
		// Only between the list and a job: one job to another just shows the other.
		const between = url === null ? shown !== null : shown === null;
		if (url !== expect && between && !still && canMorph())
			setPending(
				url === null ? { id: shown as number, opening: false } : { id: url, opening: true },
			);
		else setShown(url);
	}

	const waiting = useRef<{ want: number | null; done: () => void } | null>(null);
	// The promise settles after the whole commit's effects, so the list's scroll is back by then.
	useEffect(() => {
		const w = waiting.current;
		if (w && w.want === shown) {
			waiting.current = null;
			w.done();
		}
	}, [shown]);

	const morph = useCallback(
		(id: number, opening: boolean, change: () => void) => {
			const shows = () =>
				new Promise<void>((resolve) => {
					waiting.current = { want: opening ? id : null, done: resolve };
					setTimeout(resolve, MORPH_WAIT_MS);
				});
			// `morphs`: inside a view transition, so back on the list the row takes the page's name.
			const update = async (morphs: boolean) => {
				const done = shows();
				change();
				await done;
				if (morphs && !opening) name(rowOf(id), JOB_MORPH);
			};
			const focus = () => {
				if (opening)
					document.querySelector<HTMLElement>('article h1')?.focus({ preventScroll: true });
				else rowOf(id)?.querySelector('button')?.focus({ preventScroll: true });
			};
			if (still || !canMorph()) {
				void update(false).then(focus);
				return;
			}
			if (opening) name(rowOf(id), JOB_MORPH);
			const transition = document.startViewTransition(() => update(true));
			// Played or skipped, the row gives up the name and focus moves on.
			const after = () => {
				name(rowOf(id), '');
				focus();
			};
			transition.finished.then(after, after);
		},
		[still],
	);

	// The browser's Back or Forward: the old view is still up, so the browser can capture it.
	useEffect(() => {
		if (pending === null) return;
		setPending(null);
		const { id, opening } = pending;
		morph(id, opening, () => setShown(opening ? id : null));
	}, [pending, morph]);

	return {
		shown,
		open: useCallback(
			(id: number, change: () => void) =>
				morph(id, true, () => {
					setExpect(id);
					change();
				}),
			[morph],
		),
		close: useCallback(
			(id: number, change: () => void) =>
				morph(id, false, () => {
					setExpect(null);
					change();
				}),
			[morph],
		),
	};
}
