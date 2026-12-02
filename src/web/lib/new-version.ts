/**
 * After a rebuild, a tab left open still names the old build's page files, which are gone (they
 * 404), so the next page it opens fails to load. Reloading fetches the new index.html (served
 * no-cache) and with it the new files; the address already says which page they were opening.
 */

const KEY = 'lfq.newVersionReloadAt';
/** A second failure this soon after one reload isn't an old tab: the server is down, say. */
const AGAIN_MS = 10_000;

let reloading = false;
/** True once a reload has started: the page's error can wait quietly for it. */
export const reloadPending = () => reloading;

/** Reloads once for a newer build; false (no reload) if one just happened or can't be recorded. */
export function reloadForNewVersion(now = Date.now(), reload = () => window.location.reload()) {
	if (reloading) return true;
	try {
		const last = Number(sessionStorage.getItem(KEY)) || 0;
		if (now - last < AGAIN_MS) return false;
		sessionStorage.setItem(KEY, String(now));
	} catch {
		// Without storage a reload can't tell it already tried: no loop, so no reload.
		return false;
	}
	reloading = true;
	reload();
	return true;
}

/** Vite's event for a page file (or its CSS) that failed to load. The error still reaches the page. */
export function watchForNewVersion(reload = () => window.location.reload()) {
	window.addEventListener('vite:preloadError', () => {
		reloadForNewVersion(Date.now(), reload);
	});
}

/** For tests. */
export function resetNewVersion() {
	reloading = false;
}
