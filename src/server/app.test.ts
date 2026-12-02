import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import { setting } from './db/schema.js';
import { createSecretStore } from './secrets.js';
import { keyA, tempDb } from './test/helpers.js';

const CSP =
	"default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOCAL = 'http://localhost:8090';
const creds = { username: 'casey', password: 'correct-horse-battery' };

async function setup({
	origin = LOCAL,
	withUser = true,
	setupCode,
}: {
	origin?: string;
	withUser?: boolean;
	setupCode?: string;
} = {}) {
	const db = tempDb();
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: origin,
	});
	if (withUser) await createUser(db, creds.username, creds.password);
	const app = createApp({
		db,
		config,
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		setupCode,
	});
	const send = (
		method: string,
		path: string,
		body?: unknown,
		headers: Record<string, string> = {},
	) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin, ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const login = async () => {
		const res = await send('POST', '/api/auth/login', creds);
		const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		return { res, cookie };
	};
	return { app, db, send, login };
}

describe('public endpoints and headers', () => {
	it('health is public and carries the CSP', async () => {
		const { app } = await setup();
		const res = await app.request('/api/health');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(res.headers.get('content-security-policy')).toBe(CSP);
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(res.headers.get('strict-transport-security')).toBeNull();
	});

	it('login with no user → 401 no_user; status reports it', async () => {
		const { app, send } = await setup({ withUser: false });
		const res = await send('POST', '/api/auth/login', creds);
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ error: 'no_user' });
		const status = await app.request('/api/auth/status');
		expect(await status.json()).toEqual({ hasUser: false, authenticated: false });
	});
});

describe('first-run setup', () => {
	const code = 'ABCD-2345';

	it('creates the user and signs in', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		const res = await send('POST', '/api/auth/setup', { ...creds, code });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ username: 'casey' });
		const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		expect(cookie).toMatch(/^lf_session=.+/);
		const status = await send('GET', '/api/auth/status', undefined, { cookie });
		expect(await status.json()).toEqual({ hasUser: true, authenticated: true, username: 'casey' });
	});

	it('accepts the code in any case, with or without the dash', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		const res = await send('POST', '/api/auth/setup', { ...creds, code: 'abcd2345' });
		expect(res.status).toBe(200);
	});

	it('a wrong code is refused and makes no user', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		const res = await send('POST', '/api/auth/setup', { ...creds, code: 'ABCD-2346' });
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ error: 'bad_setup_code' });
		const status = await send('GET', '/api/auth/status');
		expect((await status.json()).hasUser).toBe(false);
	});

	it('a request without a code is refused', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		const res = await send('POST', '/api/auth/setup', creds);
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ error: 'bad_setup_code' });
	});

	it('a missing server code refuses every setup', async () => {
		const { send } = await setup({ withUser: false });
		const res = await send('POST', '/api/auth/setup', { ...creds, code });
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ error: 'bad_setup_code' });
	});

	it('a second setup with the same code is refused', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		expect((await send('POST', '/api/auth/setup', { ...creds, code })).status).toBe(200);
		const res = await send('POST', '/api/auth/setup', { ...creds, username: 'other', code });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'user_exists' });
	});

	it('refuses setup once a user made by the CLI exists', async () => {
		const { send, login } = await setup({ withUser: true, setupCode: code });
		const res = await send('POST', '/api/auth/setup', { ...creds, code });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'user_exists' });
		expect((await login()).res.status).toBe(200);
	});

	it("a weak password gets the CLI's rule", async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		const res = await send('POST', '/api/auth/setup', { ...creds, password: 'short', code });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: 'bad_request',
			message: 'password must be at least 12 characters',
		});
	});

	it('rejected passwords do not spend setup attempts', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		for (let i = 0; i < 5; i++) {
			const res = await send('POST', '/api/auth/setup', { ...creds, password: 'short', code });
			expect(res.status).toBe(400);
		}
		expect((await send('POST', '/api/auth/setup', { ...creds, code })).status).toBe(200);
	});

	it("a bad username gets the CLI's rule", async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		const res = await send('POST', '/api/auth/setup', { ...creds, username: 'a b', code });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: 'bad_request',
			message: 'username must match [a-z0-9_.-], 3–32 chars',
		});
	});

	it('an unexpected failure while creating the user is not reported as a bad request', async () => {
		const { send, db } = await setup({ withUser: false, setupCode: code });
		db.$client.exec(
			"CREATE TRIGGER no_user BEFORE INSERT ON user BEGIN SELECT RAISE(ABORT, 'disk on fire'); END",
		);
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
		const res = await send('POST', '/api/auth/setup', { ...creds, code });
		quiet.mockRestore();
		expect(res.status).toBe(500);
		expect(await res.text()).not.toMatch(/disk on fire/);
	});

	it('wrong codes are rate limited', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		for (let i = 0; i < 5; i++)
			await send('POST', '/api/auth/setup', { ...creds, code: 'ZZZZ-ZZZZ' });
		const res = await send('POST', '/api/auth/setup', { ...creds, code: 'ZZZZ-ZZZZ' });
		expect(res.status).toBe(429);
		expect(await res.json()).toEqual({ error: 'rate_limited' });
		expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
	});

	it('refuses another origin', async () => {
		const { send } = await setup({ withUser: false, setupCode: code });
		const res = await send(
			'POST',
			'/api/auth/setup',
			{ ...creds, code },
			{ origin: 'https://evil.example' },
		);
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: 'bad_origin' });
	});
});

describe('login', () => {
	it('sets an HttpOnly SameSite=Strict cookie, not Secure on http', async () => {
		const { res } = await (await setup()).login();
		expect(res.status).toBe(200);
		const c = res.headers.get('set-cookie') ?? '';
		expect(c).toMatch(/lf_session=[^;]+;/);
		expect(c).toMatch(/HttpOnly/);
		expect(c).toMatch(/SameSite=Strict/);
		expect(c).toMatch(/Path=\//);
		expect(c).not.toMatch(/Secure/);
	});

	it('Secure cookie and HSTS when PUBLIC_ORIGIN is https', async () => {
		const { res } = await (await setup({ origin: 'https://landfallhq.example.ts.net' })).login();
		expect(res.status).toBe(200);
		expect(res.headers.get('set-cookie')).toMatch(/Secure/);
		expect(res.headers.get('strict-transport-security')).toMatch(/max-age=/);
	});

	it('foreign origin → 403', async () => {
		const { send } = await setup();
		const res = await send('POST', '/api/auth/login', creds, { origin: 'https://evil.example' });
		expect(res.status).toBe(403);
	});

	it('missing Origin → 403 unless Sec-Fetch-Site is same-origin', async () => {
		const { app } = await setup();
		const req = (headers: Record<string, string>) =>
			app.request('/api/auth/login', {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(creds),
			});
		expect((await req({})).status).toBe(403);
		expect((await req({ 'sec-fetch-site': 'same-origin' })).status).toBe(200);
	});

	it('wrong password and unknown user give the same 401 body', async () => {
		const { send } = await setup();
		const a = await send('POST', '/api/auth/login', { ...creds, password: 'wrong-password-123' });
		const b = await send('POST', '/api/auth/login', {
			username: 'nobody',
			password: 'x'.repeat(12),
		});
		expect(a.status).toBe(401);
		expect(await a.json()).toEqual({ error: 'invalid_credentials' });
		expect(await b.json()).toEqual({ error: 'invalid_credentials' });
	});

	it('6th bad attempt → 429 with Retry-After', async () => {
		const { send } = await setup();
		for (let i = 0; i < 5; i++)
			await send('POST', '/api/auth/login', { ...creds, password: 'nope-nope-nope' });
		const res = await send('POST', '/api/auth/login', creds);
		expect(res.status).toBe(429);
		expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
	});

	it('misses for other usernames never lock out the real login', async () => {
		const { send } = await setup();
		for (let i = 0; i < 10; i++)
			await send('POST', '/api/auth/login', { username: `guess${i}`, password: 'nope-nope-nope' });
		expect((await send('POST', '/api/auth/login', creds)).status).toBe(200);
	});

	it('a 60,000-character paste of multibyte text is read, not refused as too large', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		// A bad url makes it a 400 after the body is read, so no AI is asked.
		const res = await send(
			'POST',
			'/api/paste/job',
			{ url: 'not a url', text: '—'.repeat(60_000) },
			{ cookie },
		);
		expect(res.status).toBe(400);
	});

	it('invalid body → 400', async () => {
		const { send } = await setup();
		expect((await send('POST', '/api/auth/login', { username: 1 })).status).toBe(400);
	});
});

describe('sessions and settings', () => {
	it('protected route without cookie → 401', async () => {
		const { app } = await setup();
		expect((await app.request('/api/settings')).status).toBe(401);
	});

	it('version needs a login and reports the package.json version', async () => {
		const { app, send, login } = await setup();
		expect((await app.request('/api/version')).status).toBe(401);
		const { cookie } = await login();
		const body = await (await send('GET', '/api/version', undefined, { cookie })).json();
		expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
		expect(body).toHaveProperty('commit');
	});

	it('settings read/update with cookie; unknown keys rejected', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const get = () => send('GET', '/api/settings', undefined, { cookie });
		expect((await (await get()).json()).theme).toBe('dark');
		expect((await send('PUT', '/api/settings', { theme: 'light' }, { cookie })).status).toBe(200);
		expect((await (await get()).json()).theme).toBe('light');
		expect((await send('PUT', '/api/settings', { foo: 1 }, { cookie })).status).toBe(400);
	});

	it('ai settings round-trip, and a stored ai missing a task falls back to its default', async () => {
		const { db, send, login } = await setup();
		const { cookie } = await login();
		const get = async () =>
			(await (await send('GET', '/api/settings', undefined, { cookie })).json()).ai;
		const full = await get();
		const ai = {
			...full,
			ollamaBaseUrl: 'http://localhost:11434/api',
			tasks: {
				...full.tasks,
				fit_score: { provider: 'ollama', model: 'llama3', temperature: 0.5 },
			},
		};
		expect((await send('PUT', '/api/settings', { ai }, { cookie })).status).toBe(200);
		expect(await get()).toEqual(ai);

		const { fit_score: _dropped, ...rest } = ai.tasks;
		db.update(setting)
			.set({ value: JSON.stringify({ ...ai, tasks: rest }) })
			.where(eq(setting.key, 'ai'))
			.run();
		const after = await get();
		expect(after.tasks.fit_score).toEqual(full.tasks.fit_score);
		expect(after.tasks.job_extract).toEqual(ai.tasks.job_extract);
	});

	it('logout clears cookie and session', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const out = await send('POST', '/api/auth/logout', undefined, { cookie });
		expect(out.status).toBe(204);
		expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/);
		expect((await send('GET', '/api/settings', undefined, { cookie })).status).toBe(401);
	});

	it('secrets list never contains values; unknown name → 404', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const put = await send(
			'PUT',
			'/api/settings/secrets/anthropic_api_key',
			{ value: 'sk-xyz' },
			{ cookie },
		);
		expect(put.status).toBe(204);
		const list = await send('GET', '/api/settings/secrets', undefined, { cookie });
		const text = await list.text();
		expect(text).not.toContain('sk-xyz');
		expect(JSON.parse(text).secrets).toContainEqual({
			name: 'anthropic_api_key',
			set: true,
			readable: true,
		});
		expect(
			(await send('PUT', '/api/settings/secrets/bogus', { value: 'x' }, { cookie })).status,
		).toBe(404);
		expect(
			(await send('DELETE', '/api/settings/secrets/anthropic_api_key', undefined, { cookie }))
				.status,
		).toBe(204);
	});
});

describe('security minors', () => {
	it('API responses are never cached; pages keep their own policy', async () => {
		const { app, send, login } = await setup();
		expect((await app.request('/api/health')).headers.get('cache-control')).toBe('no-store');
		const { cookie } = await login();
		const res = await send('GET', '/api/settings', undefined, { cookie });
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	it('logging in revokes the session the browser already had', async () => {
		const { send, login } = await setup();
		const first = await login();
		const second = await send('POST', '/api/auth/login', creds, { cookie: first.cookie });
		expect(second.status).toBe(200);
		expect((await send('GET', '/api/settings', undefined, { cookie: first.cookie })).status).toBe(
			401,
		);
	});
});

describe('dol settings', () => {
	it('defaults', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const body = await (await send('GET', '/api/settings', undefined, { cookie })).json();
		expect(body.dol.required).toBe(3);
		expect(body.dol).not.toHaveProperty('weekStartsOn');
		expect(body.dol.timeZone).toBe('America/New_York');
		expect(body.pipeline.startStatusId).toBeNull();
	});

	it('fills defaults into a stored partial dol object', async () => {
		const { db, send, login } = await setup();
		const { cookie } = await login();
		db.insert(setting).values({ key: 'dol', value: '{"required":5}', updatedAt: 0 }).run();
		const body = await (await send('GET', '/api/settings', undefined, { cookie })).json();
		expect(body.dol).toMatchObject({ required: 5, idKind: 'none' });
	});

	it('a PUT with some dol fields keeps the saved rest', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const put = (dol: unknown) => send('PUT', '/api/settings', { dol }, { cookie });
		const full = {
			enabled: true,
			required: 5,
			timeZone: 'America/Chicago',
			idKind: 'nys_id',
			laidOffOn: '2026-09-30',
		};
		expect((await put(full)).status).toBe(200);
		const res = await put({ enabled: false });
		expect(res.status).toBe(200);
		expect((await res.json()).dol).toEqual({ ...full, enabled: false });
		const body = await (await send('GET', '/api/settings', undefined, { cookie })).json();
		expect(body.dol).toEqual({ ...full, enabled: false });
	});

	it('an old week start, stored or sent, is dropped: weeks are Monday to Sunday', async () => {
		const { db, send, login } = await setup();
		const { cookie } = await login();
		db.insert(setting)
			.values({ key: 'dol', value: '{"required":4,"weekStartsOn":0}', updatedAt: 0 })
			.run();
		const got = await (await send('GET', '/api/settings', undefined, { cookie })).json();
		expect(got.dol).toMatchObject({ required: 4 });
		expect(got.dol).not.toHaveProperty('weekStartsOn');
		const put = await send('PUT', '/api/settings', { dol: { weekStartsOn: 0 } }, { cookie });
		expect(put.status).toBe(200);
		expect((await put.json()).dol).not.toHaveProperty('weekStartsOn');
	});

	it('a PUT can clear laidOffOn with null', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const put = (dol: unknown) => send('PUT', '/api/settings', { dol }, { cookie });
		await put({ laidOffOn: '2026-09-30', required: 4 });
		const body = await (await put({ laidOffOn: null })).json();
		expect(body.dol).toMatchObject({ laidOffOn: null, required: 4 });
	});

	it('a partial dol PUT on a fresh install fills defaults for the rest', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const res = await send('PUT', '/api/settings', { dol: { required: 2 } }, { cookie });
		expect((await res.json()).dol).toMatchObject({
			required: 2,
			enabled: false,
			timeZone: 'America/New_York',
			idKind: 'none',
			laidOffOn: null,
		});
	});

	it('a partial dol PUT with a bad value saves nothing', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		await send('PUT', '/api/settings', { dol: { required: 4 } }, { cookie });
		const res = await send('PUT', '/api/settings', { dol: { required: 0 } }, { cookie });
		expect(res.status).toBe(400);
		const body = await (await send('GET', '/api/settings', undefined, { cookie })).json();
		expect(body.dol.required).toBe(4);
	});

	it('invalid timeZone is rejected with 400', async () => {
		const { send, login } = await setup();
		const { cookie } = await login();
		const res = await send('PUT', '/api/settings', { dol: { timeZone: 'Mars/Base' } }, { cookie });
		expect(res.status).toBe(400);
		const offset = await send('PUT', '/api/settings', { dol: { timeZone: '+01:00' } }, { cookie });
		expect(offset.status).toBe(400);
		const ok = await send(
			'PUT',
			'/api/settings',
			{ dol: { timeZone: 'America/Chicago' } },
			{ cookie },
		);
		expect(ok.status).toBe(200);
	});
});

describe('settings read', () => {
	it('a stale or invalid stored key does not reset the other settings', async () => {
		const { db, send, login } = await setup();
		const { cookie } = await login();
		await send('PUT', '/api/settings', { theme: 'light' }, { cookie });
		db.insert(setting).values({ key: 'retired_option', value: '1', updatedAt: 0 }).run();
		const res = await send('GET', '/api/settings', undefined, { cookie });
		expect((await res.json()).theme).toBe('light');
	});
});
