import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef } from 'react';

/** The name a job's Pipeline row and its page share while one grows into the other. */
export const JOB_MORPH = 'job-page';
/** Longest the page waits for the next view to show before the morph is given up. */
export const MORPH_WAIT_MS = 1000;

const rowOf = (id: number) => document.querySelector<HTMLElement>(`li[data-job-id="${id}"]`);
const name = (el: HTMLElement | null | undefined, to: string) => {
	if (el) el.style.viewTransitionName = to;
};

/**
 * Opening a job grows its Pipeline row into the job's page, and ← Pipeline shrinks the page back
 * into the row. It's a view transition: the row and the page's `<article>` share `JOB_MORPH`
 * and the browser morphs one into the other. Without view transitions, or with Reduce Motion, the
 * view just changes. Either way focus follows: to the job's title on open, to its row on close.
 *
 * `shown` is the job open now (null: the list). `change` makes the switch; the morph waits for
 * the render that shows the other view (after its scroll is put back), but never for long.
 */
export function useJobMorph(shown: number | null) {
	const still = useReducedMotion() ?? false;
	const waiting = useRef<{ want: number | null; done: () => void } | null>(null);
	// Declared after the page's scroll effects, so it runs once the view is in place.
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
			if (still || typeof document.startViewTransition !== 'function') {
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

	return {
		open: useCallback((id: number, change: () => void) => morph(id, true, change), [morph]),
		close: useCallback((id: number, change: () => void) => morph(id, false, change), [morph]),
	};
}
