import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { loadConfig } from './config.js';
import { createSecretStore } from './secrets.js';
import { keyA, tempDb } from './test/helpers.js';

function setup() {
	const webRoot = join(tmpdir(), `lfq-web-${randomUUID()}`);
	mkdirSync(join(webRoot, 'assets'), { recursive: true });
	writeFileSync(
		join(webRoot, 'index.html'),
		'<!doctype html><html><head><title>t</title></head><body><div id="root"></div></body></html>',
	);
	writeFileSync(join(webRoot, 'assets', 'app-abc123.js'), 'console.log(1)');
	const db = tempDb();
	return createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		webRoot,
	});
}

describe('static serving', () => {
	it('serves index for client routes like /pipeline', async () => {
		const res = await setup().request('/pipeline');
		expect(res.status).toBe(200);
		expect(await res.text()).toContain('<div id="root">');
		expect(res.headers.get('cache-control')).toBe('no-cache');
		expect(res.headers.get('content-security-policy')).toBeTruthy();
	});

	it('serves index for the share target, link and all (/share?url=…)', async () => {
		const res = await setup().request(
			`/share?url=${encodeURIComponent('https://boards.example.com/jobs/42?ref=x')}`,
		);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain('<div id="root">');
	});

	it('/api/unknown → JSON error, not index.html (401 before auth, so routes are not revealed)', async () => {
		const res = await setup().request('/api/unknown');
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ error: 'unauthenticated' });
	});

	it('hashed assets get an immutable cache header', async () => {
		const res = await setup().request('/assets/app-abc123.js');
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
	});

	it('does not serve files outside webRoot', async () => {
		const res = await setup().request('/..%2F..%2Fetc%2Fpasswd');
		expect(await res.text()).not.toContain('root:');
	});

	it('missing files 404 instead of getting index.html', async () => {
		const app = setup();
		for (const path of ['/assets/missing-abc.js', '/icons/nope.png', '/robots.txt']) {
			const res = await app.request(path);
			expect(res.status, path).toBe(404);
			expect(res.headers.get('cache-control') ?? '', path).not.toMatch(/immutable/);
		}
	});

	it('client routes without an extension still get index.html', async () => {
		expect((await setup().request('/dol/2026-11-08')).status).toBe(200);
	});

	describe('CSP style nonce (Radix scroll lock injects one <style>)', () => {
		const nonceOf = async (res: Response) => {
			const csp = res.headers.get('content-security-policy') ?? '';
			const header = /style-src 'self' 'nonce-([A-Za-z0-9+/=]+)'(;|$)/.exec(csp)?.[1];
			const meta = /<meta name="csp-nonce" content="([^"]+)"/.exec(await res.text())?.[1];
			return { csp, header, meta };
		};

		it('HTML pages carry a fresh nonce in the CSP and a matching meta tag', async () => {
			const app = setup();
			const seen = new Set<string>();
			for (const path of ['/', '/pipeline', '/index.html', '/contacts']) {
				const res = await app.request(path);
				expect(res.status, path).toBe(200);
				const { csp, header, meta } = await nonceOf(res);
				expect(header, path).toBeTruthy();
				expect(meta, path).toBe(header);
				expect((header ?? '').length, path).toBeGreaterThanOrEqual(22);
				expect(
					csp.split('; ').filter((d) => d.startsWith('style-src ')),
					path,
				).toEqual([`style-src 'self' 'nonce-${header}'`]);
				expect(res.headers.get('cache-control'), path).toBe('no-cache');
				seen.add(header ?? '');
			}
			expect(seen.size).toBe(4);
		});

		it('assets and API responses keep the plain CSP', async () => {
			const app = setup();
			for (const path of ['/assets/app-abc123.js', '/api/health']) {
				const csp = (await app.request(path)).headers.get('content-security-policy') ?? '';
				expect(csp, path).toContain("style-src 'self';");
				expect(csp, path).not.toContain('nonce-');
			}
		});
	});
});
