export type LoginLimiter = ReturnType<typeof createLoginLimiter>;

/**
 * Login back-off, per key (a username, or "setup"): the first `free` misses cost nothing, then
 * each miss doubles the wait before the next try (2 s, 4 s, 8 s…) up to `maxWaitMs`. A key left
 * alone for `forgetMs` starts over. Keyed by username, never by address: behind Tailscale Serve
 * and Docker every request comes from the same address, so an address key would let anyone lock
 * everyone out.
 */
// shortcut: in-memory, resets on restart; fine for single user, move to sqlite if multi-instance
export function createLoginLimiter({
	free = 3,
	baseMs = 1000,
	maxWaitMs = 15 * 60e3,
	forgetMs = 24 * 60 * 60e3,
} = {}) {
	const state = new Map<string, { fails: number; lastAt: number; until: number }>();

	return {
		/**
		 * Synchronously checks AND counts an attempt as a miss until `succeed` clears it, so
		 * parallel requests can't all slip past while their password checks are still running.
		 * A refused attempt isn't counted, so waiting it out is always enough.
		 */
		attempt(key: string) {
			const now = Date.now();
			const s = state.get(key);
			if (s && now < s.until)
				return { allowed: false, retryAfterSec: Math.ceil((s.until - now) / 1000) };
			const fails = s && now - s.lastAt < forgetMs ? s.fails + 1 : 1;
			const wait = fails <= free ? 0 : Math.min(baseMs * 2 ** (fails - free), maxWaitMs);
			state.set(key, { fails, lastAt: now, until: now + wait });
			// Guessed usernames each leave an entry: drop the forgotten ones now and then.
			if (state.size > 1000)
				for (const [k, v] of state) if (now - v.lastAt >= forgetMs) state.delete(k);
			return { allowed: true, retryAfterSec: 0 };
		},
		/** Whoever knows the password gains nothing from guessing: clear the counter. */
		succeed(key: string) {
			state.delete(key);
		},
	};
}
