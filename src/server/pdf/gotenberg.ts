import type { PdfRenderer } from './renderer.js';

const HEALTH_MS = 1_500;
const RENDER_MS = 30_000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46]; // %PDF

/** US Letter, 0.55in margins, backgrounds printed (global constraints). Inches. */
const PAGE = {
	paperWidth: '8.5',
	paperHeight: '11',
	marginTop: '0.55',
	marginBottom: '0.55',
	marginLeft: '0.55',
	marginRight: '0.55',
	printBackground: 'true',
};

/** `fetchImpl(url, init)` aborted after `ms` (setTimeout, so fake timers can drive it in tests). */
async function timed(fetchImpl: typeof fetch, url: string, init: RequestInit, ms: number) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(new Error(`timed out after ${ms} ms`)), ms);
	try {
		const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
		return { res, bytes: new Uint8Array(await res.arrayBuffer()) };
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Gotenberg's Chromium HTML route. The URL is config (GOTENBERG_URL), never user input, so plain
 * fetch is fine. Gotenberg gets the document and its assets as files; it never fetches the app.
 */
export function gotenbergRenderer(baseUrl: string, fetchImpl: typeof fetch = fetch): PdfRenderer {
	const base = baseUrl.replace(/\/+$/, '');
	return {
		async available() {
			try {
				return (await timed(fetchImpl, `${base}/health`, {}, HEALTH_MS)).res.ok;
			} catch {
				return false;
			}
		},
		async render(html, assets) {
			const form = new FormData();
			form.append('files', new Blob([html], { type: 'text/html' }), 'index.html');
			for (const a of assets) form.append('files', new Blob([new Uint8Array(a.bytes)]), a.name);
			for (const [k, v] of Object.entries(PAGE)) form.append(k, v);
			const { res, bytes } = await timed(
				fetchImpl,
				`${base}/forms/chromium/convert/html`,
				{ method: 'POST', body: form },
				RENDER_MS,
			);
			if (!res.ok) throw new Error(`Gotenberg answered ${res.status}`);
			if (!PDF_MAGIC.every((b, i) => bytes[i] === b)) throw new Error('Gotenberg sent no PDF');
			return bytes;
		},
	};
}
