import type { Settings } from '../../shared/api';
import { resetSharedReads, sharedRead } from './shared-read';

let last: Settings | null = null;

/**
 * `/api/settings`, shared (see `sharedRead`): the shell, the page and its cards all read it at
 * once, so they get one request between them.
 */
export function getSettings(): Promise<Settings> {
	const read = sharedRead<Settings>('/api/settings');
	read.then(
		(s) => {
			last = s;
		},
		() => {},
	);
	return read;
}

/** The last settings read, if any: a first render can use it (the time zone, say) without waiting. */
export const lastSettings = () => last;

/**
 * The DOL time zone, from the last settings read: the browser's before any. Dates and times
 * start in it, so a page opened after the first read doesn't show them in one zone, then jump.
 */
export const knownTimeZone = () =>
	last?.dol?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Forgets everything: for tests, whose mocks change between cases. */
export function resetSettingsCache() {
	resetSharedReads();
	last = null;
}
