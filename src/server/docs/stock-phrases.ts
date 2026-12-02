// Stock phrases a cover letter or written answer must not use (M3 spec §14, builder's call).
// They block approval like any other check issue.

import type { CheckIssue } from '../../shared/resume.js';
import { bounded, clean, escapeRe } from '../tailor/check.js';

export const STOCK_PHRASES = [
	'I am writing to express my interest',
	'I am writing to apply',
	'I am excited to apply',
	'I am thrilled to',
	'would be a great fit',
	'would be a perfect fit',
	'perfect candidate',
	'team player',
	'hit the ground running',
	'think outside the box',
	'results-driven',
	'detail-oriented',
	'passionate about',
	'To whom it may concern',
	'Thank you for your time and consideration',
	'I look forward to hearing from you',
] as const;

// Folds fullwidth letters, drops invisible characters (as the term check does), and treats
// curly apostrophes and "I'm" like "I am".
const normalize = (s: string) =>
	clean(s)
		.replace(/[‘’]/g, "'")
		.replace(/(?<![\p{L}\p{N}])I'm(?![\p{L}\p{N}])/giu, 'I am');

// A space or a hyphen (any kind: U+2010, the non-breaking U+2011) between words matches any run
// of them, so "results driven" and "results‑driven" read as "results-driven".
const GAP = '[\\s\\-\\u2010\\u2011]+';

const PATTERNS = STOCK_PHRASES.map((phrase) => ({
	phrase,
	re: bounded(
		phrase
			.split(/[\s-]+/)
			.map(escapeRe)
			.join(GAP),
		'iu',
	),
}));

/** The stock phrases in `text`, as listed, in list order. */
export function stockPhrases(text: string): string[] {
	const t = normalize(text);
	return PATTERNS.filter(({ re }) => re.test(t)).map(({ phrase }) => phrase);
}

/** The stock phrases in `text` as check issues. */
export const stock = (text: string): CheckIssue[] =>
	stockPhrases(text).map((term) => ({ kind: 'stock_phrase', term }));
