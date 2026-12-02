import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import { createSecretStore } from './secrets.js';
import { keyA, tempDb } from './test/helpers.js';

// Exercises the real Node adapter, which app.request() bypasses (body streams, headers).
let server: ReturnType<typeof serve>;
let base = '';

beforeAll(async () => {
	const db = tempDb();
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
	});
	await new Promise<void>((resolve) => {
		server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve());
	});
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const origin = { origin: 'http://localhost:8090' };

describe('over the real node server', () => {
	it('bodyless POST (logout) is not rejected as non-JSON', async () => {
		const login = await fetch(`${base}/api/auth/login`, {
			method: 'POST',
			headers: { ...origin, 'content-type': 'application/json' },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const res = await fetch(`${base}/api/auth/logout`, {
			method: 'POST',
			headers: { ...origin, cookie },
		});
		expect(res.status).toBe(204);
	});

	it('text/plain POST is still rejected', async () => {
		const res = await fetch(`${base}/api/auth/login`, {
			method: 'POST',
			headers: { ...origin, 'content-type': 'text/plain' },
			body: '{}',
		});
		expect(res.status).toBe(415);
	});
	it('Export everything sends X-Content-Type-Options once on the wire', async () => {
		const login = await fetch(`${base}/api/auth/login`, {
			method: 'POST',
			headers: { ...origin, 'content-type': 'application/json' },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		// fetch would merge repeats into one value; the raw header list shows each one sent.
		const raw = await new Promise<string[]>((resolve, reject) => {
			request(`${base}/api/data/export`, { headers: { cookie } }, (res) => {
				res.resume();
				resolve(res.rawHeaders);
			})
				.on('error', reject)
				.end();
		});
		const names = raw.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase());
		expect(names.filter((n) => n === 'x-content-type-options')).toHaveLength(1);
	});
});
