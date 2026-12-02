import { describe, expect, it } from 'vitest';
import { GOOGLE_SCOPES } from '../../shared/google.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import { setting } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { authUrl, google, readTokens, type StoredTokens } from './oauth.js';
import { GoogleAuthError } from './request.js';

const NOW = Date.UTC(2026, 10, 9, 12);

type Seen = { url: string; method: string; body: string; auth: string | null };

/** A fake Google: `reply(url)` answers each call; every call is recorded. */
function fakeFetch(reply: (url: string) => { status?: number; body: unknown }) {
	const seen: Seen[] = [];
	const f = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		const headers = new Headers(init?.headers);
		seen.push({
			url,
			method: init?.method ?? 'GET',
			body: String(init?.body ?? ''),
			auth: headers.get('authorization'),
		});
		const r = reply(url);
		return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
	}) as typeof fetch;
	return { f, seen };
}

function setup(reply: (url: string) => { status?: number; body: unknown }) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	const { f, seen } = fakeFetch(reply);
	const deps: Deps = {
		db,
		config: loadConfig({
			LANDFALL_SECRET_KEY: keyA.toString('base64'),
			PUBLIC_ORIGIN: 'http://localhost:8090',
		}),
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		googleFetch: f,
	};
	db.insert(setting)
		.values({ key: 'google', value: JSON.stringify({ clientId: 'cid' }), updatedAt: NOW })
		.run();
	secrets.set('google_client_secret', 'csecret');
	const store = (t: Partial<StoredTokens> = {}) =>
		secrets.set(
			'gmail_oauth',
			JSON.stringify({
				refreshToken: 'r-1',
				accessToken: 'a-1',
				expiresAt: NOW + 3_600_000,
				email: 'casey@example.com',
				scopes: [...GOOGLE_SCOPES],
				...t,
			}),
		);
	return { deps, secrets, seen, store };
}

const PROFILE = { emailAddress: 'casey@example.com', historyId: '9' };

describe('authUrl', () => {
	it('asks for exactly the four scopes, offline access and a fresh consent', () => {
		const u = new URL(authUrl('cid', 'http://localhost:8090/api/google/callback', 'st-1'));
		expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
		const q = u.searchParams;
		expect(q.get('scope')).toBe(
			'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events openid email',
		);
		expect(q.get('access_type')).toBe('offline');
		expect(q.get('prompt')).toBe('consent');
		expect(q.get('redirect_uri')).toBe('http://localhost:8090/api/google/callback');
		expect(q.get('state')).toBe('st-1');
		expect(q.get('client_id')).toBe('cid');
		expect(q.get('response_type')).toBe('code');
	});
});

describe('google(deps)', () => {
	it('is null when not connected or not configured', () => {
		const { deps, secrets, store } = setup(() => ({ body: {} }));
		expect(google(deps)).toBeNull();
		store();
		expect(google(deps)).not.toBeNull();
		secrets.remove('google_client_secret');
		expect(google(deps)).toBeNull();
	});

	it('uses the stored access token while it has more than a minute left', async () => {
		const { deps, seen, store } = setup(() => ({ body: PROFILE }));
		store({ expiresAt: NOW + 61_000 });
		expect(await google(deps)?.gmail.profile()).toEqual({
			email: 'casey@example.com',
			historyId: '9',
		});
		expect(seen.map((s) => s.url)).toEqual([
			'https://gmail.googleapis.com/gmail/v1/users/me/profile',
		]);
		expect(seen[0]?.auth).toBe('Bearer a-1');
	});

	it('refreshes within a minute of expiry and stores the new access token', async () => {
		const { deps, seen, store, secrets } = setup((url) =>
			url.startsWith('https://oauth2.googleapis.com/token')
				? { body: { access_token: 'a-2', expires_in: 3599, token_type: 'Bearer' } }
				: { body: PROFILE },
		);
		store({ expiresAt: NOW + 59_000 });
		await google(deps)?.gmail.profile();
		expect(seen.map((s) => s.url)).toEqual([
			'https://oauth2.googleapis.com/token',
			'https://gmail.googleapis.com/gmail/v1/users/me/profile',
		]);
		const form = new URLSearchParams(seen[0]?.body);
		expect(Object.fromEntries(form)).toEqual({
			grant_type: 'refresh_token',
			refresh_token: 'r-1',
			client_id: 'cid',
			client_secret: 'csecret',
		});
		expect(seen[0]?.auth).toBeNull();
		expect(seen[1]?.auth).toBe('Bearer a-2');
		const t = readTokens(deps);
		expect(t).toMatchObject({
			accessToken: 'a-2',
			refreshToken: 'r-1',
			expiresAt: NOW + 3_599_000,
		});
		expect(secrets.get('gmail_oauth')).not.toBeNull();
	});

	// Review Focus 1.
	it('a refresh answered invalid_grant marks needsReconnect, keeps the secret, and pauses Google', async () => {
		const { deps, seen, store, secrets } = setup(() => ({
			status: 400,
			body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
		}));
		store({ expiresAt: NOW - 1 });
		const g = google(deps);
		await expect(g?.gmail.profile()).rejects.toBeInstanceOf(GoogleAuthError);
		expect(seen).toHaveLength(1);
		expect(google(deps)).toBeNull();
		expect(readTokens(deps)?.needsReconnect).toBe(true);
		expect(secrets.get('gmail_oauth')).not.toBeNull();
		expect(readTokens(deps)?.refreshToken).toBe('r-1');
	});

	// Ruling 7: one forced refresh and one retry, then give up.
	it('a 401 from Gmail refreshes once and retries once; success leaves the account connected', async () => {
		let profiles = 0;
		const { deps, seen, store } = setup((url) => {
			if (url.startsWith('https://oauth2.googleapis.com/token'))
				return { body: { access_token: 'a-2', expires_in: 3599 } };
			profiles++;
			return profiles === 1 ? { status: 401, body: {} } : { body: PROFILE };
		});
		store();
		expect(await google(deps)?.gmail.profile()).toEqual({
			email: 'casey@example.com',
			historyId: '9',
		});
		expect(seen.map((s) => [s.url, s.auth])).toEqual([
			['https://gmail.googleapis.com/gmail/v1/users/me/profile', 'Bearer a-1'],
			['https://oauth2.googleapis.com/token', null],
			['https://gmail.googleapis.com/gmail/v1/users/me/profile', 'Bearer a-2'],
		]);
		expect(readTokens(deps)?.needsReconnect).toBeUndefined();
		expect(readTokens(deps)?.accessToken).toBe('a-2');
	});

	it('a 401 again straight after a fresh token marks needsReconnect, with no loop', async () => {
		const { deps, seen, store } = setup((url) =>
			url.startsWith('https://oauth2.googleapis.com/token')
				? { body: { access_token: 'a-2', expires_in: 3599 } }
				: { status: 401, body: {} },
		);
		store();
		await expect(google(deps)?.gmail.profile()).rejects.toBeInstanceOf(GoogleAuthError);
		expect(seen.map((s) => s.url)).toEqual([
			'https://gmail.googleapis.com/gmail/v1/users/me/profile',
			'https://oauth2.googleapis.com/token',
			'https://gmail.googleapis.com/gmail/v1/users/me/profile',
		]);
		expect(readTokens(deps)?.needsReconnect).toBe(true);
		expect(google(deps)).toBeNull();
	});

	it('after a 401, a token another call refreshed meanwhile is used without a second refresh', async () => {
		const ctx: { on401?: () => void } = {};
		let profiles = 0;
		const { deps, seen, store } = setup((url) => {
			if (url.startsWith('https://oauth2.googleapis.com/token'))
				return { body: { access_token: 'a-3', expires_in: 3599 } };
			profiles++;
			if (profiles === 1) {
				ctx.on401?.();
				return { status: 401, body: {} };
			}
			return { body: PROFILE };
		});
		store();
		// A concurrent call refreshed while this one's request was out.
		ctx.on401 = () => store({ accessToken: 'a-2' });
		expect(await google(deps)?.gmail.profile()).toEqual({
			email: 'casey@example.com',
			historyId: '9',
		});
		expect(seen.map((s) => [s.url, s.auth])).toEqual([
			['https://gmail.googleapis.com/gmail/v1/users/me/profile', 'Bearer a-1'],
			['https://gmail.googleapis.com/gmail/v1/users/me/profile', 'Bearer a-2'],
		]);
		expect(readTokens(deps)?.needsReconnect).toBeUndefined();
	});

	it('invalid_grant for the old refresh token after a reconnect leaves the new connection alone', async () => {
		const ctx: { onToken?: () => void } = {};
		const { deps, store } = setup((url) => {
			if (url.startsWith('https://oauth2.googleapis.com/token')) {
				ctx.onToken?.();
				return { status: 400, body: { error: 'invalid_grant' } };
			}
			return { body: PROFILE };
		});
		store({ expiresAt: NOW - 1 });
		// They reconnect while the old token's refresh is out.
		ctx.onToken = () => store({ refreshToken: 'r-2', accessToken: 'a-9' });
		await expect(google(deps)?.gmail.profile()).rejects.toBeInstanceOf(GoogleAuthError);
		expect(readTokens(deps)).toMatchObject({ refreshToken: 'r-2', accessToken: 'a-9' });
		expect(readTokens(deps)?.needsReconnect).toBeUndefined();
		expect(google(deps)).not.toBeNull();
	});

	// Ruling 9: the refresh write-back re-reads the secret first.
	it('Disconnect during a refresh: the secret stays gone and the call fails', async () => {
		const ctx: { onToken?: () => void } = {};
		const { deps, seen, store, secrets } = setup((url) => {
			if (url.startsWith('https://oauth2.googleapis.com/token')) {
				ctx.onToken?.();
				return { body: { access_token: 'a-2', expires_in: 3599 } };
			}
			return { body: PROFILE };
		});
		store({ expiresAt: NOW - 1 });
		ctx.onToken = () => secrets.remove('gmail_oauth');
		await expect(google(deps)?.gmail.profile()).rejects.toBeInstanceOf(GoogleAuthError);
		expect(secrets.get('gmail_oauth')).toBeNull();
		expect(seen.map((s) => s.url)).toEqual(['https://oauth2.googleapis.com/token']);
	});

	it('needsReconnect set during a refresh stays set', async () => {
		const ctx: { onToken?: () => void } = {};
		const { deps, seen, store } = setup((url) => {
			if (url.startsWith('https://oauth2.googleapis.com/token')) {
				ctx.onToken?.();
				return { body: { access_token: 'a-2', expires_in: 3599 } };
			}
			return { body: PROFILE };
		});
		store({ expiresAt: NOW - 1 });
		ctx.onToken = () => store({ expiresAt: NOW - 1, needsReconnect: true });
		await expect(google(deps)?.gmail.profile()).rejects.toBeInstanceOf(GoogleAuthError);
		expect(readTokens(deps)).toMatchObject({ needsReconnect: true, accessToken: 'a-1' });
		expect(seen.map((s) => s.url)).toEqual(['https://oauth2.googleapis.com/token']);
	});
});
