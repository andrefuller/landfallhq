import { type RowMorph, useRowMorph } from '@/lib/useRowMorph';

/** The name a job's Pipeline row and its page share while one grows into the other. */
export const JOB_MORPH = 'job-page';

const job: RowMorph = {
	name: JOB_MORPH,
	row: (id) => document.querySelector<HTMLElement>(`li[data-job-id="${id}"]`),
	// The page has no focus of its own: its title takes it.
	focusOpened: () =>
		document.querySelector<HTMLElement>('article h1')?.focus({ preventScroll: true }),
	// The page loads the job itself: the row grows into the loaded page, not "Loading…".
	waitsForReady: true,
};

/**
 * Opening a job grows its Pipeline row into the job's page (from the row, or by the browser's
 * Forward); ← Pipeline and the browser's Back shrink the page back into the row. See useRowMorph.
 */
export function useJobMorph(url: number | null) {
	return useRowMorph(url, job);
}
