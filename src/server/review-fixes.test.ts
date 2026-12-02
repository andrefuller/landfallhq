import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createSession, validateSession } from './auth/sessions.js';
import { createUser, resetPassword } from './auth/users.js';
import { ConfigError, loadConfig } from './config.js';
import { secret } from './db/schema.js';
import { createSecretStore } from './secrets.js';
import { keyA, tempDb } from './test/helpers.js';

const LOCAL = 'http://localhost:8090';
const TS = 'https://landfallhq.example.ts.net';
const creds = { username: 'casey', password: 'correct-horse-battery' };

async function setup(env: Record<string, string> = {}) {
	const db = tempDb();
	const config = loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), ...env });
	await createUser(db, creds.username, creds.password);
	const app = createApp({
		db,
		config,
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
	});
	const login = (body: unknown, origin = LOCAL, headers: Record<string, string> = {}) =>
		app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin, ...headers },
			body: typeof body === 'string' ? body : JSON.stringify(body),
		});
	return { app, db, login };
}

describe('review fixes', () => {
	it('parallel bad logins are rate limited (critical 1)', async () => {
		const { login } = await setup();
		const res = await Promise.all(
			Array.from({ length: 20 }, () => login({ ...creds, password: 'wrong-password-123' })),
		);
		expect(res.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(15);
	});

	it('oversized body → 413 before parsing (important 2)', async () => {
		const { login } = await setup();
		const res = await login(JSON.stringify({ username: 'casey', password: 'x'.repeat(300_000) }));
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ error: 'too_large' });
	});

	it('reset-password revokes existing sessions (important 3)', async () => {
		const { db } = await setup();
		const { token } = createSession(db, 1);
		await resetPassword(db, 'casey', 'another-long-password');
		expect(validateSession(db, token)).toBeNull();
	});

	it('non-JSON content-type on a mutating request → 415 (important 4)', async () => {
		const { login } = await setup();
		const res = await login(JSON.stringify(creds), LOCAL, { 'content-type': 'text/plain' });
		expect(res.status).toBe(415);
	});

	it('both localhost and Tailscale work; Secure follows the request origin (important 5)', async () => {
		const { login } = await setup({ PUBLIC_ORIGIN: TS, ALLOWED_ORIGINS: LOCAL });
		const ts = await login(creds, TS);
		expect(ts.status).toBe(200);
		expect(ts.headers.get('set-cookie')).toMatch(/Secure/);
		const local = await login(creds, LOCAL);
		expect(local.status).toBe(200);
		expect(local.headers.get('set-cookie')).not.toMatch(/Secure/);
	});

	it('username is case- and whitespace-insensitive at login (important 8)', async () => {
		const { login } = await setup();
		expect((await login({ ...creds, username: ' Casey ' })).status).toBe(200);
	});

	it('successful login clears the miss count (important 8)', async () => {
		const { login } = await setup();
		const bad = () => login({ ...creds, password: 'wrong-password-123' });
		for (let i = 0; i < 2; i++) await bad();
		expect((await login(creds)).status).toBe(200);
		for (let i = 0; i < 2; i++) await bad();
		// Without clearing, this would be the 6th attempt in a row and wait.
		expect((await login(creds)).status).toBe(200);
		// The count is per username however it's typed: " CASEY " is casey.
		for (let i = 0; i < 4; i++)
			await login({ username: ' CASEY ', password: 'wrong-password-123' });
		expect((await login(creds)).status).toBe(429);
	});

	it('ALLOWED_ORIGINS rejects entries that are not http(s) origins (upgraded minor)', () => {
		const base = { LANDFALL_SECRET_KEY: keyA.toString('base64') };
		expect(() => loadConfig({ ...base, ALLOWED_ORIGINS: 'localhost:5173' })).toThrow(ConfigError);
		expect(() => loadConfig({ ...base, ALLOWED_ORIGINS: 'not a url' })).toThrow(ConfigError);
	});

	it('a secret ciphertext cannot be moved to another name (upgraded minor)', () => {
		const db = tempDb();
		const s = createSecretStore(db, keyA);
		s.set('anthropic_api_key', 'sk-real');
		const row = db.select().from(secret).get();
		if (!row) throw new Error('no row');
		db.insert(secret)
			.values({ ...row, name: 'ntfy_token' })
			.run();
		expect(s.get('ntfy_token')).toBeNull();
		expect(s.get('anthropic_api_key')).toBe('sk-real');
	});
});
