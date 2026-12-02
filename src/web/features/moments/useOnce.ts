import { useState } from 'react';

const PREFIX = 'lf_moment:';

/** Whether a moment has played on this device. Blocked storage reads as "not yet". */
export function seenOnce(key: string): boolean {
	try {
		return localStorage.getItem(PREFIX + key) !== null;
	} catch {
		return false;
	}
}

/** Remembers that a moment played; true when it was stored. */
export function markOnce(key: string): boolean {
	try {
		localStorage.setItem(PREFIX + key, String(Date.now()));
		return true;
	} catch {
		return false;
	}
}

/** Forgets that a moment played, so it can play again. */
export function clearOnce(key: string) {
	try {
		localStorage.removeItem(PREFIX + key);
	} catch {
		// Nothing stored, nothing to forget.
	}
}

/** A moment that plays once per device, remembered under `lf_moment:{key}`. */
export function useOnce(key: string): { seen: boolean; mark(): void; clear(): void } {
	const [state, setState] = useState(() => ({ key, seen: seenOnce(key) }));
	const seen = state.key === key ? state.seen : seenOnce(key);
	return {
		seen,
		mark() {
			if (markOnce(key)) setState({ key, seen: true });
		},
		clear() {
			clearOnce(key);
			setState({ key, seen: false });
		},
	};
}
