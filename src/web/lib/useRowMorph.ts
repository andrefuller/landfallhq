import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';

/** Longest the page waits for the next view to show before the morph is given up. */
export const MORPH_WAIT_MS = 1000;

const label = (el: HTMLElement | null | undefined, to: string) => {
	if (el) el.style.viewTransitionName = to;
};
const canMorph = () => typeof document.startViewTransition === 'function';

export type RowMorph = {
	/** The view-transition name the row and what it opens share (the opened view carries it). */
	name: string;
	/** The list row for an id, if it is on screen. */
	row: (id: number) => HTMLElement | null;
	/** Puts focus in the opened view, when it doesn't take focus itself (a dialog does). */
	focusOpened?: () => void;
	/**
	 * The opened view loads its own content: opening waits for it to call `ready(id)` (within
	 * MORPH_WAIT_MS), so the row grows into the real view, not its loading state.
	 */
	waitsForReady?: boolean;
};

/**
 * A list row that grows into what it opens (a page or a panel), and shrinks back on the way back:
 * from a click, or from the browser's Back and Forward. It's a view transition: the row and the
 * opened view share `name` and the browser morphs one into the other. Without view transitions,
 * or with Reduce Motion, the view just changes. Either way focus follows: into the opened view,
 * and back to the row on the way back.
 *
 * `url` is the id the address names (null: the list). The hook returns `shown`, the id on
 * screen, which follows `url` at once, except for a Back or Forward the page didn't start itself:
 * the browser has already changed the address, so the view on screen stays up while the browser
 * captures it, then gives way to the other inside the transition. `morphs`: opening and closing
 * play as a morph, so what opens should skip its own entrance animation.
 */
export function useRowMorph(
	url: number | null,
	{ name, row, focusOpened, waitsForReady = false }: RowMorph,
) {
	const still = useReducedMotion() ?? false;
	const [shown, setShown] = useState(url);
	// The address a morph of ours is changing to (undefined: none): that change shows at once.
	const [expect, setExpect] = useState<number | null | undefined>(undefined);
	// A Back (from the opened view to the list) or Forward (from the list to it) waiting to play.
	const [pending, setPending] = useState<{ id: number; opening: boolean } | null>(null);
	const [seen, setSeen] = useState(url);
	if (url !== seen) {
		setSeen(url);
		if (url === expect) setExpect(undefined);
		// Only between the list and an opened view: one to another just shows the other.
		const between = url === null ? shown !== null : shown === null;
		if (url !== expect && between && !still && canMorph())
			setPending(
				url === null ? { id: shown as number, opening: false } : { id: url, opening: true },
			);
		else setShown(url);
	}

	// What the morph waits for before the browser captures the new view: the view on screen, and
	// (opening a view that loads its own content) that view saying it's ready.
	const waiting = useRef<{
		want: number | null;
		shown: boolean;
		ready: boolean;
		done: () => void;
	} | null>(null);
	const settle = useCallback(() => {
		const w = waiting.current;
		if (w?.shown && w.ready) {
			waiting.current = null;
			w.done();
		}
	}, []);
	// The promise settles after the whole commit's effects, so the list's scroll is back by then.
	useEffect(() => {
		const w = waiting.current;
		if (w && w.want === shown) {
			w.shown = true;
			settle();
		}
	}, [shown, settle]);

	const morph = useCallback(
		(id: number, opening: boolean, change: () => void) => {
			const shows = () =>
				new Promise<void>((resolve) => {
					waiting.current = {
						want: opening ? id : null,
						shown: false,
						ready: !(opening && waitsForReady),
						done: resolve,
					};
					setTimeout(resolve, MORPH_WAIT_MS);
				});
			// `morphs`: inside a view transition, so back on the list the row takes the page's name.
			const update = async (morphs: boolean) => {
				const done = shows();
				change();
				await done;
				// One name per view: the opened view has it now, so a row still on screen (a list
				// behind a panel) gives it up; back on the list, the row takes it from the view.
				if (morphs) label(row(id), opening ? '' : name);
			};
			const focus = () => {
				if (opening) focusOpened?.();
				else row(id)?.querySelector('button')?.focus({ preventScroll: true });
			};
			if (still || !canMorph()) {
				void update(false).then(focus);
				return;
			}
			if (opening) label(row(id), name);
			const transition = document.startViewTransition(() => update(true));
			// Played or skipped, the row gives up the name and focus moves on.
			const after = () => {
				label(row(id), '');
				focus();
			};
			transition.finished.then(after, after);
		},
		[still, name, row, focusOpened, waitsForReady],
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
		morphs: !still && canMorph(),
		/** The opened view `id` has its content (or failed to load it): the morph can capture it. */
		ready: useCallback(
			(id: number) => {
				const w = waiting.current;
				if (w && w.want === id) {
					w.ready = true;
					settle();
				}
			},
			[settle],
		),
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
