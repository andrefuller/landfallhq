import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { GoogleStatus } from '../../shared/google.js';
import { createApp } from '../app.js';
import { AUDIT_KEY } from '../audit/scan.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { CALENDAR_ID_KEY, CALENDAR_SYNC_KEY } from '../calendar-sync/sync.js';
import { loadConfig } from '../config.js';
import { calendarRemoval, interview, setting, syncState } from '../db/schema.js';
import { readTokens } from '../google/oauth.js';
import { createJob } from '../jobs/repo.js';
import { HISTORY_KEY, LAST_CHECK_KEY } from '../mail/check.js';
import { createScheduler, type Job } from '../schedule/scheduler.js';
import { createSecretStore } from '../secrets.js';
import { readSettings } from '../settings.js';
import { keyA, mailOnOllama, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 9, 12);
const GRANTED =
	'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events openid https://www.googleapis.com/auth/userinfo.email';

type Reply = { status?: number; body: unknown };

async function setup(
	opts: {
		scope?: string;
		revoke?: Reply;
		refresh?: Reply;
		jobs?: Job[];
		ollama?: boolean | 'hang';
		/** Leave mail_triage on its Claude default. */
		claudeMail?: boolean;
	} = {},
) {
	const db = tempDb();
	if (!opts.claudeMail) mailOnOllama(db);
	await createUser(db, 'casey', 'correct-horse-battery');
	const secrets = createSecretStore(db, keyA);
	const seen: { url: string; body: string }[] = [];
	/** The account Google says is connecting. */
	const who = { email: 'casey@example.com' };
	const googleFetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		seen.push({ url, body: String(init?.body ?? '') });
		let r: Reply = { status: 404, body: {} };
		if (
			url === 'https://oauth2.googleapis.com/token' &&
			opts.refresh &&
			String(init?.body).includes('grant_type=refresh_token')
		)
			r = opts.refresh;
		else if (url === 'https://oauth2.googleapis.com/token')
			r = {
				body: {
					access_token: 'a-1',
					refresh_token: 'r-1',
					expires_in: 3599,
					scope: opts.scope ?? GRANTED,
					token_type: 'Bearer',
				},
			};
		else if (url === 'https://oauth2.googleapis.com/revoke') r = opts.revoke ?? { body: {} };
		else if (url.endsWith('/users/me/profile'))
			r = { body: { emailAddress: who.email, historyId: '1' } };
		else if (url.endsWith('/settings/sendAs'))
			r = {
				body: {
					sendAs: [{ sendAsEmail: 'casey@example.com' }, { sendAsEmail: 'casey@work.example' }],
				},
			};
		return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
	}) as typeof fetch;
	const pings: string[] = [];
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		googleFetch,
		providerFetch: (async (url: string | URL | Request) => {
			pings.push(String(url));
			return opts.ollama === 'hang'
				? new Promise<Response>(() => {})
				: opts.ollama
					? new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }))
					: new Response('{}', { status: 503 });
		}) as typeof fetch,
		scheduler: opts.jobs
			? createScheduler({ db, jobs: opts.jobs, now: () => NOW, tz: () => 'America/New_York' })
			: undefined,
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	/** A top-level navigation from accounts.google.com: no Origin header. */
	const navigate = (path: string, withCookie = true) =>
		app.request(path, {
			headers: {
				'sec-fetch-site': 'cross-site',
				'sec-fetch-mode': 'navigate',
				...(withCookie ? { cookie } : {}),
			},
		});
	const status = async () =>
		(await (await send('GET', '/api/google/status')).json()) as GoogleStatus;
	const configure = () =>
		send('PUT', '/api/google/client', {
			clientId: 'cid.apps.googleusercontent.com',
			clientSecret: 's',
		});
	const connect = async () => {
		const res = await send('POST', '/api/google/connect');
		expect(res.status).toBe(200);
		const { url } = (await res.json()) as { url: string };
		return new URL(url).searchParams.get('state') ?? '';
	};
	const deps = {
		db,
		secrets,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		limiter: createLoginLimiter(),
		now: () => NOW,
		googleFetch,
	};
	return { app, db, secrets, seen, pings, send, navigate, status, configure, connect, deps, who };
}

describe('google client and status', () => {
	it('starts unconfigured, with the redirect address for PUBLIC_ORIGIN', async () => {
		const { status } = await setup();
		expect(await status()).toEqual({
			configured: false,
			connected: false,
			needsReconnect: false,
			email: null,
			redirectUri: 'http://localhost:8090/api/google/callback',
			scopes: [],
			lastRuns: [],
			// Not known yet: asked in the background (final review C).
			ollamaReady: null,
		});
	});

	it('says whether Ollama is ready for mail, once the background ping answers', async () => {
		const ready = await setup({ ollama: true });
		await vi.waitFor(async () => expect((await ready.status()).ollamaReady).toBe(true));
		const down = await setup({ ollama: false });
		await vi.waitFor(async () => expect((await down.status()).ollamaReady).toBe(false));
	});

	it('reports no Ollama state, and never pings it, while replies are read by Claude', async () => {
		const { status, pings } = await setup({ claudeMail: true, ollama: false });
		expect((await status()).ollamaReady).toBeNull();
		expect((await status()).ollamaReady).toBeNull();
		expect(pings).toEqual([]);
	});

	it('answers without waiting on an Ollama that never replies (final review C)', async () => {
		const { status } = await setup({ ollama: 'hang' });
		expect((await status()).ollamaReady).toBeNull();
		expect((await status()).ollamaReady).toBeNull();
	});

	it('PUT /client stores the ID in settings and the secret encrypted', async () => {
		const { configure, status, db, secrets, send } = await setup();
		expect((await configure()).status).toBe(204);
		expect(readSettings(db).google.clientId).toBe('cid.apps.googleusercontent.com');
		expect(secrets.get('google_client_secret')).toBe('s');
		expect((await status()).configured).toBe(true);
		// The ID alone keeps the stored secret.
		expect((await send('PUT', '/api/google/client', { clientId: 'other' })).status).toBe(204);
		expect(secrets.get('google_client_secret')).toBe('s');
		expect((await send('PUT', '/api/google/client', { clientId: '' })).status).toBe(400);
	});

	it('PUT /client stamps the setting with the app clock', async () => {
		const { configure, db } = await setup();
		await configure();
		const row = db.select().from(setting).where(eq(setting.key, 'google')).get();
		expect(row?.updatedAt).toBe(NOW);
	});

	it('changing the client ID while connected asks for a reconnect; the same ID does not', async () => {
		const { configure, connect, navigate, send, status, deps } = await setup();
		await configure();
		const state = await connect();
		await navigate(`/api/google/callback?code=c-1&state=${state}`);
		expect(await configure()).toHaveProperty('status', 204);
		expect((await status()).needsReconnect).toBe(false);
		await send('PUT', '/api/google/client', { clientId: '  cid.apps.googleusercontent.com ' });
		expect((await status()).needsReconnect).toBe(false);
		await send('PUT', '/api/google/client', { clientId: 'other.apps.googleusercontent.com' });
		expect((await status()).needsReconnect).toBe(true);
		expect(readTokens(deps)?.needsReconnect).toBe(true);
	});

	it('connect needs a configured client', async () => {
		const { send } = await setup();
		expect((await send('POST', '/api/google/connect')).status).toBe(400);
	});

	it('the status never carries a token', async () => {
		const { configure, connect, navigate, send } = await setup();
		await configure();
		const state = await connect();
		await navigate(`/api/google/callback?code=c-1&state=${state}`);
		const text = await (await send('GET', '/api/google/status')).text();
		expect(text).not.toMatch(/a-1|r-1|"s"/);
		expect(JSON.parse(text)).toMatchObject({ connected: true, email: 'casey@example.com' });
	});
});

describe('GET /api/google/callback', () => {
	it('an unknown state redirects to ?error=state and stores nothing', async () => {
		const { configure, connect, navigate, secrets, seen } = await setup();
		await configure();
		await connect();
		const res = await navigate('/api/google/callback?code=c-1&state=forged');
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('/settings/google?error=state');
		expect(secrets.get('gmail_oauth')).toBeNull();
		expect(seen).toHaveLength(0);
	});

	it('a granted scope without calendar.events revokes that grant and redirects to ?error=scopes', async () => {
		const { configure, connect, navigate, secrets, seen } = await setup({
			scope: 'https://www.googleapis.com/auth/gmail.modify openid',
		});
		await configure();
		const res = await navigate(`/api/google/callback?code=c-1&state=${await connect()}`);
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('/settings/google?error=scopes');
		expect(secrets.get('gmail_oauth')).toBeNull();
		expect(seen.map((s) => s.url)).toEqual([
			'https://oauth2.googleapis.com/token',
			'https://oauth2.googleapis.com/revoke',
		]);
		expect(Object.fromEntries(new URLSearchParams(seen[1]?.body))).toEqual({ token: 'r-1' });
	});

	it('a partial grant still redirects to ?error=scopes when revoke fails', async () => {
		const { configure, connect, navigate, secrets } = await setup({
			scope: 'https://www.googleapis.com/auth/gmail.modify openid',
			revoke: { status: 500, body: {} },
		});
		await configure();
		const res = await navigate(`/api/google/callback?code=c-1&state=${await connect()}`);
		expect(res.headers.get('location')).toBe('/settings/google?error=scopes');
		expect(secrets.get('gmail_oauth')).toBeNull();
	});

	it('Google sending back an error redirects to ?error=denied', async () => {
		const { configure, connect, navigate } = await setup();
		await configure();
		const res = await navigate(`/api/google/callback?error=access_denied&state=${await connect()}`);
		expect(res.headers.get('location')).toBe('/settings/google?error=denied');
	});

	it('a good callback stores gmail_oauth with the profile email, and the state works once', async () => {
		const { configure, connect, navigate, deps, seen, status } = await setup();
		await configure();
		const state = await connect();
		const res = await navigate(`/api/google/callback?code=c-1&state=${state}`);
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('/settings/google?connected=1');
		expect(readTokens(deps)).toEqual({
			refreshToken: 'r-1',
			accessToken: 'a-1',
			expiresAt: NOW + 3_599_000,
			email: 'casey@example.com',
			scopes: GRANTED.split(' '),
		});
		const form = Object.fromEntries(new URLSearchParams(seen[0]?.body));
		expect(form).toEqual({
			grant_type: 'authorization_code',
			code: 'c-1',
			client_id: 'cid.apps.googleusercontent.com',
			client_secret: 's',
			redirect_uri: 'http://localhost:8090/api/google/callback',
		});
		expect(await status()).toMatchObject({
			configured: true,
			connected: true,
			needsReconnect: false,
			email: 'casey@example.com',
			scopes: GRANTED.split(' '),
		});
		const again = await navigate(`/api/google/callback?code=c-1&state=${state}`);
		expect(again.headers.get('location')).toBe('/settings/google?error=state');
	});

	it('a state older than 10 minutes is refused', async () => {
		let now = NOW;
		const db = tempDb();
		await createUser(db, 'casey', 'correct-horse-battery');
		const config = loadConfig({
			LANDFALL_SECRET_KEY: keyA.toString('base64'),
			PUBLIC_ORIGIN: ORIGIN,
		});
		const app = createApp({
			db,
			config,
			secrets: createSecretStore(db, keyA),
			limiter: createLoginLimiter(),
			now: () => now,
			googleFetch: (async () => new Response('{}')) as typeof fetch,
		});
		const login = await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const h = { 'content-type': 'application/json', origin: ORIGIN, cookie };
		await app.request('/api/google/client', {
			method: 'PUT',
			headers: h,
			body: JSON.stringify({ clientId: 'cid', clientSecret: 's' }),
		});
		const { url } = await (
			await app.request('/api/google/connect', { method: 'POST', headers: h })
		).json();
		const state = new URL(url).searchParams.get('state');
		now += 10 * 60_000 + 1;
		const res = await app.request(`/api/google/callback?code=c&state=${state}`, {
			headers: { cookie },
		});
		expect(res.headers.get('location')).toBe('/settings/google?error=state');
	});

	// The session cookie is SameSite=Strict, so the redirect from accounts.google.com arrives
	// without it. One same-origin hop brings the cookie; the work itself stays behind requireAuth.
	it('without the session cookie, bounces once through a same-origin page, then the logged-out message', async () => {
		const { configure, connect, navigate, secrets, seen } = await setup();
		await configure();
		const state = await connect();
		const first = await navigate(`/api/google/callback?code=c-1&state=${state}`, false);
		expect(first.status).toBe(200);
		expect(first.headers.get('content-type')).toMatch(/^text\/html/);
		const html = await first.text();
		expect(html).toContain(
			`<meta http-equiv="refresh" content="0;url=/api/google/callback?code=c-1&amp;state=${state}&amp;bounced=1">`,
		);
		expect(html).not.toContain('<script');
		const second = await navigate(`/api/google/callback?code=c-1&state=${state}&bounced=1`, false);
		expect(second.status).toBe(302);
		expect(second.headers.get('location')).toBe('/settings/google?error=logged_out');
		expect(secrets.get('gmail_oauth')).toBeNull();
		expect(seen).toHaveLength(0);
		// The state was not spent by the unauthenticated hops.
		const third = await navigate(`/api/google/callback?code=c-1&state=${state}&bounced=1`);
		expect(third.headers.get('location')).toBe('/settings/google?connected=1');
	});

	it('a bounced return with no session redirects to the logged-out message, never JSON', async () => {
		const { configure, connect, navigate, secrets, seen } = await setup();
		await configure();
		const state = await connect();
		const res = await navigate(`/api/google/callback?code=x&state=${state}&bounced=1`, false);
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('/settings/google?error=logged_out');
		expect(secrets.get('gmail_oauth')).toBeNull();
		expect(seen).toHaveLength(0);
	});

	it('the bounce page escapes the query', async () => {
		const { navigate } = await setup();
		const res = await navigate('/api/google/callback?state=x&a="><script>&b=\'', false);
		const html = await res.text();
		expect(html).not.toContain('<script');
		// The whole query stays inside the attribute.
		expect(/content="0;url=([^"]*)"/.exec(html)?.[1]).toMatch(/&amp;bounced=1$/);
	});

	it('originCheck lets the top-level GET without an Origin header through', async () => {
		const { navigate } = await setup();
		const res = await navigate('/api/google/callback?code=c&state=x');
		expect(res.status).toBe(302);
	});
});

describe('needsReconnect', () => {
	it('shows in status after a refresh answered invalid_grant, and send-as says google_reconnect', async () => {
		const { send, secrets, configure, status } = await setup({
			refresh: { status: 400, body: { error: 'invalid_grant' } },
		});
		await configure();
		secrets.set(
			'gmail_oauth',
			JSON.stringify({
				refreshToken: 'r-old',
				accessToken: 'a-old',
				expiresAt: NOW - 1,
				email: 'casey@example.com',
				scopes: GRANTED.split(' '),
			}),
		);
		const res = await send('GET', '/api/google/send-as');
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'google_reconnect' });
		expect(await status()).toMatchObject({
			connected: true,
			needsReconnect: true,
			email: 'casey@example.com',
		});
		expect(secrets.get('gmail_oauth')).not.toBeNull();
		// Paused: no further call reaches Google.
		expect((await send('GET', '/api/google/send-as')).status).toBe(409);
	});
});

describe('send-as and disconnect', () => {
	it('send-as lists Gmail addresses when connected, 409 google_not_connected otherwise', async () => {
		const { configure, connect, navigate, send } = await setup();
		await configure();
		const before = await send('GET', '/api/google/send-as');
		expect(before.status).toBe(409);
		expect(await before.json()).toEqual({ error: 'google_not_connected' });
		await navigate(`/api/google/callback?code=c-1&state=${await connect()}`);
		const res = await send('GET', '/api/google/send-as');
		expect(await res.json()).toEqual({ addresses: ['casey@example.com', 'casey@work.example'] });
	});

	it('disconnect revokes at Google and forgets the account', async () => {
		const { configure, connect, navigate, send, secrets, seen, status } = await setup();
		await configure();
		await navigate(`/api/google/callback?code=c-1&state=${await connect()}`);
		seen.length = 0;
		expect((await send('POST', '/api/google/disconnect')).status).toBe(204);
		expect(seen.map((s) => s.url)).toEqual(['https://oauth2.googleapis.com/revoke']);
		expect(Object.fromEntries(new URLSearchParams(seen[0]?.body))).toEqual({ token: 'r-1' });
		expect(secrets.get('gmail_oauth')).toBeNull();
		expect(await status()).toMatchObject({ configured: true, connected: false, email: null });
	});

	it('disconnect still forgets the account when revoke fails', async () => {
		const { configure, connect, navigate, send, secrets, seen } = await setup({
			revoke: { status: 500, body: {} },
		});
		await configure();
		await navigate(`/api/google/callback?code=c-1&state=${await connect()}`);
		seen.length = 0;
		expect((await send('POST', '/api/google/disconnect')).status).toBe(204);
		expect(seen.map((s) => s.url)).toEqual(['https://oauth2.googleapis.com/revoke']);
		expect(secrets.get('gmail_oauth')).toBeNull();
	});
});

describe('scheduled runs', () => {
	const jobs = (): Job[] => [
		{ name: 'mail', due: () => true, run: async () => ({ checked: 4 }) },
		{
			name: 'daily',
			due: () => true,
			run: async () => {
				throw new Error('boom');
			},
		},
		// The audit scan lives on the DOL page, not in Background runs.
		{ name: 'audit', due: () => true, run: async () => ({ scanned: 20 }) },
	];
	const settle = () => new Promise((r) => setTimeout(r, 0));

	it('status lists each job’s last run from schedule_state, in JOB order', async () => {
		const { send, status } = await setup({ jobs: jobs() });
		expect((await send('POST', '/api/google/run/daily')).status).toBe(202);
		expect((await send('POST', '/api/google/run/mail')).status).toBe(202);
		expect((await send('POST', '/api/google/run/audit')).status).toBe(202);
		await settle();
		expect((await status()).lastRuns).toEqual([
			{
				job: 'mail',
				lastRunAt: NOW,
				outcome: 'ok',
				counts: { checked: 4 },
				error: null,
				lastFound: { at: NOW, counts: { checked: 4 } },
			},
			{
				job: 'daily',
				lastRunAt: NOW,
				outcome: 'error',
				counts: {},
				error: 'boom',
				lastFound: null,
			},
		]);
	});

	it('POST /run/:job starts the job without waiting for it; 404 for an unknown job', async () => {
		let release = () => {};
		let calls = 0;
		const slow: Job = {
			name: 'mail',
			due: () => false,
			run: () => {
				calls++;
				return new Promise((r) => {
					release = () => r({});
				});
			},
		};
		const { send } = await setup({ jobs: [slow] });
		const res = await send('POST', '/api/google/run/mail');
		expect(res.status).toBe(202);
		expect(await res.json()).toEqual({ started: true });
		await settle();
		expect(calls).toBe(1);
		// Still running: a second request is a conflict and doesn't start it again.
		const again = await send('POST', '/api/google/run/mail');
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'conflict' });
		release();
		await settle();
		expect(calls).toBe(1);
		expect((await send('POST', '/api/google/run/nope')).status).toBe(404);
		// A JOB name with no job registered yet is unknown too.
		expect((await send('POST', '/api/google/run/audit')).status).toBe(404);
	});

	it('POST /run/:job is 409 without a scheduler', async () => {
		const { send } = await setup();
		expect((await send('POST', '/api/google/run/mail')).status).toBe(409);
	});
});

describe('connecting a different Google account (final review 3, Ruling 34)', () => {
	const KEYS = [HISTORY_KEY, LAST_CHECK_KEY, CALENDAR_SYNC_KEY, CALENDAR_ID_KEY, AUDIT_KEY];

	async function linked() {
		const s = await setup();
		await s.configure();
		await s.navigate(`/api/google/callback?code=c-1&state=${await s.connect()}`);
		for (const key of KEYS)
			s.db.insert(syncState).values({ key, value: 'old', updatedAt: NOW }).run();
		const j = createJob(s.db, { company: 'Acme', title: 'Staff Engineer' }, NOW);
		const iv = (startsAt: number, eventId: string, owned: boolean) =>
			s.db
				.insert(interview)
				.values({
					jobId: j.id,
					kind: 'technical',
					startsAt: new Date(startsAt).toISOString(),
					calendarEventId: eventId,
					calendarOwned: owned,
					calendarSyncedAt: NOW,
					createdAt: NOW,
				})
				.returning()
				.get();
		const upcoming = iv(NOW + 86_400_000, 'ev-1', true);
		const past = iv(NOW - 86_400_000, 'ev-2', false);
		s.db.insert(calendarRemoval).values({ eventId: 'ev-old', createdAt: NOW }).run();
		const keys = () =>
			s.db
				.select()
				.from(syncState)
				.all()
				.filter((r) => KEYS.includes(r.key))
				.map((r) => r.key)
				.sort();
		const row = (id: number) => s.db.select().from(interview).where(eq(interview.id, id)).get();
		return { ...s, upcoming, past, keys, row };
	}

	it('the same account again keeps cursors and links', async () => {
		const s = await linked();
		await s.navigate(`/api/google/callback?code=c-2&state=${await s.connect()}`);
		expect(s.keys()).toEqual([...KEYS].sort());
		expect(s.row(s.upcoming.id)?.calendarEventId).toBe('ev-1');
		expect(s.db.select().from(calendarRemoval).all()).toHaveLength(1);
	});

	it('another account clears the cursors and every Calendar link, cancelling nothing', async () => {
		const s = await linked();
		s.who.email = 'other@gmail.com';
		await s.navigate(`/api/google/callback?code=c-2&state=${await s.connect()}`);
		expect(readTokens(s.deps)?.email).toBe('other@gmail.com');
		expect(s.keys()).toEqual([]);
		expect(s.row(s.upcoming.id)).toMatchObject({
			calendarEventId: null,
			calendarOwned: false,
			calendarSyncedAt: null,
			calendarDirty: true,
			outcome: 'pending',
		});
		expect(s.row(s.past.id)).toMatchObject({
			calendarEventId: null,
			calendarDirty: false,
			outcome: 'pending',
		});
		expect(s.db.select().from(calendarRemoval).all()).toEqual([]);
	});

	it('another account after Disconnect clears them too', async () => {
		const s = await linked();
		await s.send('POST', '/api/google/disconnect');
		s.who.email = 'other@gmail.com';
		await s.navigate(`/api/google/callback?code=c-2&state=${await s.connect()}`);
		expect(s.keys()).toEqual([]);
		expect(s.row(s.upcoming.id)?.calendarEventId).toBeNull();
	});
});
