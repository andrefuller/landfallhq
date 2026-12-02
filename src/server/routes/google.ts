import { randomBytes } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { Hono, type MiddlewareHandler } from 'hono';
import {
	type GoogleConnectError,
	type GoogleStatus,
	googleClientBody,
	REQUIRED_SCOPES,
	type RunSummary,
} from '../../shared/google.js';
import { mailUsesOllama, ollamaReadyNow } from '../ai/ollama.js';
import { AUDIT_KEY } from '../audit/scan.js';
import { CALENDAR_ID_KEY, CALENDAR_SYNC_KEY, dropCalendarLinks } from '../calendar-sync/sync.js';
import { scheduleState, syncState } from '../db/schema.js';
import {
	authUrl,
	clientOf,
	exchangeCode,
	gmailWithToken,
	google,
	markNeedsReconnect,
	readTokens,
	redirectUri,
	revoke,
	revokeToken,
} from '../google/oauth.js';
import { GoogleAuthError, GoogleHttpError } from '../google/request.js';
import type { AppEnv, Deps } from '../http/context.js';
import { HISTORY_KEY, LAST_CHECK_KEY } from '../mail/check.js';
import { JOB, JOB_NAMES } from '../schedule/names.js';
import { readSettings, writeSettingKey } from '../settings.js';

const STATE_TTL_MS = 10 * 60_000;
const DONE = '/settings/google';

/** The Google account the stored cursors and links belong to; kept across Disconnect. */
export const ACCOUNT_KEY = 'google_account';

/**
 * Another Google account was connected (Ruling 34): the old account's Gmail cursor, last check,
 * audit scan and Calendar token and links mean nothing in the new one. Links are dropped the way
 * a calendar change drops them, so no interview is cancelled.
 */
function switchAccount(db: Deps['db'], connected: string | null, email: string, at: number) {
	db.transaction((tx) => {
		const last =
			tx.select().from(syncState).where(eq(syncState.key, ACCOUNT_KEY)).get()?.value ?? connected;
		if (last !== null && last.toLowerCase() !== email.toLowerCase()) {
			dropCalendarLinks(tx, at);
			tx.delete(syncState)
				.where(
					inArray(syncState.key, [
						HISTORY_KEY,
						LAST_CHECK_KEY,
						CALENDAR_SYNC_KEY,
						CALENDAR_ID_KEY,
						AUDIT_KEY,
					]),
				)
				.run();
		}
		tx.insert(syncState)
			.values({ key: ACCOUNT_KEY, value: email, updatedAt: at })
			.onConflictDoUpdate({ target: syncState.key, set: { value: email, updatedAt: at } })
			.run();
	});
}

const escapeHtml = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The session cookie is SameSite=Strict, so the redirect from accounts.google.com (a cross-site
 * navigation) arrives without it. Without a session, answer once with a same-origin page that
 * reloads the callback: that navigation starts on our own site, so the browser sends the cookie.
 * It does nothing else (no state is read or spent); the callback itself stays behind requireAuth.
 * `bounced=1` stops a second hop: when they really are logged out it redirects to the logged_out
 * message. Mounted before requireAuth.
 */
export const googleCallbackBounce: MiddlewareHandler<AppEnv> = async (c, next) => {
	if (c.req.method !== 'GET' || c.get('userId') !== undefined) return next();
	// Already bounced and still no session: they really are logged out. Send them to the login page
	// with a message instead of the 401 JSON. No state is read or spent.
	if (c.req.query('bounced')) return c.redirect('/settings/google?error=logged_out', 302);
	const u = new URL(c.req.url);
	u.searchParams.set('bounced', '1');
	const target = escapeHtml(u.pathname + u.search);
	return c.html(
		`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${target}"><title>Connecting Google</title><p>Connecting Google…</p>`,
	);
};

export function googleRoutes(deps: Deps) {
	const { db, secrets, config } = deps;
	const now = () => (deps.now ?? Date.now)();
	const app = new Hono<AppEnv>();
	/** One-time `state` values from Connect, each good for 10 minutes. In memory only. */
	const states = new Map<string, number>();

	const runOf = (r: typeof scheduleState.$inferSelect): RunSummary => ({
		job: r.job,
		lastRunAt: r.lastRunAt,
		outcome: r.lastOutcome,
		counts: r.lastCounts,
		error: r.lastError,
		lastFound:
			r.lastFoundAt !== null && r.lastFoundCounts !== null
				? { at: r.lastFoundAt, counts: r.lastFoundCounts }
				: null,
	});

	/** Each job that has run, in JOB order (anything else after). The audit scan shows on the DOL page. */
	const lastRuns = (): RunSummary[] => {
		const rank = (job: string) => {
			const i = (JOB_NAMES as readonly string[]).indexOf(job);
			return i === -1 ? JOB_NAMES.length : i;
		};
		return db
			.select()
			.from(scheduleState)
			.all()
			.filter((r) => r.job !== JOB.audit)
			.sort((a, b) => rank(a.job) - rank(b.job) || a.job.localeCompare(b.job))
			.map(runOf);
	};

	const status = (): GoogleStatus => {
		const t = readTokens(deps);
		return {
			configured: clientOf(deps) !== null,
			connected: t !== null,
			needsReconnect: t?.needsReconnect === true,
			email: t?.email ?? null,
			redirectUri: redirectUri(config),
			scopes: t?.scopes ?? [],
			lastRuns: lastRuns(),
			// Only meaningful while replies are read by Ollama; null (not known) otherwise.
			ollamaReady: mailUsesOllama(deps) ? ollamaReadyNow(deps) : null,
		};
	};

	app.get('/status', (c) => c.json(status()));

	/** Starts one job now, whether due or not, without holding the request; status shows the run. */
	app.post('/run/:job', (c) => {
		const { scheduler } = deps;
		if (!scheduler) return c.json({ error: 'no_scheduler' }, 409);
		const name = c.req.param('job');
		if (!scheduler.has(name)) return c.json({ error: 'not_found' }, 404);
		if (scheduler.running(name)) return c.json({ error: 'conflict' }, 409);
		scheduler.kick(name);
		return c.json({ started: true }, 202);
	});

	app.put('/client', async (c) => {
		const body = googleClientBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const google = readSettings(db).google;
		// Tokens are bound to the client that issued them: another client can't refresh them.
		if (google.clientId !== body.data.clientId) markNeedsReconnect(deps);
		writeSettingKey(db, 'google', { ...google, clientId: body.data.clientId }, now());
		if (body.data.clientSecret) secrets.set('google_client_secret', body.data.clientSecret);
		return c.body(null, 204);
	});

	app.post('/connect', (c) => {
		const client = clientOf(deps);
		if (!client) return c.json({ error: 'bad_request' }, 400);
		const t = now();
		for (const [s, exp] of states) if (exp <= t) states.delete(s);
		const state = randomBytes(24).toString('base64url');
		states.set(state, t + STATE_TTL_MS);
		return c.json({ url: authUrl(client.clientId, redirectUri(config), state) });
	});

	app.get('/callback', async (c) => {
		const fail = (code: GoogleConnectError) => c.redirect(`${DONE}?error=${code}`, 302);
		const state = c.req.query('state') ?? '';
		const exp = states.get(state);
		states.delete(state);
		if (exp === undefined || exp <= now()) return fail('state');
		const code = c.req.query('code');
		if (c.req.query('error') || !code) return fail('denied');

		let tokens: Awaited<ReturnType<typeof exchangeCode>>;
		try {
			tokens = await exchangeCode(deps, code);
		} catch {
			return fail('exchange');
		}
		if (!REQUIRED_SCOPES.every((s) => tokens.scopes.includes(s))) {
			// Don't leave a grant we won't use at Google. Best effort.
			await revokeToken(deps, tokens.refreshToken).catch(() => {});
			return fail('scopes');
		}
		let email: string;
		try {
			email = (await gmailWithToken(deps, tokens.accessToken).profile()).email;
		} catch (e) {
			// Status only: never the token or the response body.
			const why = e instanceof GoogleHttpError ? `HTTP ${e.status}` : (e as Error)?.name;
			console.error(`landfallhq: google connect: Gmail profile failed (${why})`);
			return fail('profile');
		}
		// Before the new tokens, so no job runs on the old account's cursors meanwhile.
		switchAccount(db, readTokens(deps)?.email ?? null, email, now());
		secrets.set('gmail_oauth', JSON.stringify({ ...tokens, email }));
		return c.redirect(`${DONE}?connected=1`, 302);
	});

	app.post('/disconnect', async (c) => {
		try {
			await revoke(deps);
		} catch {
			// Best effort: they may already have removed access at Google.
		}
		if (secrets.get('gmail_oauth') !== null) secrets.remove('gmail_oauth');
		return c.body(null, 204);
	});

	app.get('/send-as', async (c) => {
		const g = google(deps);
		if (!g) {
			const code = readTokens(deps) ? 'google_reconnect' : 'google_not_connected';
			return c.json({ error: code }, 409);
		}
		try {
			return c.json({ addresses: await g.gmail.sendAs() });
		} catch (e) {
			if (e instanceof GoogleAuthError) return c.json({ error: 'google_reconnect' }, 409);
			return c.json({ error: 'fetch_failed' }, 502);
		}
	});

	return app;
}
