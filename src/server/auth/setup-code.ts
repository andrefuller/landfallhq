import { randomInt, timingSafeEqual } from 'node:crypto';

// No 0/O, 1/I/L: the code is read off a log and typed by hand.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A one-time code, `XXXX-XXXX`, that proves the person creating the first account can read the server log. */
export function newSetupCode(): string {
	const chars = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]);
	return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

const normalize = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function sameSetupCode(expected: string, given: string): boolean {
	const a = Buffer.from(normalize(expected));
	const b = Buffer.from(normalize(given));
	return a.length === b.length && timingSafeEqual(a, b);
}
