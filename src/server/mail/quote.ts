import type { Signal } from '../../shared/mail.js';

/** Word-for-word checks on what the AI quotes from an email (spec §2: it states nothing the email doesn't). */

/** Lower-cased, whitespace collapsed and trimmed: how quotes and task titles are compared. */
export const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** True when `evidence` is quoted word for word (spacing and case aside) from the subject or text. */
export function quotedIn(evidence: string, subject: string, text: string): boolean {
	const e = squash(evidence);
	return e !== '' && squash(`${subject}\n${text}`).includes(e);
}

/** Shorter than this, a quote ("offer", "no") is a word, not evidence for a signal. */
export const MIN_EVIDENCE = 8;

/**
 * The signal, only when its evidence is quoted word for word from the subject or text and is at
 * least MIN_EVIDENCE characters (spacing collapsed).
 */
export function acceptSignal(
	out: { signal: Signal; evidence: string },
	subject: string,
	text: string,
): Signal {
	if (out.signal === 'none' || squash(out.evidence).length < MIN_EVIDENCE) return 'none';
	return quotedIn(out.evidence, subject, text) ? out.signal : 'none';
}
