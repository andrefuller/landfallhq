import { z } from 'zod';
import { GOOGLE_SCOPES } from '../../shared/google.js';
import type { Config } from '../config.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import { type Calendar, calendarClient } from './calendar.js';
import { type Gmail, gmailClient } from './gmail.js';
import { GoogleAuthError, googleRequest } from './request.js';

/**
 * Their own OAuth client, published "In production" but unverified (spec §4). Tokens live in the
 * `gmail_oauth` secret; nothing here logs or returns a token value.
 */

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
/** Refresh this long before the access token expires. */
const EARLY_MS = 60_000;

const storedTokens = z.object({
	refreshToken: z.string().min(1),
	accessToken: z.string(),
	expiresAt: z.number(),
	email: z.string(),
	scopes: z.array(z.string()),
	needsReconnect: z.boolean().optional(),
});
export type StoredTokens = z.infer<typeof storedTokens>;

const tokenReply = z.object({
	access_token: z.string().min(1),
	expires_in: z.number(),
	refresh_token: z.string().min(1).optional(),
	scope: z.string().optional(),
});

export const redirectUri = (config: Config) => `${config.publicOrigin}/api/google/callback`;

export function authUrl(clientId: string, redirect: string, state: string): string {
	const q = new URLSearchParams({
		client_id: clientId,
		redirect_uri: redirect,
		response_type: 'code',
		scope: GOOGLE_SCOPES.join(' '),
		access_type: 'offline',
		prompt: 'consent',
		state,
	});
	return `${AUTH_URL}?${q}`;
}

/** The client ID and secret, or null until both are set. */
export function clientOf(deps: Pick<Deps, 'db' | 'secrets'>) {
	const clientId = readSettings(deps.db).google.clientId;
	const clientSecret = deps.secrets.get('google_client_secret');
	return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function readTokens(deps: Pick<Deps, 'secrets'>): StoredTokens | null {
	const raw = deps.secrets.get('gmail_oauth');
	if (!raw) return null;
	try {
		const t = storedTokens.safeParse(JSON.parse(raw));
		return t.success ? t.data : null;
	} catch {
		return null;
	}
}

const writeTokens = (deps: Pick<Deps, 'secrets'>, t: StoredTokens) =>
	deps.secrets.set('gmail_oauth', JSON.stringify(t));

/** Token and revoke calls: no Bearer token, so `token` is never asked for. */
function oauthHttp(deps: Pick<Deps, 'googleFetch'>) {
	return googleRequest({
		fetch: deps.googleFetch ?? fetch,
		token: () => Promise.reject(new Error('oauth calls carry no token')),
	});
}

const nowOf = (deps: Pick<Deps, 'now'>) => (deps.now ?? Date.now)();

/** Trades the callback's code for tokens. The caller checks the scopes and stores them. */
export async function exchangeCode(deps: Deps, code: string) {
	const client = clientOf(deps);
	if (!client) throw new Error('google client not configured');
	const reply = tokenReply.parse(
		await oauthHttp(deps)({
			method: 'POST',
			url: TOKEN_URL,
			form: {
				grant_type: 'authorization_code',
				code,
				client_id: client.clientId,
				client_secret: client.clientSecret,
				redirect_uri: redirectUri(deps.config),
			},
		}),
	);
	// prompt=consent always returns one; without it the connection would die in an hour.
	if (!reply.refresh_token) throw new Error('google sent no refresh token');
	return {
		refreshToken: reply.refresh_token,
		accessToken: reply.access_token,
		expiresAt: nowOf(deps) + reply.expires_in * 1000,
		scopes: (reply.scope ?? '').split(' ').filter(Boolean),
	};
}

/** A Gmail client that uses `accessToken` as given, for reading the profile right after connecting. */
export function gmailWithToken(deps: Pick<Deps, 'googleFetch'>, accessToken: string): Gmail {
	return gmailClient(
		googleRequest({ fetch: deps.googleFetch ?? fetch, token: async () => accessToken }),
	);
}

/** Revokes `token` (a refresh or access token) at Google. Throws on failure. */
export async function revokeToken(deps: Pick<Deps, 'googleFetch'>, token: string): Promise<void> {
	await oauthHttp(deps)({ method: 'POST', url: REVOKE_URL, form: { token } });
}

/** Revokes the stored grant at Google. Throws on failure; Disconnect treats it as best effort. */
export async function revoke(deps: Deps): Promise<void> {
	const t = readTokens(deps);
	if (t) await revokeToken(deps, t.refreshToken);
}

/**
 * Marks the grant `refreshToken` belongs to as needing a reconnect. A reconnect may have stored a
 * new grant meanwhile: a failure of the old one says nothing about it, so it is left alone.
 */
export function markNeedsReconnect(deps: Pick<Deps, 'secrets'>, refreshToken?: string) {
	const t = readTokens(deps);
	if (!t || t.needsReconnect) return;
	if (refreshToken !== undefined && t.refreshToken !== refreshToken) return;
	writeTokens(deps, { ...t, needsReconnect: true });
}

/**
 * Gmail and Calendar clients for the connected account, or null when Google is not connected,
 * needs reconnecting, or the client is not configured. The access token is refreshed a minute
 * before it expires. A 401 from an API call gets one forced refresh and one retry. A refresh
 * answered `invalid_grant`, or a second 401 straight after a fresh token, marks the account
 * `needsReconnect` and the GoogleAuthError is rethrown, so every later call gets null until they
 * reconnects (Review Focus 1). The secret itself is kept.
 */
export function google(deps: Deps): { gmail: Gmail; calendar: Calendar } | null {
	const start = readTokens(deps);
	if (!start || start.needsReconnect || !clientOf(deps)) return null;

	const refresh = async (t: StoredTokens): Promise<string> => {
		const client = clientOf(deps);
		if (!client) throw new Error('google client not configured');
		let reply: z.infer<typeof tokenReply>;
		try {
			reply = tokenReply.parse(
				await oauthHttp(deps)({
					method: 'POST',
					url: TOKEN_URL,
					form: {
						grant_type: 'refresh_token',
						refresh_token: t.refreshToken,
						client_id: client.clientId,
						client_secret: client.clientSecret,
					},
				}),
			);
		} catch (e) {
			if (e instanceof GoogleAuthError) markNeedsReconnect(deps, t.refreshToken);
			throw e;
		}
		// Re-read: Disconnect, a parallel needsReconnect or a reconnect may have landed meanwhile.
		const now = readTokens(deps);
		if (!now || now.needsReconnect) throw new GoogleAuthError();
		if (now.refreshToken !== t.refreshToken) return now.accessToken;
		writeTokens(deps, {
			...now,
			accessToken: reply.access_token,
			expiresAt: nowOf(deps) + reply.expires_in * 1000,
			refreshToken: reply.refresh_token ?? now.refreshToken,
		});
		return reply.access_token;
	};

	/**
	 * The access token to use, and the grant it came from. `rejected` is the token a 401 just
	 * refused: if a concurrent call has already replaced it, the new one is used without another
	 * refresh; otherwise the refresh is forced.
	 */
	const token = async (rejected?: string): Promise<{ access: string; grant: string }> => {
		const t = readTokens(deps);
		if (!t || t.needsReconnect) throw new GoogleAuthError();
		const fresh = t.expiresAt - EARLY_MS >= nowOf(deps);
		if (fresh && (rejected === undefined || t.accessToken !== rejected)) {
			return { access: t.accessToken, grant: t.refreshToken };
		}
		return { access: await refresh(t), grant: t.refreshToken };
	};

	const http: ReturnType<typeof googleRequest> = async (r) => {
		// The token the last attempt sent; read through `sent()`, since the closure writes it.
		const last: { used?: { access: string; grant: string } } = {};
		const sent = () => last.used;
		const send = (rejected?: string) =>
			googleRequest({
				fetch: deps.googleFetch ?? fetch,
				token: async () => {
					last.used = await token(rejected);
					return last.used.access;
				},
			})(r);
		let rejected: string;
		try {
			return await send();
		} catch (e) {
			// Not a 401 we can recover from: a refused refresh is already marked, and a gone
			// secret stays gone.
			const u = sent();
			if (!(e instanceof GoogleAuthError) || !u) throw e;
			const t = readTokens(deps);
			if (!t || t.needsReconnect) throw e;
			rejected = u.access;
		}
		last.used = undefined;
		try {
			return await send(rejected);
		} catch (e) {
			const u = sent();
			if (e instanceof GoogleAuthError && u) markNeedsReconnect(deps, u.grant);
			throw e;
		}
	};
	return { gmail: gmailClient(http), calendar: calendarClient(http) };
}
