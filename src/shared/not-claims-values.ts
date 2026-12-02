// Zod-free: the browser imports these from here, not ./not-claims.js, so zod stays out of its bundle.

import type { NotClaim } from './not-claims.js';
import type { CheckIssue } from './resume.js';

export const canKeep = (i: CheckIssue): i is Exclude<CheckIssue, { kind: 'uncited' }> =>
	i.kind !== 'uncited';

export function isKept(list: readonly NotClaim[] | undefined, text: string, i: CheckIssue) {
	return (
		canKeep(i) &&
		!!list?.some((k) => k.text === text && k.term.toLowerCase() === i.term.toLowerCase())
	);
}

/** The issues that still block: all but the ones kept on this text. */
export const unkept = (issues: CheckIssue[], text: string, list?: readonly NotClaim[]) =>
	issues.filter((i) => !isKept(list, text, i));
