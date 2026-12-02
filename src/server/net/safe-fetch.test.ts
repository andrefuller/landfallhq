import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { isPublicAddress, safeFetch } from './safe-fetch';

describe('isPublicAddress', () => {
	it.each([
		'127.0.0.1',
		'10.0.0.5',
		'172.16.0.1',
		'192.168.1.1',
		'169.254.169.254',
		'::1',
		'fe80::1',
		'fc00::1',
		'::ffff:127.0.0.1',
		'0.0.0.0',
	])('blocks %s', (ip) => {
		expect(isPublicAddress(ip)).toBe(false);
	});

	it.each(['93.184.216.34', '2606:4700::1111'])('allows %s', (ip) => {
		expect(isPublicAddress(ip)).toBe(true);
	});
});

describe('safeFetch', () => {
	let server: http.Server | undefined;
	afterEach(async () => {
		const s = server;
		server = undefined;
		if (!s) return;
		s.closeAllConnections();
		await new Promise((r) => s.close(r));
	});

	async function start(handler: http.RequestListener) {
		const s = http.createServer(handler);
		server = s;
		await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
		return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
	}
	const any = () => true;

	it('blocks loopback by default', async () => {
		const base = await start((_q, s) => s.end('hi'));
		expect(await safeFetch(`${base}/`)).toEqual({ ok: false, reason: 'blocked_address' });
	});

	it('blocks localhost via DNS lookup', async () => {
		const base = await start((_q, s) => s.end('hi'));
		const url = base.replace('127.0.0.1', 'localhost');
		expect(await safeFetch(url)).toEqual({ ok: false, reason: 'blocked_address' });
	});

	it('returns body, content type, and sends user agent', async () => {
		let ua = '';
		const base = await start((q, s) => {
			ua = String(q.headers['user-agent']);
			s.setHeader('content-type', 'text/plain');
			s.end('hello');
		});
		const r = await safeFetch(`${base}/x`, { allowAddress: any });
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(new TextDecoder().decode(r.bytes)).toBe('hello');
			expect(r.contentType).toBe('text/plain');
			expect(r.status).toBe(200);
		}
		expect(ua).toBe('landfallhq/0.3 (+self-hosted job tracker)');
	});

	it('follows redirects up to 3', async () => {
		const base = await start((q, s) => {
			const n = Number(q.url?.slice(1) || 0);
			if (n < 3) {
				s.statusCode = 302;
				s.setHeader('location', `/${n + 1}`);
				s.end();
			} else s.end('done');
		});
		const r = await safeFetch(`${base}/`, { allowAddress: any });
		expect(r.ok).toBe(true);
	});

	it('fails after a chain of 4 redirects', async () => {
		const base = await start((q, s) => {
			const n = Number(q.url?.slice(1) || 0);
			s.statusCode = 302;
			s.setHeader('location', `/${n + 1}`);
			s.end();
		});
		expect(await safeFetch(`${base}/`, { allowAddress: any })).toEqual({
			ok: false,
			reason: 'too_many_redirects',
		});
	});

	it('re-validates each redirect hop', async () => {
		const base = await start((q, s) => {
			if (q.url === '/') {
				s.statusCode = 302;
				s.setHeader('location', `${base}/second`);
				s.end();
			} else s.end('x');
		});
		let calls = 0;
		const r = await safeFetch(`${base}/`, { allowAddress: () => ++calls === 1 });
		expect(r).toEqual({ ok: false, reason: 'blocked_address' });
	});

	it('rejects redirects to non-http schemes', async () => {
		const base = await start((_q, s) => {
			s.statusCode = 302;
			s.setHeader('location', 'file:///etc/passwd');
			s.end();
		});
		expect(await safeFetch(`${base}/`, { allowAddress: any })).toEqual({
			ok: false,
			reason: 'bad_url',
		});
	});

	it('rejects too-large bodies', async () => {
		const base = await start((_q, s) => s.end(Buffer.alloc(2 * 1024 * 1024 + 1)));
		expect(await safeFetch(`${base}/`, { allowAddress: any })).toEqual({
			ok: false,
			reason: 'too_large',
		});
	});

	it('times out', async () => {
		const base = await start(() => {});
		expect(await safeFetch(`${base}/`, { allowAddress: any, timeoutMs: 200 })).toEqual({
			ok: false,
			reason: 'timeout',
		});
	});

	it('maps 404 to http_error', async () => {
		const base = await start((_q, s) => {
			s.statusCode = 404;
			s.end('no');
		});
		expect(await safeFetch(`${base}/`, { allowAddress: any })).toEqual({
			ok: false,
			reason: 'http_error',
		});
	});

	it('rejects non-http urls', async () => {
		expect(await safeFetch('file:///etc/passwd')).toEqual({ ok: false, reason: 'bad_url' });
		expect(await safeFetch('ftp://x')).toEqual({ ok: false, reason: 'bad_url' });
		expect(await safeFetch('not a url')).toEqual({ ok: false, reason: 'bad_url' });
	});
});
