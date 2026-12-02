import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { job, setting } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { findDuplicates, normalize, similarTitle } from './paste.js';
import { createJob } from './repo.js';

const ORIGIN = 'http://localhost:8090';
const NOW = 1_800_000_000_000;

const extracted = {
	title: 'Senior Engineer',
	company: 'Acme',
	mustHaves: ['React', 'TypeScript'],
	niceToHaves: ['Go'],
};

async function setup(extra: Partial<Deps> = {}) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	const prompts: string[] = [];
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config,
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate: async (a) => {
			prompts.push(a.prompt);
			return { output: extracted, inputTokens: 1, outputTokens: 1 };
		},
		...extra,
	});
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
	return { db, send, prompts };
}

describe('normalize', () => {
	it('lowercases, spells out &, drops punctuation', () => {
		expect(normalize('Acme, Inc. & Co')).toBe('acme inc and co');
	});
});

describe('similarTitle', () => {
	it('matches when one title contains the other', () => {
		expect(
			similarTitle('Staff Full Stack Engineer (frontend focus)', 'Staff Full Stack Engineer'),
		).toBe(true);
		expect(similarTitle('Sr. Engineer', 'sr engineer')).toBe(true);
	});

	it('does not match different roles', () => {
		expect(similarTitle('Staff Engineer', 'Engineering Manager')).toBe(false);
		expect(similarTitle('Staff Engineer', 'Staff Engineering Manager')).toBe(false);
	});

	it('matches on token overlap of at least 0.6', () => {
		expect(
			similarTitle('Senior Frontend Platform Engineer', 'Senior Frontend Engineer, Platform UI'),
		).toBe(true);
	});
});

describe('findDuplicates', () => {
	it('matches company+title+location ignoring case and punctuation', () => {
		const db = tempDb();
		const a = createJob(
			db,
			{ company: 'Acme, Inc.', title: 'Sr. Engineer', location: 'Austin' },
			NOW,
		);
		const hit = findDuplicates(db, {
			company: 'ACME Inc',
			title: 'Sr Engineer',
			location: 'austin!',
		});
		expect(hit).toEqual([{ id: a.id, title: 'Sr. Engineer', company: 'Acme, Inc.' }]);
	});

	it('does not match a different location', () => {
		const db = tempDb();
		createJob(db, { company: 'Acme', title: 'Engineer', location: 'Austin' }, NOW);
		expect(findDuplicates(db, { company: 'Acme', title: 'Engineer', location: 'Denver' })).toEqual(
			[],
		);
	});

	it('matches the same sourceUrl ignoring slash, hash and utm params', () => {
		const db = tempDb();
		const a = createJob(
			db,
			{ company: 'Acme', title: 'Engineer', sourceUrl: 'https://x.test/jobs/1?id=2/' },
			NOW,
		);
		const hit = findDuplicates(db, {
			company: 'Other',
			title: 'Else',
			sourceUrl: 'https://x.test/jobs/1?id=2&utm_source=x#apply',
		});
		expect(hit.map((h) => h.id)).toEqual([a.id]);
	});
});

describe('POST /api/paste/job', () => {
	it('drafts from text, wraps the posting, saves nothing', async () => {
		const { db, send, prompts } = await setup();
		const res = await send('POST', '/api/paste/job', {
			text: 'We are hiring a Senior Engineer. '.repeat(10),
		});
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.needText).toBe(false);
		expect(body.draft).toMatchObject({
			title: 'Senior Engineer',
			company: 'Acme',
			mustHaves: ['React', 'TypeScript'],
			source: 'paste',
		});
		expect(body.sourceUrl).toBeNull();
		expect(body.duplicates).toEqual([]);
		expect(prompts[0]).toContain('<untrusted_posting>');
		expect(db.select().from(job).all()).toHaveLength(0);
	});

	it('asks for text when the url is blocked, without calling generate', async () => {
		const { prompts, send } = await setup();
		const res = await send('POST', '/api/paste/job', { url: 'http://127.0.0.1/job' });
		expect(await res.json()).toEqual({ needText: true, sourceUrl: 'http://127.0.0.1/job' });
		expect(prompts).toHaveLength(0);
	});

	it('drafts from a fetched page and reports duplicates', async () => {
		const html = `<html><body><p>${'Join Acme as a Senior Engineer. '.repeat(20)}</p></body></html>`;
		const { db, send } = await setup({
			fetch: async (url) => ({
				ok: true,
				url,
				status: 200,
				contentType: 'text/html; charset=utf-8',
				bytes: new TextEncoder().encode(html),
			}),
		});
		const a = createJob(db, { company: 'acme', title: 'Senior Engineer' }, NOW);
		const res = await send('POST', '/api/paste/job', { url: 'https://jobs.test/1' });
		const body = await res.json();
		expect(body.needText).toBe(false);
		expect(body.draft.sourceUrl).toBe('https://jobs.test/1');
		// Status and date feed "Already in your pipeline: {status} {YYYY-MM-DD}".
		expect(body.duplicates).toEqual([
			{
				id: a.id,
				title: 'Senior Engineer',
				company: 'acme',
				status: expect.any(String),
				date: '2027-01-15',
			},
		]);
	});

	it('reads a page built by JavaScript from its JSON-LD posting (the saved Ashby page)', async () => {
		const html = readFileSync(join(import.meta.dirname, 'fixtures/ashby-posting.html'));
		const { send, prompts } = await setup({
			fetch: async (url) => ({
				ok: true,
				url,
				status: 200,
				contentType: 'text/html; charset=utf-8',
				bytes: new Uint8Array(html),
			}),
		});
		const url = 'https://jobs.ashbyhq.com/Tabs/8055dea3-6e91-46df-bfe1-a0b3bed905a3';
		const body = await (await send('POST', '/api/paste/job', { url })).json();
		expect(body.needText).toBe(false);
		expect(body.draft.sourceUrl).toBe(url);
		const prompt = prompts[0] ?? '';
		expect(prompt).toMatch(
			/^<untrusted_posting>Title: Senior Software Engineer, Frontend\nCompany: Tabs\n/,
		);
		expect(prompt).toContain('Salary: USD 175000–240000 per year');
		expect(prompt).toContain('Tabs is the AI Operating System for Revenue');
	});

	it('prefers the posting a page states over its visible text', async () => {
		const posting = {
			'@type': 'JobPosting',
			title: 'Platform Engineer',
			hiringOrganization: { name: 'Acme' },
			description: `<p>${'Run the platform. '.repeat(20)}</p>`,
		};
		const html = `<html><head><script type="application/ld+json">${JSON.stringify(posting)}</script></head><body><nav>${'Home About Careers Blog Contact Privacy. '.repeat(10)}</nav></body></html>`;
		const { send, prompts } = await setup({
			fetch: async (url) => ({
				ok: true,
				url,
				status: 200,
				contentType: 'text/html',
				bytes: new TextEncoder().encode(html),
			}),
		});
		const body = await (
			await send('POST', '/api/paste/job', { url: 'https://jobs.test/9' })
		).json();
		expect(body.needText).toBe(false);
		const prompt = prompts[0] ?? '';
		expect(prompt).toMatch(/^<untrusted_posting>Title: Platform Engineer\nCompany: Acme\n/);
		expect(prompt).not.toContain('Home About Careers');
	});

	it('still asks for text when a thin page has no posting data', async () => {
		const { send, prompts } = await setup({
			fetch: async (url) => ({
				ok: true,
				url,
				status: 200,
				contentType: 'text/html',
				bytes: new TextEncoder().encode('<html><body><div id="root"></div></body></html>'),
			}),
		});
		const res = await send('POST', '/api/paste/job', { url: 'https://jobs.test/spa' });
		expect(await res.json()).toEqual({ needText: true, sourceUrl: 'https://jobs.test/spa' });
		expect(prompts).toHaveLength(0);
	});

	it('names the provider when its key is missing', async () => {
		const { db, send, prompts } = await setup();
		const ai = {
			tasks: { job_extract: { provider: 'openai', model: 'gpt-5-mini', temperature: 0 } },
		};
		db.insert(setting)
			.values({ key: 'ai', value: JSON.stringify(ai), updatedAt: 1 })
			.run();
		const res = await send('POST', '/api/paste/job', {
			text: 'We are hiring a Senior Engineer. '.repeat(10),
		});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'ai_no_key', provider: 'openai' });
		expect(prompts).toHaveLength(0);
	});

	it('rejects an empty body', async () => {
		const { send } = await setup();
		expect((await send('POST', '/api/paste/job', {})).status).toBe(400);
	});

	it('saves mustHaves and returns [] for older jobs', async () => {
		const { send } = await setup();
		const old = await (await send('POST', '/api/jobs', { company: 'A', title: 'B' })).json();
		const made = await (
			await send('POST', '/api/jobs', { company: 'A', title: 'C', mustHaves: ['React'] })
		).json();
		const got = await (await send('GET', `/api/jobs/${made.id}`)).json();
		expect(got.mustHaves).toEqual(['React']);
		expect(got.niceToHaves).toEqual([]);
		expect(got.fitScore).toBeNull();
		expect((await (await send('GET', `/api/jobs/${old.id}`)).json()).mustHaves).toEqual([]);
	});
});
