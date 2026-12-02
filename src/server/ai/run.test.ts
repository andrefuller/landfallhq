import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AI_DEFAULTS, aiSettings, DEFAULT_OLLAMA_URL } from '../../shared/ai.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { aiRun, setting } from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { aiErrorBody, aiErrorStatus, type Generate, runAi } from './run.js';

const ORIGIN = 'http://localhost:8090';
const schema = z.object({ a: z.number() });
const ok = { output: { a: 1 }, inputTokens: 10, outputTokens: 5 };

function rig(generate: Generate, withKey = true) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	if (withKey) secrets.set('anthropic_api_key', 'sk-test');
	return { db, secrets, deps: { db, secrets, now: () => 1_800_000_000_000, generate } };
}
const req = { system: 's', prompt: 'SECRET-PROMPT-TEXT', schema };

describe('runAi', () => {
	it('returns ai_no_key and logs no_key when anthropic has no key', async () => {
		let calls = 0;
		const { db, deps } = rig(async () => {
			calls++;
			return ok;
		}, false);
		expect(await runAi(deps, 'fit_score', req)).toEqual({
			ok: false,
			error: 'ai_no_key',
			provider: 'anthropic',
		});
		expect(calls).toBe(0);
		expect(
			db
				.select()
				.from(aiRun)
				.all()
				.map((r) => r.outcome),
		).toEqual(['no_key']);
	});

	it('returns data and logs tokens', async () => {
		const { db, deps } = rig(async () => ok);
		expect(await runAi(deps, 'fit_score', req)).toEqual({ ok: true, data: { a: 1 } });
		const rows = db.select().from(aiRun).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ inputTokens: 10, outputTokens: 5, outcome: 'ok' });
	});

	it('retries once on invalid output then fails', async () => {
		let calls = 0;
		const { db, deps } = rig(async () => {
			calls++;
			return { output: { a: 'x' }, inputTokens: 1, outputTokens: 1 };
		});
		expect(await runAi(deps, 'fit_score', req)).toEqual({
			ok: false,
			error: 'ai_invalid_output',
			provider: 'anthropic',
		});
		expect(calls).toBe(2);
		expect(
			db
				.select()
				.from(aiRun)
				.all()
				.map((r) => r.outcome),
		).toEqual(['invalid_output', 'invalid_output']);
	});

	it('retries once then succeeds', async () => {
		let calls = 0;
		const { deps } = rig(async () =>
			++calls === 1 ? { output: undefined, inputTokens: 1, outputTokens: 1 } : ok,
		);
		expect(await runAi(deps, 'fit_score', req)).toEqual({ ok: true, data: { a: 1 } });
		expect(calls).toBe(2);
	});

	it('maps a thrown provider error to ai_unavailable', async () => {
		const { db, deps } = rig(async () => {
			throw new Error('boom');
		});
		expect(await runAi(deps, 'fit_score', req)).toEqual({
			ok: false,
			error: 'ai_unavailable',
			provider: 'anthropic',
		});
		expect(db.select().from(aiRun).all()[0]?.outcome).toBe('provider_error');
	});

	it("passes the task's model and temperature from settings", async () => {
		let seen: Parameters<Generate>[0] | undefined;
		const { db, deps } = rig(async (a) => {
			seen = a;
			return ok;
		}, false);
		const value = JSON.stringify({
			tasks: { fit_score: { provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0.2 } },
		});
		db.insert(setting).values({ key: 'ai', value, updatedAt: 1 }).run();
		await runAi(deps, 'fit_score', req);
		expect(seen).toMatchObject({
			provider: 'ollama',
			model: 'qwen2.5:7b-instruct',
			temperature: 0.2,
			apiKey: undefined,
			baseUrl: DEFAULT_OLLAMA_URL,
		});
		expect(AI_DEFAULTS.job_extract.model).toBe('claude-sonnet-5-5');
	});

	const onProvider = (db: ReturnType<typeof tempDb>, provider: string, model: string) =>
		db
			.insert(setting)
			.values({
				key: 'ai',
				value: JSON.stringify({ tasks: { fit_score: { provider, model, temperature: 0 } } }),
				updatedAt: 1,
			})
			.run();

	it('openai with no openai_api_key → ai_no_key naming openai, even with an anthropic key', async () => {
		let calls = 0;
		const { db, deps } = rig(async () => {
			calls++;
			return ok;
		});
		onProvider(db, 'openai', 'gpt-5-mini');
		expect(await runAi(deps, 'fit_score', req)).toEqual({
			ok: false,
			error: 'ai_no_key',
			provider: 'openai',
		});
		expect(calls).toBe(0);
	});

	it("passes only the task provider's key", async () => {
		let seen: Parameters<Generate>[0] | undefined;
		const { db, secrets, deps } = rig(async (a) => {
			seen = a;
			return ok;
		});
		secrets.set('openai_api_key', 'sk-openai');
		secrets.set('openrouter_api_key', 'sk-or');
		onProvider(db, 'openai', 'gpt-5-mini');
		expect(await runAi(deps, 'fit_score', req)).toEqual({ ok: true, data: { a: 1 } });
		expect(seen).toMatchObject({ provider: 'openai', model: 'gpt-5-mini', apiKey: 'sk-openai' });
		expect(JSON.stringify(seen)).not.toContain('sk-test');
		expect(JSON.stringify(seen)).not.toContain('sk-or');
		expect(seen?.caps).toEqual({ temperature: false, structured: 'native' });
	});

	it.each([401, 403])('maps HTTP %i to ai_bad_key and logs bad_key', async (statusCode) => {
		const { db, deps } = rig(async () => {
			throw Object.assign(new Error('unauthorized'), { statusCode });
		});
		expect(await runAi(deps, 'fit_score', req)).toEqual({
			ok: false,
			error: 'ai_bad_key',
			provider: 'anthropic',
		});
		expect(db.select().from(aiRun).all()[0]?.outcome).toBe('bad_key');
	});

	it('maps other HTTP errors to ai_unavailable', async () => {
		const { db, deps } = rig(async () => {
			throw Object.assign(new Error('overloaded'), { statusCode: 529 });
		});
		expect(await runAi(deps, 'fit_score', req)).toMatchObject({ error: 'ai_unavailable' });
		expect(db.select().from(aiRun).all()[0]?.outcome).toBe('provider_error');
	});

	it('error body and status', () => {
		expect(aiErrorBody({ error: 'ai_bad_key', provider: 'openrouter' })).toEqual({
			error: 'ai_bad_key',
			provider: 'openrouter',
		});
		expect(aiErrorStatus('ai_bad_key')).toBe(409);
		expect(aiErrorStatus('ai_no_key')).toBe(409);
		expect(aiErrorStatus('ai_unavailable')).toBe(502);
	});

	it('ai_run never stores prompt text', async () => {
		const { db, deps } = rig(async () => ok);
		await runAi(deps, 'fit_score', req);
		const rows = db.select().from(aiRun).all();
		expect(JSON.stringify(rows)).not.toContain('SECRET-PROMPT-TEXT');
		expect(Object.keys(rows[0] ?? {})).not.toContain('prompt');
	});
});

describe('provider settings', () => {
	it('stored M2a settings still parse', () => {
		const m2a = {
			tasks: { fit_score: { provider: 'ollama', model: 'llama3', temperature: 0.5 } },
			ollamaBaseUrl: 'http://localhost:11434/api',
		};
		const parsed = aiSettings.parse(m2a);
		expect(parsed.tasks.fit_score.provider).toBe('ollama');
		expect(parsed.tasks.job_extract).toEqual(AI_DEFAULTS.job_extract);
	});

	it('PUT /api/settings with a task on openrouter round-trips', async () => {
		const db = tempDb();
		const app = createApp({
			db,
			config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
			secrets: createSecretStore(db, keyA),
			limiter: createLoginLimiter(),
		});
		await createUser(db, 'casey', 'correct-horse-battery');
		const login = await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const headers = { 'content-type': 'application/json', origin: ORIGIN, cookie };
		const get = async () => (await (await app.request('/api/settings', { headers })).json()).ai;
		const full = await get();
		const ai = {
			...full,
			tasks: {
				...full.tasks,
				job_extract: { provider: 'openrouter', model: 'meta/llama-4', temperature: 0.1 },
				fit_score: { provider: 'openai', model: 'gpt-5-mini', temperature: 0 },
			},
		};
		const put = await app.request('/api/settings', {
			method: 'PUT',
			headers,
			body: JSON.stringify({ ai }),
		});
		expect(put.status).toBe(200);
		expect(await get()).toEqual(ai);
	});
});

describe('GET /api/ai/usage', () => {
	it("sums this month's tokens in dol.timeZone", async () => {
		const db = tempDb();
		const now = Date.parse('2027-03-15T12:00:00Z');
		const app = createApp({
			db,
			config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
			secrets: createSecretStore(db, keyA),
			limiter: createLoginLimiter(),
			now: () => now,
		});
		await createUser(db, 'casey', 'correct-horse-battery');
		const login = await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const row = (at: string, i: number, o: number) => ({
			at: Date.parse(at),
			task: 'fit_score',
			provider: 'anthropic',
			model: 'm',
			inputTokens: i,
			outputTokens: o,
			outcome: 'ok' as const,
		});
		db.insert(aiRun)
			.values([
				row('2027-03-02T12:00:00Z', 100, 10),
				row('2027-03-10T12:00:00Z', 200, 20),
				row('2027-02-20T12:00:00Z', 999, 99),
				// 01:00 UTC on Mar 1 is still Feb 28 in New York.
				row('2027-03-01T01:00:00Z', 5000, 500),
			])
			.run();
		const res = await app.request('/api/ai/usage', { headers: { cookie, origin: ORIGIN } });
		expect(await res.json()).toEqual({
			month: '2027-03',
			runs: 2,
			inputTokens: 300,
			outputTokens: 30,
			byModel: [{ provider: 'anthropic', model: 'm', runs: 2, inputTokens: 300, outputTokens: 30 }],
		});
	});
});
