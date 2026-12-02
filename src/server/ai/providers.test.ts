import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { aiRun } from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { capsFor } from './capabilities.js';
import { buildCall, defaultGenerate, MAX_OUTPUT_TOKENS, parseLoose } from './providers.js';
import { type Generate, runAi } from './run.js';

const base = {
	apiKey: 'sk-test',
	temperature: 0.3,
	system: 's',
	prompt: 'p',
	schema: z.object({ a: z.number() }),
};
const args = (provider: Parameters<Generate>[0]['provider'], model: string, extra = {}) =>
	({ ...base, provider, model, ...extra }) as Parameters<Generate>[0];

describe('capsFor', () => {
	it('knows Claude 5.5 rejects temperature and supports native structured output', () => {
		expect(capsFor('anthropic', 'claude-sonnet-5-5')).toEqual({
			temperature: false,
			structured: 'native',
		});
		expect(capsFor('anthropic', 'claude-opus-5-5')).toEqual({
			temperature: false,
			structured: 'native',
		});
	});

	it('matches dated snapshot ids of known models', () => {
		expect(capsFor('anthropic', 'claude-sonnet-5-5-20260915')).toEqual({
			temperature: false,
			structured: 'native',
		});
		expect(capsFor('openai', 'gpt-5-mini-2025-08-07')).toEqual({
			temperature: false,
			structured: 'native',
		});
		expect(capsFor('openai', 'gpt-5-2025-08-07').structured).toBe('native');
		expect(capsFor('openai', 'gpt-5-mini-preview').structured).toBe('json');
	});

	it('uses OpenRouter supported parameters when listed', () => {
		// Tools alone don't mean a routed provider honours a json_schema response_format.
		expect(capsFor('openrouter', 'x/y', { supportedParameters: ['temperature', 'tools'] })).toEqual(
			{ temperature: true, structured: 'json' },
		);
		expect(capsFor('openrouter', 'x/y', { supportedParameters: ['structured_outputs'] })).toEqual({
			temperature: false,
			structured: 'tool',
		});
		expect(capsFor('openrouter', 'x/y', { supportedParameters: ['max_tokens'] })).toEqual({
			temperature: false,
			structured: 'json',
		});
	});

	it('treats unknown models safely', () => {
		expect(capsFor('openrouter', 'x/unknown')).toEqual({ temperature: false, structured: 'json' });
		expect(capsFor('openai', 'gpt-future')).toEqual({ temperature: false, structured: 'json' });
		expect(capsFor('anthropic', 'claude-new-9')).toEqual({
			temperature: false,
			structured: 'json',
		});
	});
});

describe('buildCall', () => {
	it('anthropic + Sonnet 5.5: no temperature, native output_format mode', () => {
		const a = args('anthropic', 'claude-sonnet-5-5');
		const call = buildCall(a, capsFor('anthropic', 'claude-sonnet-5-5'));
		expect(call.options.temperature).toBeUndefined();
		expect(call.options.providerOptions).toEqual({
			anthropic: { structuredOutputMode: 'outputFormat' },
		});
		expect(call.output).toBe('object');
		expect(call.model).toMatchObject({
			provider: 'anthropic.messages',
			modelId: 'claude-sonnet-5-5',
		});
	});

	it('openai + gpt-5-mini: no temperature, native (non-strict) json schema', () => {
		const caps = capsFor('openai', 'gpt-5-mini');
		expect(caps).toEqual({ temperature: false, structured: 'native' });
		const call = buildCall(args('openai', 'gpt-5-mini'), caps);
		expect(call.options.temperature).toBeUndefined();
		expect(call.options.providerOptions).toEqual({ openai: { strictJsonSchema: false } });
		expect(call.output).toBe('object');
		expect(call.model).toMatchObject({ modelId: 'gpt-5-mini' });
		expect(call.model.provider).toMatch(/^openai\./);
	});

	it('openrouter + a model listing temperature and structured_outputs: temperature is sent', () => {
		const caps = capsFor('openrouter', 'meta/llama', {
			supportedParameters: ['temperature', 'structured_outputs'],
		});
		const call = buildCall(args('openrouter', 'meta/llama'), caps);
		expect(call.options.temperature).toBe(0.3);
		expect(call.output).toBe('object');
		// Our zod schemas use optional fields, which strict JSON schema rejects.
		expect(call.model).toMatchObject({
			provider: 'openrouter',
			modelId: 'meta/llama',
			settings: { structuredOutputs: { strict: false } },
		});
	});

	it('openrouter + a model listing only tools: JSON mode with the schema in the prompt', () => {
		const caps = capsFor('openrouter', 'meta/llama', {
			supportedParameters: ['temperature', 'tools'],
		});
		expect(buildCall(args('openrouter', 'meta/llama'), caps).output).toBe('json');
	});

	it('openrouter + an unlisted model: no temperature, JSON mode', () => {
		const call = buildCall(args('openrouter', 'x/unknown'), capsFor('openrouter', 'x/unknown'));
		expect(call.options.temperature).toBeUndefined();
		expect(call.output).toBe('json');
	});

	it('openai + an unknown model: JSON mode, no temperature, no provider options', () => {
		const call = buildCall(args('openai', 'gpt-future'), capsFor('openai', 'gpt-future'));
		expect(call.output).toBe('json');
		expect(call.options.temperature).toBeUndefined();
		expect(call.options.providerOptions).toBeUndefined();
	});

	it('ollama: strips a trailing /api from the base URL and sends temperature', () => {
		const call = buildCall(
			args('ollama', 'qwen2.5:7b-instruct', {
				apiKey: undefined,
				baseUrl: 'http://host.docker.internal:11434/api',
			}),
			capsFor('ollama', 'qwen2.5:7b-instruct'),
		);
		expect(call.options.temperature).toBe(0.3);
		expect(call.output).toBe('object');
		expect(call.model).toMatchObject({
			modelId: 'qwen2.5:7b-instruct',
			config: { client: { config: { host: 'http://host.docker.internal:11434' } } },
		});
	});
});

describe('defaultGenerate in JSON mode', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('appends the schema to the system prompt and asks for json_object', async () => {
		let body: {
			messages: { role: string; content: string | { text: string }[] }[];
			response_format?: { type: string };
		} = { messages: [] };
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: unknown, init?: RequestInit) => {
				body = JSON.parse(String(init?.body));
				return new Response(
					JSON.stringify({
						id: 'x',
						object: 'chat.completion',
						created: 1,
						model: 'x/unknown',
						choices: [
							{
								index: 0,
								finish_reason: 'stop',
								message: { role: 'assistant', content: '{"a":1}' },
							},
						],
						usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
					}),
					{ headers: { 'content-type': 'application/json' } },
				);
			}),
		);
		const res = await defaultGenerate({
			...args('openrouter', 'x/unknown'),
			caps: capsFor('openrouter', 'x/unknown'),
		});
		expect(res).toEqual({ output: { a: 1 }, inputTokens: 11, outputTokens: 4 });
		const content = body.messages.find((m) => m.role === 'system')?.content ?? '';
		const system = typeof content === 'string' ? content : content.map((p) => p.text).join('');
		expect(system.startsWith('s\n\nReply with only a JSON object')).toBe(true);
		expect(system).toContain('"a"');
		expect(body.response_format?.type).toBe('json_object');
	});
});

const chatCompletion = (content: string) =>
	new Response(
		JSON.stringify({
			id: 'x',
			object: 'chat.completion',
			created: 1,
			model: 'x/unknown',
			choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
			usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
		}),
		{ headers: { 'content-type': 'application/json' } },
	);
const anthropicMessage = (text: string) =>
	new Response(
		JSON.stringify({
			id: 'msg_1',
			type: 'message',
			role: 'assistant',
			model: 'claude-sonnet-5-5',
			content: [{ type: 'text', text }],
			stop_reason: 'end_turn',
			stop_sequence: null,
			usage: { input_tokens: 11, output_tokens: 4 },
		}),
		{ headers: { 'content-type': 'application/json' } },
	);

describe('defaultGenerate with unparsable or wrong-shape replies', () => {
	afterEach(() => vi.unstubAllGlobals());
	const fenced = '```json\n{"a":1}\n```';

	it('JSON mode: a code-fenced reply is parsed', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => chatCompletion(fenced)),
		);
		const res = await defaultGenerate({
			...args('openrouter', 'x/unknown'),
			caps: capsFor('openrouter', 'x/unknown'),
		});
		expect(res).toEqual({ output: { a: 1 }, inputTokens: 11, outputTokens: 4 });
	});

	it('object mode: a code-fenced reply is parsed', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => anthropicMessage(fenced)),
		);
		const res = await defaultGenerate({
			...args('anthropic', 'claude-sonnet-5-5'),
			caps: capsFor('anthropic', 'claude-sonnet-5-5'),
		});
		expect(res).toEqual({ output: { a: 1 }, inputTokens: 11, outputTokens: 4 });
	});

	it('object mode: a wrong-shape reply is returned for zod to judge', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => anthropicMessage('{"b":1}')),
		);
		const res = await defaultGenerate({
			...args('anthropic', 'claude-sonnet-5-5'),
			caps: capsFor('anthropic', 'claude-sonnet-5-5'),
		});
		expect(res).toEqual({ output: { b: 1 }, inputTokens: 11, outputTokens: 4 });
	});

	it('non-JSON text gives undefined output', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => anthropicMessage('sorry, no')),
		);
		const res = await defaultGenerate({
			...args('anthropic', 'claude-sonnet-5-5'),
			caps: capsFor('anthropic', 'claude-sonnet-5-5'),
		});
		expect(res).toEqual({ output: undefined, inputTokens: 11, outputTokens: 4 });
	});

	it('runAi through the real defaultGenerate: wrong shape retries once, then ai_invalid_output', async () => {
		const fetchFn = vi.fn(async () => anthropicMessage('{"b":1}'));
		vi.stubGlobal('fetch', fetchFn);
		const db = tempDb();
		const secrets = createSecretStore(db, keyA);
		secrets.set('anthropic_api_key', 'sk-test');
		const res = await runAi({ db, secrets }, 'fit_score', {
			system: 's',
			prompt: 'p',
			schema: z.object({ a: z.number() }),
		});
		expect(res).toEqual({ ok: false, error: 'ai_invalid_output', provider: 'anthropic' });
		expect(fetchFn).toHaveBeenCalledTimes(2);
		const rows = db.select().from(aiRun).all();
		expect(rows.map((r) => r.outcome)).toEqual(['invalid_output', 'invalid_output']);
		expect(rows[0]).toMatchObject({ inputTokens: 11, outputTokens: 4 });
	});

	it('runAi through the real defaultGenerate: a fenced valid reply succeeds', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => anthropicMessage(fenced)),
		);
		const db = tempDb();
		const secrets = createSecretStore(db, keyA);
		secrets.set('anthropic_api_key', 'sk-test');
		const res = await runAi({ db, secrets }, 'fit_score', {
			system: 's',
			prompt: 'p',
			schema: z.object({ a: z.number() }),
		});
		expect(res).toEqual({ ok: true, data: { a: 1 } });
	});
});

describe('parseLoose', () => {
	it('strips a fence and parses; non-JSON is undefined', () => {
		expect(parseLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
		expect(parseLoose('```\n{"a":1}```')).toEqual({ a: 1 });
		expect(parseLoose('  {"a":1}  ')).toEqual({ a: 1 });
		expect(parseLoose('sorry, no')).toBeUndefined();
		expect(parseLoose(undefined)).toBeUndefined();
	});

	it('is linear on hostile unclosed fences', () => {
		const f = '```';
		for (const text of [
			`${f}\n${'\n'.repeat(50_000)}`,
			`${f}${' '.repeat(50_000)}`,
			`${f}json\n${'\n'.repeat(50_000)}{`,
			`${f}${'\n'.repeat(50_000)}x${f}`,
		]) {
			const t0 = performance.now();
			expect(parseLoose(text)).toBeUndefined();
			expect(performance.now() - t0).toBeLessThan(200);
		}
	});

	it('reads a reply fenced on a single line', () => {
		expect(parseLoose('```json {"a":1}```')).toEqual({ a: 1 });
		expect(parseLoose('```json{"a":1}```')).toEqual({ a: 1 });
		expect(parseLoose('```{"a":1}```')).toEqual({ a: 1 });
		expect(parseLoose('``` [1,2] ```')).toEqual([1, 2]);
		expect(parseLoose('```json```')).toBeUndefined();
		expect(parseLoose('```json sorry```')).toBeUndefined();
	});

	it('is linear on long single-line fences', () => {
		const f = '```';
		for (const text of [
			`${f}${'a'.repeat(500_000)}${f}`,
			`${f}json${' '.repeat(500_000)}${f}`,
			`${f}${'j'.repeat(250_000)} ${'{'.repeat(250_000)}${f}`,
		]) {
			const t0 = performance.now();
			expect(parseLoose(text)).toBeUndefined();
			expect(performance.now() - t0).toBeLessThan(200);
		}
	});

	it('refuses replies over 1,000,000 characters without parsing', () => {
		const huge = `{"a":1,"pad":"${'x'.repeat(1_000_000)}"}`;
		expect(parseLoose(huge)).toBeUndefined();
	});
});

describe('buildCall output cap', () => {
	it('sends maxOutputTokens 16000 for every provider', () => {
		expect(MAX_OUTPUT_TOKENS).toBe(16_000);
		for (const [p, m] of [
			['anthropic', 'claude-sonnet-5-5'],
			['openai', 'gpt-5-mini'],
			['openrouter', 'x/unknown'],
			['ollama', 'qwen2.5:7b-instruct'],
		] as const)
			expect(buildCall(args(p, m), capsFor(p, m)).options.maxOutputTokens).toBe(16_000);
	});

	it("caps it at the model's own limit when its model list gives a lower one", () => {
		const listed = (maxOutputTokens: number) =>
			capsFor('openrouter', 'old/model', { supportedParameters: ['tools'], maxOutputTokens });
		const cap = (n: number) =>
			buildCall(args('openrouter', 'old/model'), listed(n)).options.maxOutputTokens;
		expect(cap(4_096)).toBe(4_096);
		expect(cap(128_000)).toBe(16_000);
		expect(
			buildCall(
				args('anthropic', 'claude-old'),
				capsFor('anthropic', 'claude-old', { maxOutputTokens: 8_192 }),
			).options.maxOutputTokens,
		).toBe(8_192);
	});
});
