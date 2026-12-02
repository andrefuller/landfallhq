import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { setting } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { keyA } from '../test/helpers.js';
import { sendPush } from './ntfy.js';

const TOKEN = 'tk_super_secret_token_value';

type Call = { url: string; init: RequestInit };

function setup(opts: { url?: string; topic?: string; token?: string | null; fetch: typeof fetch }) {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-ntfy-'));
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	const env: NodeJS.ProcessEnv = {
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		DATABASE_PATH: databasePath,
	};
	if (opts.url !== undefined) env.NTFY_URL = opts.url;
	const secrets = createSecretStore(db, keyA);
	const topic = opts.topic ?? 'landfall-abc';
	db.insert(setting)
		.values({ key: 'notify', value: JSON.stringify({ topic }), updatedAt: 0 })
		.run();
	if (opts.token !== null) secrets.set('ntfy_token', opts.token ?? TOKEN);
	const deps: Deps = {
		db,
		config: loadConfig(env),
		secrets,
		limiter: createLoginLimiter(),
		ntfyFetch: opts.fetch,
	};
	return deps;
}

function fake(status = 200) {
	const calls: Call[] = [];
	const f = (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {} });
		return new Response('{}', { status });
	}) as typeof fetch;
	return { calls, f };
}

afterEach(() => vi.restoreAllMocks());

describe('sendPush', () => {
	it('posts the body to {ntfyUrl}/{topic} with the title and bearer token', async () => {
		const { calls, f } = fake();
		const deps = setup({ url: 'http://ntfy:80', fetch: f });
		expect(await sendPush(deps, { body: 'Test from Landfall' })).toEqual({ ok: true });
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe('http://ntfy:80/landfall-abc');
		expect(calls[0]?.init.method).toBe('POST');
		expect(calls[0]?.init.headers).toMatchObject({
			Title: 'Landfall',
			Authorization: `Bearer ${TOKEN}`,
		});
		expect(calls[0]?.init.body).toBe('Test from Landfall');
	});

	it('refuses redirects, so the token never follows one to another host', async () => {
		const { calls, f } = fake();
		await sendPush(setup({ url: 'http://ntfy:80', fetch: f }), { body: 'x' });
		expect(calls[0]?.init.redirect).toBe('error');
		const redirected = (async (_u: string | URL | Request, init?: RequestInit) => {
			// What fetch does with redirect: 'error' when the server answers 3xx.
			if (init?.redirect === 'error') throw new TypeError('unexpected redirect');
			return new Response('{}', { status: 200 });
		}) as typeof fetch;
		expect(
			await sendPush(setup({ url: 'http://ntfy:80', fetch: redirected }), { body: 'x' }),
		).toEqual({ ok: false, error: 'unreachable' });
	});

	it('is not_configured without a URL, a topic or a token, and calls nothing', async () => {
		for (const o of [
			{ url: undefined },
			{ url: 'http://ntfy:80', topic: '' },
			{ url: 'http://ntfy:80', token: null },
		]) {
			const { calls, f } = fake();
			const deps = setup({ ...o, fetch: f });
			expect(await sendPush(deps, { body: 'x' })).toEqual({ ok: false, error: 'not_configured' });
			expect(calls).toHaveLength(0);
		}
	});

	it('maps 401/403 to rejected, 500 and a thrown fetch to unreachable', async () => {
		for (const [status, error] of [
			[401, 'rejected'],
			[403, 'rejected'],
			[500, 'unreachable'],
		] as const) {
			const deps = setup({ url: 'http://ntfy:80', fetch: fake(status).f });
			expect(await sendPush(deps, { body: 'x' })).toEqual({ ok: false, error });
		}
		const boom = (async () => {
			throw new Error(`connect failed with ${TOKEN}`);
		}) as typeof fetch;
		const deps = setup({ url: 'http://ntfy:80', fetch: boom });
		expect(await sendPush(deps, { body: 'x' })).toEqual({ ok: false, error: 'unreachable' });
	});

	it('never puts the token in a result', async () => {
		const boom = (async () => {
			throw new Error(TOKEN);
		}) as typeof fetch;
		for (const f of [boom, fake(401).f, fake(200).f]) {
			const deps = setup({ url: 'http://ntfy:80', fetch: f });
			expect(JSON.stringify(await sendPush(deps, { body: 'x' }))).not.toContain(TOKEN);
		}
	});
	it('gives up after 10 seconds when ntfy never answers', async () => {
		// AbortSignal.timeout runs on Node's own clock, which fake timers don't move: hand it a
		// controller instead, and fire it as the 10 s would.
		const ctl = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(ctl.signal);
		let seen: AbortSignal | undefined;
		const hang = ((_u: string | URL | Request, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				seen = init?.signal ?? undefined;
				seen?.addEventListener('abort', () => reject(seen?.reason));
			})) as typeof fetch;
		const pending = sendPush(setup({ url: 'http://ntfy:80', fetch: hang }), { body: 'x' });
		expect(timeout).toHaveBeenCalledWith(10_000);
		expect(seen).toBe(ctl.signal);
		ctl.abort(new DOMException('timed out', 'TimeoutError'));
		expect(await pending).toEqual({ ok: false, error: 'unreachable' });
	});
});
