// The code check on a chat answer (spec: Ask anything). Every number must equal a number in the
// evidence, telling the user which job or offer to take is refused, and only sources the lookups
// returned are kept.
import type { ChatSource } from '../../shared/ask.js';
import { PLAN_NAME } from '../offers/weigh.js';
import { asciiDigits, numbersIn } from '../tailor/numbers.js';

const SPAN_UNIT = /\s+(?:years?|months?|decades?)$|\s*\+\s+(?:years?|months?|decades?)$/i;

// Only words that pick a job or offer for the user. Narrower than the Offers page's
// RECOMMEND_WORDS, so prep tips ("you should prepare", "pick a story") and quoted text pass.
const TAKE = new RegExp(
	[
		'recommend(?:s|ed|ing|ations?)?',
		String.raw`i['’]d\s+recommend`,
		String.raw`take\s+(?:the|this)\s+(?:offer|job|role)`,
		String.raw`accept\s+the`,
		String.raw`go\s+(?:with|for)`,
		String.raw`(?:better|best)\s+choice`,
		String.raw`you\s+should\s+(?:take|accept|choose|pick)`,
	]
		.map((w) => `(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`)
		.join('|'),
	'giu',
);

/**
 * What fails the check: the raw form of each number in `text` that no number in `evidence`
 * equals, and the words that tell the user which job or offer to take. Exact by value: no
 * tolerance, no free pass for 0 to 10. A plan name such as "401(k)" is not a number. Each is
 * named once, in lower case for words.
 */
export function checkAnswer(
	text: string,
	evidence: string,
): { numbers: string[]; words: string[] } {
	const answer = asciiDigits(text);
	const known = new Set(numbersIn(asciiDigits(evidence)).map((n) => n.value));
	const numbers = numbersIn(answer.replace(PLAN_NAME, (m) => ' '.repeat(m.length)))
		.filter((n) => Number.isNaN(n.value) || !known.has(n.value))
		.map((n) => n.raw.replace(SPAN_UNIT, ''));
	const words = [...answer.matchAll(TAKE)].map((m) => m[0].toLowerCase().replace(/\s+/g, ' '));
	return { numbers: [...new Set(numbers)], words: [...new Set(words)] };
}

/** The check's problems as one list: numbers, then `the words "go with"`. Empty means it passes. */
export function answerProblems(text: string, evidence: string): string[] {
	const { numbers, words } = checkAnswer(text, evidence);
	return [...numbers, ...words.map((w) => `the words "${w}"`)];
}

/** The claimed sources that the lookups returned, with their labels, in order, once each. */
export function keepSources(
	claimed: { kind: ChatSource['kind']; id: number; week?: string }[],
	seen: ChatSource[],
): ChatSource[] {
	const out = new Map<string, ChatSource>();
	for (const c of claimed) {
		// A DOL week is told apart by its week; without one, the first week seen.
		const hit = seen.find(
			(s) => s.kind === c.kind && s.id === c.id && (c.week === undefined || s.week === c.week),
		);
		const key = hit && `${hit.kind}:${hit.id}:${hit.week ?? ''}`;
		if (hit && key && !out.has(key)) out.set(key, hit);
	}
	return [...out.values()];
}
