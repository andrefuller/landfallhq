import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { setting } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { keyA } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';

async function setup(f: typeof fetch, configured = true) {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-notify-route-'));
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	const secrets = createSecretStore(db, keyA);
	if (configured) {
		secrets.set('ntfy_token', 'tk_abc');
		db.insert(setting)
			.values({ key: 'notify', value: JSON.stringify({ topic: 'landfall-abc' }), updatedAt: 0 })
			.run();
	}
	const deps: Deps = {
		db,
		config: loadConfig({
			LANDFALL_SECRET_KEY: keyA.toString('base64'),
			PUBLIC_ORIGIN: ORIGIN,
			DATABASE_PATH: databasePath,
			NTFY_URL: 'http://ntfy:80',
		}),
		secrets,
		limiter: createLoginLimiter(),
		ntfyFetch: f,
	};
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp(deps);
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const post = (withCookie = true) =>
		app.request('/api/notify/test', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: ORIGIN,
				...(withCookie ? { cookie } : {}),
			},
			body: '{}',
		});
	return { post };
}

describe('/api/notify', () => {
	it('POST /test sends "Test from Landfall" and answers ok', async () => {
		const bodies: unknown[] = [];
		const f = (async (_u: unknown, init?: RequestInit) => {
			bodies.push(init?.body);
			return new Response('{}');
		}) as typeof fetch;
		const s = await setup(f);
		const res = await s.post();
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(bodies).toEqual(['Test from Landfall']);
	});

	it('answers 502 unreachable / rejected and 409 not_configured', async () => {
		const status = (n: number) => (async () => new Response('', { status: n })) as typeof fetch;
		let r = await (await setup(status(500))).post();
		expect([r.status, await r.json()]).toEqual([502, { error: 'unreachable' }]);
		r = await (await setup(status(401))).post();
		expect([r.status, await r.json()]).toEqual([502, { error: 'rejected' }]);
		r = await (await setup(status(200), false)).post();
		expect([r.status, await r.json()]).toEqual([409, { error: 'not_configured' }]);
	});

	it('needs a session', async () => {
		const s = await setup((async () => new Response('{}')) as typeof fetch);
		expect((await s.post(false)).status).toBe(401);
	});
});
