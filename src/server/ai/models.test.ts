import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiUsage, ModelList } from '../../shared/ai.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { aiRun, syncState } from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { clearModelCache, listModels, modelCaps, resetModelCacheForTests } from './models.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2027-03-15T12:00:00Z');
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const RESPONSES: Record<string, () => Response> = {
	'https://api.anthropic.com/v1/models?limit=1000': () =>
		json({ data: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }] }),
	'https://api.openai.com/v1/models': () =>
		json({
			data: [
				{ id: 'whisper-1' },
				{ id: 'gpt-4o-realtime-preview' },
				{ id: 'text-embedding-3-small' },
				{ id: 'o3-mini' },
				{ id: 'gpt-5-mini' },
				{ id: 'chatgpt-4o-latest' },
				{ id: 'gpt-4o-mini-tts' },
			],
		}),
	'https://openrouter.ai/api/v1/models': () =>
		json({
			data: [
				{
					id: 'z/b',
					name: 'B',
					pricing: { prompt: '0.00000015', completion: '0.0000006' },
					supported_parameters: ['temperature', 'tools'],
				},
				{ id: 'a/a', name: 'A', pricing: { prompt: '0', completion: '0' } },
				{
					id: 'c/c',
					name: 'C',
					pricing: { prompt: '0', completion: '0' },
					supported_parameters: ['tools', 'structured_outputs'],
				},
			],
		}),
	'http://ollama.test:11434/api/tags': () =>
		json({ models: [{ name: 'qwen2.5:7b' }, { name: 'llama3:8b' }] }),
};

function rig(overrides: Record<string, () => Response> = {}) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	const calls: { url: string; headers: Record<string, string> }[] = [];
	const providerFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers)) });
		const r = { ...RESPONSES, ...overrides }[url];
		if (!r) throw new Error(`unexpected ${url}`);
		return r();
	}) as typeof fetch;
	let now = NOW;
	const deps = { db, secrets, now: () => now, providerFetch };
	return { db, secrets, calls, deps, tick: (ms: number) => (now += ms) };
}

beforeEach(() => {
	resetModelCacheForTests();
});

describe('listModels', () => {
	it('maps anthropic, with its key headers', async () => {
		const { secrets, deps, calls } = rig();
		secrets.set('anthropic_api_key', 'sk-ant');
		const list = await listModels(deps, 'anthropic');
		expect(list).toEqual({
			provider: 'anthropic',
			models: [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }],
			fetchedAt: NOW,
			error: null,
		});
		expect(calls[0]?.headers['x-api-key']).toBe('sk-ant');
		expect(calls[0]?.headers['anthropic-version']).toBe('2023-06-01');
	});

	it('filters the OpenAI list and sorts by id', async () => {
		const { secrets, deps, calls } = rig();
		secrets.set('openai_api_key', 'sk-oa');
		const list = await listModels(deps, 'openai');
		expect(list.models.map((m) => m.id)).toEqual(['chatgpt-4o-latest', 'gpt-5-mini', 'o3-mini']);
		expect(calls[0]?.headers.authorization).toBe('Bearer sk-oa');
	});

	it('maps OpenRouter prices per million tokens and parameters', async () => {
		const { secrets, deps } = rig();
		secrets.set('openrouter_api_key', 'sk-or');
		const list = await listModels(deps, 'openrouter');
		expect(list.models).toEqual([
			{ id: 'a/a', name: 'A', inputPerMTok: 0, outputPerMTok: 0 },
			{
				id: 'c/c',
				name: 'C',
				inputPerMTok: 0,
				outputPerMTok: 0,
				supportedParameters: ['tools', 'structured_outputs'],
			},
			{
				id: 'z/b',
				name: 'B',
				inputPerMTok: 0.15,
				outputPerMTok: 0.6,
				supportedParameters: ['temperature', 'tools'],
			},
		]);
	});

	it('maps Ollama tags from the configured base URL, no key', async () => {
		const { db, deps, calls } = rig();
		const { setting } = await import('../db/schema.js');
		db.insert(setting)
			.values({
				key: 'ai',
				value: JSON.stringify({ ollamaBaseUrl: 'http://ollama.test:11434/api' }),
				updatedAt: 1,
			})
			.run();
		const list = await listModels(deps, 'ollama');
		expect(list.models.map((m) => m.id)).toEqual(['llama3:8b', 'qwen2.5:7b']);
		expect(calls).toHaveLength(1);
	});

	it('caches for 24 h and refreshes on demand', async () => {
		const { secrets, deps, calls, tick } = rig();
		secrets.set('openai_api_key', 'sk');
		await listModels(deps, 'openai');
		tick(23 * 3_600_000);
		await listModels(deps, 'openai');
		expect(calls).toHaveLength(1);
		await listModels(deps, 'openai', { refresh: true });
		expect(calls).toHaveLength(2);
		tick(25 * 3_600_000);
		await listModels(deps, 'openai');
		expect(calls).toHaveLength(3);
	});

	it('a missing key gives ai_no_key without fetching', async () => {
		const { deps, calls } = rig();
		expect(await listModels(deps, 'openai')).toEqual({
			provider: 'openai',
			models: [],
			fetchedAt: null,
			error: 'ai_no_key',
		});
		expect(calls).toHaveLength(0);
	});

	it('a 401 or 403 gives ai_bad_key, and is not cached', async () => {
		const { secrets, deps, calls } = rig({
			'https://api.openai.com/v1/models': () => json({}, 401),
		});
		secrets.set('openai_api_key', 'bad');
		expect((await listModels(deps, 'openai')).error).toBe('ai_bad_key');
		await listModels(deps, 'openai');
		expect(calls).toHaveLength(2);
	});

	it('a network error or 500 gives unavailable', async () => {
		const { secrets, deps } = rig({
			'https://api.openai.com/v1/models': () => {
				throw new TypeError('fetch failed');
			},
			'https://openrouter.ai/api/v1/models': () => json({}, 500),
		});
		secrets.set('openai_api_key', 'k');
		secrets.set('openrouter_api_key', 'k');
		for (const p of ['openai', 'openrouter'] as const) {
			const l = await listModels(deps, p);
			expect(l).toMatchObject({ models: [], fetchedAt: null, error: 'unavailable' });
		}
	});

	it("reads each model's output limit from the Anthropic and OpenRouter lists", async () => {
		const { db, secrets, deps } = rig({
			'https://api.anthropic.com/v1/models?limit=1000': () =>
				json({ data: [{ id: 'claude-old', display_name: 'Old', max_tokens: 8192 }] }),
			'https://openrouter.ai/api/v1/models': () =>
				json({
					data: [
						{ id: 'old/model', top_provider: { max_completion_tokens: 4096 } },
						{ id: 'new/model', top_provider: { max_completion_tokens: null } },
					],
				}),
		});
		secrets.set('anthropic_api_key', 'k');
		secrets.set('openrouter_api_key', 'k');
		expect((await listModels(deps, 'anthropic')).models).toEqual([
			{ id: 'claude-old', name: 'Old', maxOutputTokens: 8192 },
		]);
		expect((await listModels(deps, 'openrouter')).models).toEqual([
			{ id: 'new/model' },
			{ id: 'old/model', maxOutputTokens: 4096 },
		]);
		expect(modelCaps(db, 'anthropic', 'claude-old').maxOutputTokens).toBe(8192);
		expect(modelCaps(db, 'openrouter', 'old/model').maxOutputTokens).toBe(4096);
		expect(modelCaps(db, 'openrouter', 'new/model').maxOutputTokens).toBeUndefined();
	});

	it('modelCaps uses the cached OpenRouter list, else capsFor', async () => {
		const { db, secrets, deps } = rig();
		secrets.set('openrouter_api_key', 'k');
		expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({ temperature: false, structured: 'json' });
		await listModels(deps, 'openrouter');
		expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({ temperature: true, structured: 'json' });
		expect(modelCaps(db, 'openrouter', 'c/c')).toEqual({ temperature: false, structured: 'tool' });
		expect(modelCaps(db, 'anthropic', 'claude-sonnet-5-5').temperature).toBe(false);
	});

	it('capabilities survive a restart, from the stored list', async () => {
		const { db, secrets, deps } = rig();
		secrets.set('openrouter_api_key', 'k');
		await listModels(deps, 'openrouter');
		resetModelCacheForTests();
		expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({ temperature: true, structured: 'json' });
	});

	it('a malformed stored row falls back to the built-in rules', () => {
		const { db } = rig();
		const put = (key: string, value: string) =>
			db.insert(syncState).values({ key, value, updatedAt: NOW }).run();
		put('models:openrouter', '{nope');
		put('models:openai', JSON.stringify({ fetchedAt: NOW, models: 'x' }));
		expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({ temperature: false, structured: 'json' });
	});

	it('stored lists with non-object or id-less entries are skipped, not thrown on', () => {
		for (const models of [[null], [{}], [{ id: 1 }]]) {
			resetModelCacheForTests();
			const { db } = rig();
			db.insert(syncState)
				.values({
					key: 'models:openrouter',
					value: JSON.stringify({ fetchedAt: NOW, models }),
					updatedAt: NOW,
				})
				.run();
			expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({
				temperature: false,
				structured: 'json',
			});
		}
	});

	const store = (db: ReturnType<typeof rig>['db'], key: string, value: unknown) =>
		db
			.insert(syncState)
			.values({
				key,
				value: typeof value === 'string' ? value : JSON.stringify(value),
				updatedAt: NOW,
			})
			.run();
	/** z/b stored with temperature: the built-in rules would say no temperature. */
	const goodRouter = {
		fetchedAt: NOW,
		models: [{ id: 'z/b', supportedParameters: ['temperature'] }],
	};

	it("a bad OpenAI row is skipped without stopping OpenRouter's good one", () => {
		const { db } = rig();
		store(db, 'models:openai', { fetchedAt: NOW, models: 'x' });
		store(db, 'models:openrouter', goodRouter);
		expect(modelCaps(db, 'openai', 'gpt-5-mini')).toEqual({
			temperature: false,
			structured: 'native',
		});
		expect(modelCaps(db, 'openrouter', 'z/b').temperature).toBe(true);
	});

	it('a stored list with a non-numeric fetchedAt is skipped', () => {
		const { db } = rig();
		store(db, 'models:openrouter', { ...goodRouter, fetchedAt: 'yesterday' });
		expect(modelCaps(db, 'openrouter', 'z/b').temperature).toBe(false);
	});

	it('a stored maxOutputTokens is read back only when it is a positive whole number', () => {
		const { db } = rig();
		store(db, 'models:openrouter', {
			fetchedAt: NOW,
			models: [{ id: 'z/b', maxOutputTokens: 4096 }],
		});
		expect(modelCaps(db, 'openrouter', 'z/b').maxOutputTokens).toBe(4096);
		for (const maxOutputTokens of ['4096', 0, -1, 1.5]) {
			resetModelCacheForTests();
			const { db } = rig();
			store(db, 'models:openrouter', { fetchedAt: NOW, models: [{ id: 'z/b', maxOutputTokens }] });
			expect(modelCaps(db, 'openrouter', 'z/b').maxOutputTokens).toBeUndefined();
		}
	});

	it('a stored supportedParameters that is not a list of strings is skipped', () => {
		for (const supportedParameters of ['temperature', [1], { temperature: true }]) {
			resetModelCacheForTests();
			const { db } = rig();
			store(db, 'models:openrouter', {
				fetchedAt: NOW,
				models: [{ id: 'z/b', supportedParameters }],
			});
			expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({
				temperature: false,
				structured: 'json',
			});
		}
	});

	it('a failed read of the stored lists is retried on the next call', () => {
		const { db } = rig();
		store(db, 'models:openrouter', goodRouter);
		const select = vi.spyOn(db, 'select').mockImplementationOnce(() => {
			throw new Error('database is locked');
		});
		expect(modelCaps(db, 'openrouter', 'z/b').temperature).toBe(false);
		select.mockRestore();
		expect(modelCaps(db, 'openrouter', 'z/b').temperature).toBe(true);
	});

	it("clearing one provider leaves the other's stored list", async () => {
		const { db, secrets, deps } = rig();
		secrets.set('openrouter_api_key', 'k');
		secrets.set('anthropic_api_key', 'k');
		await listModels(deps, 'openrouter');
		await listModels(deps, 'anthropic');
		clearModelCache(db, 'anthropic');
		expect(
			db
				.select()
				.from(syncState)
				.all()
				.map((r) => r.key),
		).toEqual(['models:openrouter']);
		resetModelCacheForTests();
		expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({ temperature: true, structured: 'json' });
	});

	it('a failing save still returns the fetched list', async () => {
		const { db, secrets, deps } = rig();
		secrets.set('openrouter_api_key', 'k');
		const insert = vi.spyOn(db, 'insert').mockImplementation(() => {
			throw new Error('disk full');
		});
		const list = await listModels(deps, 'openrouter');
		insert.mockRestore();
		expect(list.error).toBeNull();
		expect(list.models.length).toBe(3);
	});

	it('clearModelCache removes the stored rows', async () => {
		const { db, secrets, deps } = rig();
		secrets.set('openrouter_api_key', 'k');
		await listModels(deps, 'openrouter');
		clearModelCache(db, 'openrouter');
		expect(db.select().from(syncState).all()).toEqual([]);
		resetModelCacheForTests();
		expect(modelCaps(db, 'openrouter', 'z/b')).toEqual({ temperature: false, structured: 'json' });
	});
});

async function appRig() {
	const r = rig();
	const app = createApp({
		db: r.db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: r.secrets,
		limiter: createLoginLimiter(),
		now: r.deps.now,
		providerFetch: r.deps.providerFetch,
	});
	await createUser(r.db, 'casey', 'correct-horse-battery');
	const res = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const headers = { 'content-type': 'application/json', origin: ORIGIN, cookie };
	return { ...r, app, headers };
}

describe('routes', () => {
	it('GET /api/ai/models returns a ModelList, 200 even when unavailable', async () => {
		const { app, headers, secrets } = await appRig();
		const none = await app.request('/api/ai/models?provider=openai', { headers });
		expect(none.status).toBe(200);
		expect(((await none.json()) as ModelList).error).toBe('ai_no_key');
		secrets.set('openai_api_key', 'k');
		const ok = (await (
			await app.request('/api/ai/models?provider=openai', { headers })
		).json()) as ModelList;
		expect(ok.models.length).toBe(3);
		expect((await app.request('/api/ai/models?provider=nope', { headers })).status).toBe(400);
		expect((await app.request('/api/ai/models', { headers })).status).toBe(400);
	});

	it('refresh=1 refetches', async () => {
		const { app, headers, secrets, calls } = await appRig();
		secrets.set('openai_api_key', 'k');
		await app.request('/api/ai/models?provider=openai', { headers });
		await app.request('/api/ai/models?provider=openai', { headers });
		expect(calls).toHaveLength(1);
		await app.request('/api/ai/models?provider=openai&refresh=1', { headers });
		expect(calls).toHaveLength(2);
	});

	it('setting or removing the key clears that provider cache only', async () => {
		const { app, headers, secrets, calls } = await appRig();
		secrets.set('openai_api_key', 'k');
		secrets.set('openrouter_api_key', 'k');
		await app.request('/api/ai/models?provider=openai', { headers });
		await app.request('/api/ai/models?provider=openrouter', { headers });
		expect(calls).toHaveLength(2);
		const put = await app.request('/api/settings/secrets/openai_api_key', {
			method: 'PUT',
			headers,
			body: JSON.stringify({ value: 'k2' }),
		});
		expect(put.status).toBe(204);
		await app.request('/api/ai/models?provider=openai', { headers });
		await app.request('/api/ai/models?provider=openrouter', { headers });
		expect(calls).toHaveLength(3);
		await app.request('/api/settings/secrets/openai_api_key', { method: 'DELETE', headers });
		const gone = (await (
			await app.request('/api/ai/models?provider=openai', { headers })
		).json()) as ModelList;
		expect(gone.error).toBe('ai_no_key');
	});

	it('usage groups this month by provider and model', async () => {
		const { app, headers, db } = await appRig();
		const row = (at: string, provider: string, model: string, i: number, o: number) => ({
			at: Date.parse(at),
			task: 'fit_score',
			provider,
			model,
			inputTokens: i,
			outputTokens: o,
			outcome: 'ok' as const,
		});
		db.insert(aiRun)
			.values([
				row('2027-03-02T12:00:00Z', 'anthropic', 'claude-sonnet-5-5', 100, 10),
				row('2027-03-03T12:00:00Z', 'anthropic', 'claude-sonnet-5-5', 200, 20),
				row('2027-03-04T12:00:00Z', 'openai', 'gpt-5-mini', 7, 1),
				row('2027-02-04T12:00:00Z', 'openai', 'gpt-5-mini', 999, 99),
			])
			.run();
		const usage = (await (await app.request('/api/ai/usage', { headers })).json()) as AiUsage;
		expect(usage.runs).toBe(3);
		expect(usage.byModel).toEqual([
			{
				provider: 'anthropic',
				model: 'claude-sonnet-5-5',
				runs: 2,
				inputTokens: 300,
				outputTokens: 30,
			},
			{ provider: 'openai', model: 'gpt-5-mini', runs: 1, inputTokens: 7, outputTokens: 1 },
		]);
	});
});
