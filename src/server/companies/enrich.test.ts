import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { company } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import type { SafeFetchResult } from '../net/safe-fetch.js';
import { createSecretStore } from '../secrets.js';
import { keyA } from '../test/helpers.js';
import { enrichCompany } from './enrich.js';
import { fetchLogo, logosDir, removeLogo, sniffImage, storeLogo } from './logo.js';

const ORIGIN = 'http://localhost:8090';
const NOW = 1_800_000_000_000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const bytes = (s: string) => new TextEncoder().encode(s);

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const okRes = (url: string, b: Uint8Array, contentType: string): SafeFetchResult => ({
	ok: true,
	url,
	status: 200,
	contentType,
	bytes: b,
});
const HOME = `<html><head><link rel="apple-touch-icon" href="/touch.png">
<meta property="og:image" content="/og.png"></head><body>Acme builds ad tools. 50 people.</body></html>`;
const SITE = 'https://acme.example';

function pages(map: Record<string, SafeFetchResult>) {
	return async (url: string) => map[url] ?? ({ ok: false, reason: 'http_error' } as const);
}

async function setup(extra: Partial<Deps> = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-co-'));
	dirs.push(dir);
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	const jobs: (() => Promise<void>)[] = [];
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
			jobs.push(j);
		},
		fetch: pages({
			[`${SITE}/`]: okRes(`${SITE}/`, bytes(HOME), 'text/html'),
			[`${SITE}`]: okRes(`${SITE}/`, bytes(HOME), 'text/html'),
			[`${SITE}/og.png`]: okRes(`${SITE}/og.png`, PNG, 'image/png'),
		}),
		generate: async () => ({
			output: { size: '50 people', industry: 'Ads', description: 'Ad tools.' },
			inputTokens: 1,
			outputTokens: 1,
		}),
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
	const drain = async () => {
		for (const j of jobs.splice(0)) await j();
	};
	const row = () => db.select().from(company).get();
	return { deps, db, send, jobs, drain, row, databasePath };
}

describe('sniffImage', () => {
	it('recognises the five types and rejects svg and text', () => {
		expect(sniffImage(PNG)).toBe('image/png');
		expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
		expect(sniffImage(bytes('GIF89a....'))).toBe('image/gif');
		expect(sniffImage(bytes('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
		expect(sniffImage(new Uint8Array([0, 0, 1, 0, 1, 0]))).toBe('image/x-icon');
		expect(sniffImage(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
		expect(sniffImage(bytes('hello world'))).toBeNull();
	});
});

describe('fetchLogo', () => {
	it('skips a failing apple-touch-icon and takes the og:image png', async () => {
		const logo = await fetchLogo(
			`${SITE}/`,
			HOME,
			pages({ [`${SITE}/og.png`]: okRes(`${SITE}/og.png`, PNG, 'image/png') }),
		);
		expect(logo).toEqual({ bytes: PNG, mime: 'image/png' });
	});

	it('is null when every candidate fails', async () => {
		expect(await fetchLogo(`${SITE}/`, HOME, pages({}))).toBeNull();
	});
});

describe('enrichCompany', () => {
	it('runs once automatically on job create and shows in the list', async () => {
		const { send, jobs, drain, row, databasePath } = await setup();
		await send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		expect(jobs).toHaveLength(1);
		await drain();
		const c = row();
		expect(c?.industry).toBe('Ads');
		expect(c?.logoStoredName).toBeTruthy();
		expect(c?.logoMime).toBe('image/png');
		expect(c?.fetchedAt).toBe(NOW);
		expect(c?.fetchError).toBeNull();
		expect(c?.websiteSource).toBe('job');
		expect(existsSync(join(logosDir(databasePath), c?.logoStoredName ?? ''))).toBe(true);
		const list = (await (await send('GET', '/api/jobs')).json()) as {
			jobs: { company: { logoUrl: string | null } }[];
		};
		expect(list.jobs[0]?.company.logoUrl).toBe(`/api/companies/${c?.id}/logo?v=${NOW}`);
	});

	it('queues only when the website actually changes', async () => {
		const { send, jobs, drain } = await setup();
		await send('POST', '/api/jobs', { company: 'Acme', title: 'A', website: SITE });
		await drain();
		await send('POST', '/api/jobs', { company: 'Acme', title: 'B', website: SITE });
		expect(jobs).toHaveLength(0);
		const second = (await (
			await send('POST', '/api/jobs', { company: 'Beta', title: 'C' })
		).json()) as { id: number };
		expect(jobs).toHaveLength(0);
		await send('PATCH', `/api/jobs/${second.id}`, { website: 'https://beta.example' });
		expect(jobs).toHaveLength(1);
	});

	it('queues nothing for a company without a website', async () => {
		const { send, jobs } = await setup();
		await send('POST', '/api/jobs', { company: 'Acme', title: 'Eng' });
		expect(jobs).toHaveLength(0);
	});

	it('never overwrites edited fields', async () => {
		const { send, drain, row, db, deps } = await setup({
			generate: async () => ({
				output: { size: '60', industry: 'Ads', description: 'New.' },
				inputTokens: 1,
				outputTokens: 1,
			}),
		});
		await send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		db.update(company)
			.set({ industry: 'Fintech', editedFields: ['industry'] })
			.run();
		await drain();
		await enrichCompany(deps, row()?.id ?? 0);
		const c = row();
		expect(c?.industry).toBe('Fintech');
		expect(c?.size).toBe('60');
		expect(c?.description).toBe('New.');
	});

	it('records fetch_failed and leaves the rest alone when the homepage fails', async () => {
		const ctx = await setup();
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		await ctx.drain();
		const before = ctx.row();
		await enrichCompany({ ...ctx.deps, fetch: pages({}) }, before?.id ?? 0);
		const after = ctx.row();
		expect(after?.fetchError).toBe('fetch_failed');
		expect({ ...after, fetchError: null }).toEqual(before);
	});

	it('keeps details and records the AI error when the AI fails, still storing the logo', async () => {
		const ctx = await setup({
			generate: async () => {
				throw new Error('down');
			},
		});
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		await ctx.drain();
		const c = ctx.row();
		expect(c?.fetchError).toBe('ai_unavailable');
		expect(c?.logoStoredName).toBeTruthy();
		expect(c?.industry).toBeNull();
	});

	it('replaces the old logo file', async () => {
		const ctx = await setup();
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		await ctx.drain();
		const first = ctx.row()?.logoStoredName ?? '';
		await enrichCompany(ctx.deps, ctx.row()?.id ?? 0);
		const second = ctx.row()?.logoStoredName ?? '';
		expect(second).not.toBe(first);
		expect(existsSync(join(logosDir(ctx.databasePath), first))).toBe(false);
		expect(existsSync(join(logosDir(ctx.databasePath), second))).toBe(true);
	});

	it('a fetched logo resets an unedited document color', async () => {
		const ctx = await setup();
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		ctx.db.update(company).set({ docColor: '#7a005d' }).run();
		await ctx.drain();
		expect(ctx.row()?.docColor).toBeNull();
	});

	it('keeps an edit made while enrichment is running', async () => {
		let edit = () => {};
		const ctx = await setup({
			generate: async () => {
				edit();
				return { output: { industry: 'Ads', size: '9' }, inputTokens: 1, outputTokens: 1 };
			},
		});
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		edit = () =>
			ctx.db
				.update(company)
				.set({ industry: 'Fintech', editedFields: ['industry'] })
				.run();
		await ctx.drain();
		expect(ctx.row()?.industry).toBe('Fintech');
		expect(ctx.row()?.size).toBe('9');
	});

	it('an older run for an abandoned website finishing last changes nothing', async () => {
		const OLD = 'https://old.example';
		const NEW = 'https://new.example';
		const page = (u: string, t: string) =>
			okRes(`${u}/`, bytes(`<html><body>${t}</body></html>`), 'text/html');
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const ctx = await setup({
			fetch: pages({
				[OLD]: page(OLD, 'OldSite'),
				[NEW]: page(NEW, 'NewSite'),
				[`${OLD}/favicon.ico`]: okRes(`${OLD}/favicon.ico`, PNG, 'image/png'),
				[`${NEW}/favicon.ico`]: okRes(`${NEW}/favicon.ico`, PNG, 'image/png'),
			}),
			generate: async (a) => {
				if (a.prompt.includes('OldSite')) await gate;
				const industry = a.prompt.includes('OldSite') ? 'Old' : 'New';
				return { output: { industry }, inputTokens: 1, outputTokens: 1 };
			},
		});
		const sent = await ctx.send('POST', '/api/jobs', {
			company: 'Acme',
			title: 'Eng',
			website: OLD,
		});
		const { id } = (await sent.json()) as { id: number };
		const older = ctx.jobs.splice(0)[0]?.();
		await ctx.send('PATCH', `/api/jobs/${id}`, { website: NEW });
		await ctx.drain();
		release();
		await older;
		const c = ctx.row();
		expect(c?.website).toBe(NEW);
		expect(c?.industry).toBe('New');
		expect(readdirSync(logosDir(ctx.databasePath))).toEqual([c?.logoStoredName]);
	});

	it('refresh with a supplied logo keeps it, fetches no candidates, and updates details', async () => {
		const calls: string[] = [];
		const site = pages({
			[SITE]: okRes(`${SITE}/`, bytes(HOME), 'text/html'),
			[`${SITE}/og.png`]: okRes(`${SITE}/og.png`, PNG, 'image/png'),
		});
		const ctx = await setup({
			fetch: async (url) => {
				calls.push(url);
				return site(url);
			},
		});
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		ctx.jobs.splice(0);
		const id = ctx.row()?.id ?? 0;
		const mine = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
		expect(storeLogo(ctx.deps, id, mine)).toBe('ok');
		const supplied = ctx.row();
		const res = await ctx.send('POST', `/api/companies/${id}/refresh`);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ industry: 'Ads', logoSupplied: true });
		const c = ctx.row();
		expect(c?.logoStoredName).toBe(supplied?.logoStoredName);
		expect(c?.logoMime).toBe('image/jpeg');
		expect(calls).toEqual([SITE]);
		expect(readdirSync(logosDir(ctx.databasePath))).toEqual([supplied?.logoStoredName]);
	});

	it('a logo supplied while a run is fetching wins over the fetched one', async () => {
		let supply = () => {};
		const ctx = await setup({
			generate: async () => {
				supply();
				return { output: { industry: 'Ads' }, inputTokens: 1, outputTokens: 1 };
			},
		});
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		const id = ctx.row()?.id ?? 0;
		const mine = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
		supply = () => {
			expect(storeLogo(ctx.deps, id, mine)).toBe('ok');
		};
		await ctx.drain();
		const c = ctx.row();
		expect(c?.logoMime).toBe('image/jpeg');
		expect(c?.editedFields).toEqual(['logo']);
		expect(c?.industry).toBe('Ads');
		expect(readdirSync(logosDir(ctx.databasePath))).toEqual([c?.logoStoredName]);
	});

	it('a logo removed while a Refresh is fetching is not brought back', async () => {
		let during = () => {};
		const ctx = await setup({
			generate: async () => {
				during();
				return { output: { industry: 'Ads' }, inputTokens: 1, outputTokens: 1 };
			},
		});
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		await ctx.drain();
		const id = ctx.row()?.id ?? 0;
		expect(ctx.row()?.logoStoredName).toBeTruthy();
		during = () => removeLogo(ctx.deps, id);
		const res = await ctx.send('POST', `/api/companies/${id}/refresh`);
		expect(await res.json()).toMatchObject({ logoUrl: null, industry: 'Ads' });
		expect(ctx.row()).toMatchObject({ logoStoredName: null, logoMime: null });
		expect(readdirSync(logosDir(ctx.databasePath))).toEqual([]);
	});

	it('fetchedAt is when details were fetched; the logo URL changes only with the logo', async () => {
		let now = NOW;
		const ctx = await setup({ now: () => now });
		await ctx.send('POST', '/api/jobs', { company: 'Acme', title: 'Eng', website: SITE });
		await ctx.drain();
		const id = ctx.row()?.id ?? 0;
		const first = (await (await ctx.send('GET', `/api/companies/${id}`)).json()) as {
			logoUrl: string;
			fetchedAt: number;
		};
		expect(first).toMatchObject({ fetchedAt: NOW, logoUrl: `/api/companies/${id}/logo?v=${NOW}` });
		now = NOW + 1000;
		expect(storeLogo(ctx.deps, id, PNG)).toBe('ok');
		now = NOW + 2000;
		const res = await ctx.send('POST', `/api/companies/${id}/refresh`);
		// Details were fetched again; the supplied logo is the same file, so its URL is unchanged.
		expect(await res.json()).toMatchObject({
			fetchedAt: NOW + 2000,
			logoUrl: `/api/companies/${id}/logo?v=${NOW + 1000}`,
		});
	});
});
