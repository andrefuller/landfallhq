import { afterEach, describe, expect, it, vi } from 'vitest';
import { gotenbergRenderer } from './gotenberg.js';

const PDF = new TextEncoder().encode('%PDF-1.7\n%test\n');
const ASSETS = [
	{ name: 'resume.css', bytes: new TextEncoder().encode('body{}') },
	{ name: 'fonts.css', bytes: new TextEncoder().encode('@font-face{}') },
	{ name: 'dm-sans.woff2', bytes: new Uint8Array([0x77, 0x4f, 0x46, 0x32]) },
];
const HTML = '<!DOCTYPE html><html></html>';

afterEach(() => {
	vi.useRealTimers();
});

/** A fetch that never answers until its signal aborts. */
const hanging: typeof fetch = (_url, init) =>
	new Promise((_, reject) => {
		init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
	});

describe('gotenbergRenderer', () => {
	it('posts Letter, 0.55in margins, printBackground and every asset', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const fake: typeof fetch = async (url, init) => {
			calls.push({ url: String(url), init });
			return new Response(PDF, { headers: { 'content-type': 'application/pdf' } });
		};
		const out = await gotenbergRenderer('http://gotenberg:3000/', fake).render(HTML, ASSETS);
		expect(out).toEqual(PDF);
		expect(calls).toHaveLength(1);
		const { url, init } = calls[0];
		expect(url).toBe('http://gotenberg:3000/forms/chromium/convert/html');
		expect(init?.method).toBe('POST');
		const form = init?.body as FormData;
		expect(form).toBeInstanceOf(FormData);
		expect(form.get('paperWidth')).toBe('8.5');
		expect(form.get('paperHeight')).toBe('11');
		for (const side of ['Top', 'Bottom', 'Left', 'Right'])
			expect(form.get(`margin${side}`)).toBe('0.55');
		expect(form.get('printBackground')).toBe('true');
		const files = form.getAll('files') as File[];
		expect(files.map((f) => f.name)).toEqual([
			'index.html',
			'resume.css',
			'fonts.css',
			'dm-sans.woff2',
		]);
		expect(await files[0].text()).toBe(HTML);
		expect(new Uint8Array(await files[3].arrayBuffer())).toEqual(ASSETS[2].bytes);
	});

	it('times out to an error', async () => {
		vi.useFakeTimers();
		let state = 'pending';
		const settled = gotenbergRenderer('http://gotenberg:3000', hanging)
			.render(HTML, [])
			.then(
				() => {
					state = 'resolved';
				},
				() => {
					state = 'rejected';
				},
			);
		await vi.advanceTimersByTimeAsync(29_000);
		expect(state).toBe('pending');
		await vi.advanceTimersByTimeAsync(1_000);
		await settled;
		expect(state).toBe('rejected');
	});

	it('a failed or non-PDF answer is an error', async () => {
		const notPdf: typeof fetch = async () => new Response('oops');
		await expect(gotenbergRenderer('http://g:3000', notPdf).render(HTML, [])).rejects.toThrow();
		const failed: typeof fetch = async () => new Response(PDF, { status: 500 });
		await expect(gotenbergRenderer('http://g:3000', failed).render(HTML, [])).rejects.toThrow();
	});

	it('available checks /health within 1.5 s', async () => {
		const urls: string[] = [];
		const ok: typeof fetch = async (url) => {
			urls.push(String(url));
			return new Response('{"status":"up"}');
		};
		expect(await gotenbergRenderer('http://gotenberg:3000', ok).available()).toBe(true);
		expect(urls).toEqual(['http://gotenberg:3000/health']);
		const down: typeof fetch = async () => {
			throw new TypeError('fetch failed');
		};
		expect(await gotenbergRenderer('http://gotenberg:3000', down).available()).toBe(false);
		const unhealthy: typeof fetch = async () => new Response('', { status: 503 });
		expect(await gotenbergRenderer('http://gotenberg:3000', unhealthy).available()).toBe(false);

		vi.useFakeTimers();
		const slow = gotenbergRenderer('http://gotenberg:3000', hanging).available();
		await vi.advanceTimersByTimeAsync(1_500);
		expect(await slow).toBe(false);
	});
});
