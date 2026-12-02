// Zod-free: the browser imports these from here, not ./google.js, so zod stays out of its bundle.

/** Counts worth showing: above zero, and not a skip tally (skips are shown on their own line). */
export const foundCounts = (counts: Record<string, number>): [string, number][] =>
	Object.entries(counts).filter(([k, n]) => n > 0 && k !== 'skipped' && !k.startsWith('skipped_'));
