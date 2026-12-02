import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { company, contact, job, status } from '../db/schema.js';
import { saveUpload } from '../dol/files.js';
import type { Deps } from '../http/context.js';
import type { SafeFetchOptions, SafeFetchResult } from '../net/safe-fetch.js';
import { createSecretStore } from '../secrets.js';
import { keyA } from '../test/helpers.js';
import { suggestWebsites } from './evidence.js';
import { logosDir } from './logo.js';

const ORIGIN = 'http://localhost:8090';
const NOW = 1_800_000_000_000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup(extra: Partial<Deps> = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-cr-'));
	dirs.push(dir);
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	const queued: (() => Promise<void>)[] = [];
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
		DATABASE_PATH: databasePath,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const deps: Deps = {
		db,
		config,
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		background: (j) => {
			queued.push(j);
		},
		fetch: async () => ({ ok: false, reason: 'http_error' }),
		...extra,
	};
	const app = createApp(deps);
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const mk = (name: string, extra: Partial<typeof company.$inferInsert> = {}) =>
		db
			.insert(company)
			.values({ name, ...extra })
			.returning()
			.get();
	const multipart = (path: string, form: FormData) =>
		app.request(path, { method: 'POST', headers: { origin: ORIGIN, cookie }, body: form });
	const upload = (id: number, bytes: Uint8Array, name = 'logo.png', type = 'image/png') => {
		const form = new FormData();
		form.set('file', new File([bytes as BlobPart], name, { type }));
		return multipart(`/api/companies/${id}/logo`, form);
	};
	const rowOf = (id: number) => db.select().from(company).where(eq(company.id, id)).get();
	return { db, send, queued, mk, databasePath, upload, multipart, rowOf };
}

describe('suggestWebsites', () => {
	it('suggests an email domain of a contact at the company', async () => {
		const { db, mk } = await setup();
		const co = mk('Northwind Ads');
		db.insert(contact)
			.values({
				name: 'Jordan Lee',
				company: 'northwind ads',
				email: 'Jordan@Northwind-Ads.example',
				createdAt: NOW,
			})
			.run();
		expect(suggestWebsites(db, co.id)).toEqual([
			{
				website: 'https://northwind-ads.example',
				evidence: 'Email from Jordan Lee (Jordan@Northwind-Ads.example)',
			},
		]);
	});

	it('suggests job link hosts, de-duplicated, www stripped', async () => {
		const { db, mk } = await setup();
		const co = mk('Northwind Ads');
		const st = db.select().from(status).get();
		for (const sourceUrl of [
			'https://www.northwind-ads.example/a',
			'https://northwind-ads.example/b',
		])
			db.insert(job)
				.values({
					companyId: co.id,
					title: 'Eng',
					sourceUrl,
					statusId: st?.id ?? 1,
					createdAt: NOW,
					updatedAt: NOW,
					lastActivityAt: NOW,
				})
				.run();
		expect(suggestWebsites(db, co.id)).toEqual([
			{ website: 'https://northwind-ads.example', evidence: 'Job link on northwind-ads.example' },
		]);
	});

	it('ignores free mail and job boards', async () => {
		const { db, mk } = await setup();
		const co = mk('Northwind Ads');
		db.insert(contact)
			.values({ name: 'J', company: 'Northwind Ads', email: 'j@gmail.com', createdAt: NOW })
			.run();
		const st = db.select().from(status).get();
		db.insert(job)
			.values({
				companyId: co.id,
				title: 'Eng',
				sourceUrl: 'https://boards.greenhouse.io/x/1',
				statusId: st?.id ?? 1,
				createdAt: NOW,
				updatedAt: NOW,
				lastActivityAt: NOW,
			})
			.run();
		expect(suggestWebsites(db, co.id)).toEqual([]);
	});

	it('never uses the company name', async () => {
		const { db, mk } = await setup();
		expect(suggestWebsites(db, mk('Google').id)).toEqual([]);
	});
});

describe('company routes', () => {
	it('404s an unknown company on every route', async () => {
		const { send } = await setup();
		for (const [m, p] of [
			['GET', '/api/companies/99'],
			['PATCH', '/api/companies/99'],
			['POST', '/api/companies/99/refresh'],
			['POST', '/api/companies/99/suggest-website'],
			['GET', '/api/companies/99/logo'],
			['DELETE', '/api/companies/99/logo'],
		] as const)
			expect((await send(m, p, m === 'PATCH' ? {} : undefined)).status).toBe(404);
		expect(
			(await send('POST', '/api/companies/99/logo-url', { url: 'https://x.example/a.png' })).status,
		).toBe(404);
	});

	it('PATCH records edited fields and returns the detail', async () => {
		const { send, mk } = await setup();
		const co = mk('Acme');
		const res = await send('PATCH', `/api/companies/${co.id}`, { industry: 'Ads' });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ industry: 'Ads', editedFields: ['industry'] });
		const again = await send('PATCH', `/api/companies/${co.id}`, { industry: 'Ads' });
		expect(((await again.json()) as { editedFields: string[] }).editedFields).toEqual(['industry']);
	});

	it('two overlapping edits keep both edited fields', async () => {
		const { send, mk, upload, rowOf } = await setup();
		const co = mk('Acme');
		const res = await Promise.all([
			send('PATCH', `/api/companies/${co.id}`, { size: '50' }),
			send('PATCH', `/api/companies/${co.id}`, { industry: 'Ads' }),
			upload(co.id, PNG),
		]);
		expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
		expect(rowOf(co.id)?.editedFields.sort()).toEqual(['industry', 'logo', 'size']);
		expect(rowOf(co.id)).toMatchObject({ size: '50', industry: 'Ads' });
	});

	it('PATCH website sets manual source and queues one enrichment; null clears', async () => {
		const { send, mk, queued } = await setup();
		const co = mk('Acme');
		const res = await send('PATCH', `/api/companies/${co.id}`, { website: 'https://acme.example' });
		expect(await res.json()).toMatchObject({
			website: 'https://acme.example',
			websiteSource: 'manual',
		});
		expect(queued).toHaveLength(1);
		const cleared = await send('PATCH', `/api/companies/${co.id}`, { website: null });
		expect(await cleared.json()).toMatchObject({ website: null, websiteSource: null });
		expect(queued).toHaveLength(1);
	});

	it('PATCH rejects websiteSource and a clashing name', async () => {
		const { send, mk } = await setup();
		const co = mk('Acme');
		mk('Other');
		expect(
			(await send('PATCH', `/api/companies/${co.id}`, { websiteSource: 'evidence' })).status,
		).toBe(400);
		const clash = await send('PATCH', `/api/companies/${co.id}`, { name: 'OTHER' });
		expect(clash.status).toBe(409);
		expect(await clash.json()).toEqual({ error: 'conflict' });
		expect((await send('PATCH', `/api/companies/${co.id}`, { name: 'ACME' })).status).toBe(200);
	});

	it('PATCH rejects non-http(s) websites', async () => {
		const { send, mk } = await setup();
		const co = mk('Acme');
		for (const website of ['javascript:alert(1)', 'ftp://acme.test', 'data:text/html,hi'])
			expect((await send('PATCH', `/api/companies/${co.id}`, { website })).status).toBe(400);
		expect(
			(await send('PATCH', `/api/companies/${co.id}`, { website: 'https://acme.test' })).status,
		).toBe(200);
	});

	it('serves the logo with hardening headers; 404 without one', async () => {
		const { send, mk, databasePath } = await setup();
		const dir = logosDir(databasePath);
		mkdirSync(dir, { recursive: true });
		const stored = saveUpload(dir, PNG);
		const co = mk('Acme', { logoStoredName: stored, logoMime: 'image/png' });
		const res = await send('GET', `/api/companies/${co.id}/logo`);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('image/png');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(res.headers.get('content-disposition')).toBe('inline');
		expect(res.headers.get('content-security-policy')).toBe("default-src 'none'");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
		expect((await send('GET', `/api/companies/${mk('Bare').id}/logo`)).status).toBe(404);
		const gone = mk('Gone', { logoStoredName: 'missing', logoMime: 'image/png' });
		expect((await send('GET', `/api/companies/${gone.id}/logo`)).status).toBe(404);
	});

	it('refresh without a website is 409 no_website', async () => {
		const { send, mk } = await setup();
		const res = await send('POST', `/api/companies/${mk('Acme').id}/refresh`);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'no_website' });
	});

	it('refresh with a failing fetch is 200 with fetchError and the logo kept', async () => {
		const { send, mk } = await setup();
		const co = mk('Acme', {
			website: 'https://acme.example',
			logoStoredName: 'keep',
			logoMime: 'image/png',
		});
		const res = await send('POST', `/api/companies/${co.id}/refresh`);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			fetchError: 'fetch_failed',
			logoUrl: `/api/companies/${co.id}/logo?v=0`,
		});
	});

	it('suggest-website returns suggestions', async () => {
		const { send, mk } = await setup();
		const res = await send('POST', `/api/companies/${mk('Google').id}/suggest-website`);
		expect(await res.json()).toEqual({ suggestions: [] });
	});
});

describe('supplied logos', () => {
	const KB512 = 512 * 1024;
	const pngOf = (size: number) => {
		const b = new Uint8Array(size);
		b.set(PNG);
		return b;
	};

	it('upload: a PNG is stored, marked as their edit, and served with the strict CSP', async () => {
		const { upload, mk, send } = await setup();
		const co = mk('Acme');
		const res = await upload(co.id, PNG);
		expect(res.status).toBe(200);
		const detail = (await res.json()) as { logoUrl: string; logoSupplied: boolean };
		// A supplied logo is not a fetch: fetchedAt stays unset.
		expect(detail).toMatchObject({ logoSupplied: true, editedFields: ['logo'], fetchedAt: null });
		expect(detail.logoUrl).toBe(`/api/companies/${co.id}/logo?v=${NOW}`);
		const logo = await send('GET', detail.logoUrl);
		expect(logo.status).toBe(200);
		expect(logo.headers.get('content-type')).toBe('image/png');
		expect(logo.headers.get('content-security-policy')).toBe("default-src 'none'");
		expect(new Uint8Array(await logo.arrayBuffer())).toEqual(PNG);
	});

	it('upload: SVG or text is 400 bad_file and nothing is stored', async () => {
		const { upload, mk, rowOf, databasePath } = await setup();
		const co = mk('Acme');
		const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
		const bad = [
			await upload(co.id, svg, 'logo.svg', 'image/svg+xml'),
			await upload(co.id, new TextEncoder().encode('hello'), 'logo.png', 'image/png'),
		];
		for (const res of bad) {
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: 'bad_file' });
		}
		expect(rowOf(co.id)?.logoStoredName).toBeNull();
		expect(existsSync(logosDir(databasePath)) && readdirSync(logosDir(databasePath))).toBeFalsy();
	});

	it('upload: exactly 512 KB fits; 512 KB + 1 byte is 413 too_large', async () => {
		const { upload, mk, rowOf } = await setup();
		const co = mk('Acme');
		expect((await upload(co.id, pngOf(KB512))).status).toBe(200);
		const before = rowOf(co.id)?.logoStoredName;
		const res = await upload(co.id, pngOf(KB512 + 1));
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ error: 'too_large' });
		expect(rowOf(co.id)?.logoStoredName).toBe(before);
	});

	it('upload: the route takes multipart only; logo-url stays JSON-only', async () => {
		const { send, mk, multipart } = await setup();
		const co = mk('Acme');
		expect((await send('POST', `/api/companies/${co.id}/logo`, { x: 1 })).status).toBe(415);
		const form = new FormData();
		form.set('url', 'https://x.example/a.png');
		expect((await multipart(`/api/companies/${co.id}/logo-url`, form)).status).toBe(415);
	});

	it('upload: a new logo replaces the previous file', async () => {
		const { upload, mk, rowOf, databasePath } = await setup();
		const co = mk('Acme');
		await upload(co.id, PNG);
		const first = rowOf(co.id)?.logoStoredName;
		await upload(co.id, pngOf(20));
		const second = rowOf(co.id)?.logoStoredName;
		expect(second).not.toBe(first);
		expect(readdirSync(logosDir(databasePath))).toEqual([second]);
		expect(rowOf(co.id)?.editedFields).toEqual(['logo']);
	});

	it('logo-url: the real safe fetch refuses a private address; 422 and nothing stored', async () => {
		const { send, mk, rowOf, databasePath } = await setup({ fetch: undefined });
		const co = mk('Acme');
		const res = await send('POST', `/api/companies/${co.id}/logo-url`, {
			url: 'http://127.0.0.1/x.png',
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({ error: 'fetch_failed' });
		expect(rowOf(co.id)).toMatchObject({ logoStoredName: null, editedFields: [] });
		expect(existsSync(logosDir(databasePath))).toBe(false);
	});

	it('logo-url: fetched once through deps.fetch; SVG is 400 bad_file, PNG is stored', async () => {
		const calls: [string, SafeFetchOptions | undefined][] = [];
		let body = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
		const fetch = async (url: string, opts?: SafeFetchOptions): Promise<SafeFetchResult> => {
			calls.push([url, opts]);
			return { ok: true, url, status: 200, contentType: 'image/png', bytes: body };
		};
		const { send, mk, rowOf } = await setup({ fetch });
		const co = mk('Acme');
		const url = 'https://cdn.example/logo.png';
		const svg = await send('POST', `/api/companies/${co.id}/logo-url`, { url });
		expect(svg.status).toBe(400);
		expect(await svg.json()).toEqual({ error: 'bad_file' });
		expect(rowOf(co.id)?.logoStoredName).toBeNull();
		body = PNG;
		const ok = await send('POST', `/api/companies/${co.id}/logo-url`, { url });
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ logoSupplied: true });
		expect(calls).toEqual([
			[url, { maxBytes: 512 * 1024, accept: 'image/*' }],
			[url, { maxBytes: 512 * 1024, accept: 'image/*' }],
		]);
	});

	it('logo-url: an image over 512 KB is 413 too_large, not a blocked site', async () => {
		const { send, mk, rowOf } = await setup({
			fetch: async () => ({ ok: false, reason: 'too_large' }),
		});
		const co = mk('Acme');
		const res = await send('POST', `/api/companies/${co.id}/logo-url`, {
			url: 'https://cdn.example/huge.png',
		});
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ error: 'too_large' });
		expect(rowOf(co.id)?.logoStoredName).toBeNull();
	});

	it('logo-url: rejects non-http(s) and over-long URLs without fetching', async () => {
		const calls: string[] = [];
		const { send, mk } = await setup({
			fetch: async (url) => {
				calls.push(url);
				return { ok: false, reason: 'http_error' };
			},
		});
		const co = mk('Acme');
		for (const url of [
			'javascript:alert(1)',
			'file:///etc/passwd',
			`https://x.example/${'a'.repeat(2000)}`,
		])
			expect((await send('POST', `/api/companies/${co.id}/logo-url`, { url })).status).toBe(400);
		expect((await send('POST', `/api/companies/${co.id}/logo-url`, {})).status).toBe(400);
		expect(calls).toEqual([]);
	});

	it('DELETE removes the file and the mark, and fetches nothing', async () => {
		const calls: string[] = [];
		const { upload, send, mk, rowOf, queued, databasePath } = await setup({
			fetch: async (url) => {
				calls.push(url);
				return { ok: false, reason: 'http_error' };
			},
		});
		const co = mk('Acme', { website: 'https://acme.example', editedFields: ['industry'] });
		await upload(co.id, PNG);
		const res = await send('DELETE', `/api/companies/${co.id}/logo`);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			logoUrl: null,
			logoSupplied: false,
			editedFields: ['industry'],
		});
		expect(rowOf(co.id)).toMatchObject({ logoStoredName: null, logoMime: null });
		expect(readdirSync(logosDir(databasePath))).toEqual([]);
		expect(queued).toHaveLength(0);
		expect(calls).toEqual([]);
	});
});

describe('document color', () => {
	const fromLogo = (send: Awaited<ReturnType<typeof setup>>['send'], id: number, color: string) =>
		send('POST', `/api/companies/${id}/doc-color-from-logo`, { color });

	it('from-logo writes the color and answers with the detail; null until read', async () => {
		const { send, mk } = await setup();
		const co = mk('Larkspur');
		expect(await (await send('GET', `/api/companies/${co.id}`)).json()).toMatchObject({
			docColor: null,
		});
		const res = await fromLogo(send, co.id, '#7a005d');
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ docColor: '#7a005d', editedFields: [] });
		expect(await (await fromLogo(send, co.id, '')).json()).toMatchObject({ docColor: '' });
	});

	it('from-logo takes only "" or a lowercase #rrggbb', async () => {
		const { send, mk } = await setup();
		const co = mk('Larkspur');
		for (const color of ['#7A005D', 'red', '#7a005', null])
			expect((await fromLogo(send, co.id, color as string)).status).toBe(400);
		expect((await fromLogo(send, 99, '#7a005d')).status).toBe(404);
	});

	it("from-logo doesn't overwrite a color you set", async () => {
		const { send, mk, rowOf } = await setup();
		const co = mk('Larkspur');
		const res = await send('PATCH', `/api/companies/${co.id}`, { docColor: '#112233' });
		expect(await res.json()).toMatchObject({ docColor: '#112233', editedFields: ['docColor'] });
		expect(await (await fromLogo(send, co.id, '#7a005d')).json()).toMatchObject({
			docColor: '#112233',
		});
		expect(rowOf(co.id)?.docColor).toBe('#112233');
	});

	it('a logo change resets an unedited color, and keeps one you set', async () => {
		const { send, mk, upload, rowOf } = await setup();
		const co = mk('Larkspur', { docColor: '#7a005d' });
		await upload(co.id, PNG);
		expect(rowOf(co.id)?.docColor).toBeNull();
		await fromLogo(send, co.id, '#7a005d');
		await send('DELETE', `/api/companies/${co.id}/logo`);
		expect(rowOf(co.id)?.docColor).toBeNull();
		await send('PATCH', `/api/companies/${co.id}`, { docColor: '#112233' });
		await upload(co.id, PNG);
		await send('DELETE', `/api/companies/${co.id}/logo`);
		expect(rowOf(co.id)?.docColor).toBe('#112233');
	});
});
