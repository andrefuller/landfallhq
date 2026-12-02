import { describe, expect, it, vi } from 'vitest';
import type { Deps } from '../http/context';
import { assertBoardHost, BoardFeedError, fetchBoard, fetchBoardMeta } from './fetch';
import { feedUrl } from './url';

const json = (body: string, init: ResponseInit = {}) =>
	new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const deps = (f: typeof fetch) => ({ boardFetch: f }) as unknown as Deps;
const codeOf = async (p: Promise<unknown>) => {
	try {
		await p;
	} catch (e) {
		expect(e).toBeInstanceOf(BoardFeedError);
		return (e as BoardFeedError).code;
	}
	return 'none';
};

describe('fetchBoard', () => {
	it('calls the feed once with the locked-down options', async () => {
		const f = vi.fn(async () => json('{"jobs":[]}'));
		expect(await fetchBoard(deps(f as unknown as typeof fetch), 'lever', 'acme')).toEqual({
			jobs: [],
		});
		expect(f).toHaveBeenCalledTimes(1);
		const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(feedUrl('lever', 'acme'));
		expect(init.redirect).toBe('error');
		expect(init.signal).toBeInstanceOf(AbortSignal);
		const h = new Headers(init.headers);
		expect(h.get('user-agent')).toBe('landfallhq');
		expect(h.get('cookie')).toBeNull();
	});
	it('maps failures to codes', async () => {
		const d = (f: () => Promise<Response>) => deps(f as unknown as typeof fetch);
		expect(
			await codeOf(
				fetchBoard(
					d(async () => new Response('x', { status: 404 })),
					'ashby',
					'a',
				),
			),
		).toBe('http_404');
		expect(
			await codeOf(
				fetchBoard(
					d(async () => new Response('<p>', { headers: { 'content-type': 'text/html' } })),
					'ashby',
					'a',
				),
			),
		).toBe('not_json');
		expect(
			await codeOf(
				fetchBoard(
					d(async () => json('{bad')),
					'ashby',
					'a',
				),
			),
		).toBe('not_json');
		expect(
			await codeOf(
				fetchBoard(
					d(async () => {
						throw new TypeError('down');
					}),
					'ashby',
					'a',
				),
			),
		).toBe('network');
		expect(
			await codeOf(
				fetchBoard(
					d(async () => {
						throw new DOMException('t', 'TimeoutError');
					}),
					'ashby',
					'a',
				),
			),
		).toBe('timeout');
	});
	it('rejects a body over 24 MB', async () => {
		const big = json(`["${'a'.repeat(24 * 1024 * 1024)}"]`);
		expect(
			await codeOf(fetchBoard(deps((async () => big) as unknown as typeof fetch), 'lever', 'a')),
		).toBe('too_big');
	});
	it('refuses a slug that would leave the allowed host', async () => {
		const f = vi.fn();
		expect(
			await codeOf(fetchBoard(deps(f as unknown as typeof fetch), 'lever', 'a/../../x?')),
		).toBe('bad_slug');
		expect(f).not.toHaveBeenCalled();
	});
});

describe('assertBoardHost', () => {
	it('allows only the three feed hosts over https', () => {
		for (const k of ['greenhouse', 'lever', 'ashby'] as const)
			expect(() => assertBoardHost(feedUrl(k, 'x'))).not.toThrow();
		for (const u of [
			'https://evil.com/x',
			'http://api.lever.co/x',
			'https://api.lever.co.evil.com/',
			'https://user@evil.com/',
			'nope',
		])
			expect(() => assertBoardHost(u), u).toThrow(BoardFeedError);
	});
});

describe('fetchBoardMeta', () => {
	it('reads the Greenhouse board record under the same rules', async () => {
		const f = vi.fn(async () => json('{"name":"Acme Inc"}'));
		expect(await fetchBoardMeta(deps(f as unknown as typeof fetch), 'greenhouse', 'acme')).toEqual({
			name: 'Acme Inc',
		});
		const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('https://boards-api.greenhouse.io/v1/boards/acme');
		expect(init.redirect).toBe('error');
		const bad = async () => new Response('x', { status: 500 });
		expect(
			await codeOf(fetchBoardMeta(deps(bad as unknown as typeof fetch), 'greenhouse', 'acme')),
		).toBe('http_500');
	});
});
