// Zod-free: the browser imports these from here, not ./matches.js, so zod stays out of its bundle.

/** Rows per page in each paged Review section (spec §6). */
export const REVIEW_PAGE = 100;

/**
 * Most chips of one kind a Review request takes; more is a 400, not trimmed (a trimmed filter would
 * show rows the chips leave out). Three kinds, plus 100 skip ids, stay far under SQLite's limit
 * on bound parameters in one statement.
 */
export const REVIEW_MAX_CHIPS = 25;
