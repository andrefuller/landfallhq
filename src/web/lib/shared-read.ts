import type { ContactListItem } from '../../shared/api';
import type { GoogleStatus } from '../../shared/google';
import { api, writeCount } from './api';

/** Long enough to cover a page's worth of reads; short enough to pick up a change from elsewhere. */
const FRESH_MS = 60_000;

type Entry = { at: number; writes: number; read: Promise<unknown> };
const entries = new Map<string, Entry>();

/**
 * A GET shared by everything on screen that asks for it: callers at the same time get one
 * request between them. A read is reused until any write is sent (a save here may have changed
 * it) or a minute passes (a change from another device or the server's own jobs). A failed read
 * isn't kept: the next caller asks again.
 */
export function sharedRead<T>(path: string): Promise<T> {
	const now = Date.now();
	const entry = entries.get(path);
	if (entry && entry.writes === writeCount() && now - entry.at < FRESH_MS)
		return entry.read as Promise<T>;
	const read = api.get<T>(path);
	const mine: Entry = { at: now, writes: writeCount(), read };
	entries.set(path, mine);
	read.catch(() => {
		if (entries.get(path) === mine) entries.delete(path);
	});
	return read;
}

/** `/api/google/status`, shared: the shell, the job panel and the mail card all read it. */
export const getGoogleStatus = () => sharedRead<GoogleStatus>('/api/google/status');

/** `/api/contacts`, shared: the job panel's People tab and every contact picker read it. */
export const getContacts = () =>
	sharedRead<{ contacts: ContactListItem[] }>('/api/contacts').then((r) => r.contacts ?? []);

/** Forgets every read: for tests, whose mocks change between cases. */
export function resetSharedReads() {
	entries.clear();
}
