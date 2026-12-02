import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Lookup } from '../ask/lookups.js';
import { aiRun } from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { capsFor } from './capabilities.js';
import { type Converse, defaultConverse, runChat } from './converse.js';

// defaultConverse builds its model through buildCall; here that model is the SDK's mock.
const mock = vi.hoisted(() => ({ model: undefined as unknown }));
vi.mock('./providers.js', async (importOriginal) => {
	const real = await importOriginal<typeof import('./providers.js')>();
	return {
		...real,
		buildCall: (...a: Parameters<typeof real.buildCall>) => ({
			...real.buildCall(...a),
			model: mock.model,
		}),
	};
});

const schema = z.object({ text: z.string(), sources: z.array(z.unknown()) });
const ok = { output: { text: 'ok', sources: [] }, inputTokens: 10, outputTokens: 5 };
const lookups: Record<string, Lookup> = {
	list_jobs: { description: 'List jobs', input: z.object({}), run: () => [] },
};
const req = {
	system: 's',
	messages: [{ role: 'user' as const, text: 'SECRET-QUESTION' }],
	lookups,
	schema,
};

function rig(converse: Converse, withKey = true) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	if (withKey) secrets.set('anthropic_api_key', 'sk-test');
	return { db, deps: { db, secrets, now: () => 1_800_000_000_000, converse } };
}
const outcomes = (db: ReturnType<typeof tempDb>) =>
	db
		.select()
		.from(aiRun)
		.all()
		.map((r) => r.outcome);

describe('runChat', () => {
	it('returns ai_no_key without a call', async () => {
		let calls = 0;
		const { db, deps } = rig(async () => {
			calls++;
			return ok;
		}, false);
		expect(await runChat(deps, req)).toEqual({
			ok: false,
			error: 'ai_no_key',
			provider: 'anthropic',
		});
		expect(calls).toBe(0);
		expect(outcomes(db)).toEqual(['no_key']);
	});

	it('returns data, passes the ask task and lookups, and logs the task', async () => {
		let seen: Parameters<Converse>[0] | undefined;
		const { db, deps } = rig(async (a) => {
			seen = a;
			return ok;
		});
		expect(await runChat(deps, req)).toEqual({ ok: true, data: { text: 'ok', sources: [] } });
		expect(seen).toMatchObject({
			provider: 'anthropic',
			model: 'claude-sonnet-5-5',
			apiKey: 'sk-test',
			messages: req.messages,
			maxSteps: 8,
		});
		expect(Object.keys(seen?.lookups ?? {})).toEqual(['list_jobs']);
		const rows = db.select().from(aiRun).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ task: 'ask', outcome: 'ok', inputTokens: 10 });
		expect(JSON.stringify(rows)).not.toContain('SECRET-QUESTION');
	});

	it('fails the check twice → ai_invalid_output with two rows', async () => {
		let calls = 0;
		const { db, deps } = rig(async () => {
			calls++;
			return { output: { text: 1 }, inputTokens: 1, outputTokens: 1 };
		});
		expect(await runChat(deps, req)).toEqual({
			ok: false,
			error: 'ai_invalid_output',
			provider: 'anthropic',
		});
		expect(calls).toBe(2);
		expect(outcomes(db)).toEqual(['invalid_output', 'invalid_output']);
	});

	it('maps a model without tools to ai_no_tools', async () => {
		const { db, deps } = rig(async () => {
			throw { message: 'model does not support tools' };
		});
		expect(await runChat(deps, req)).toEqual({
			ok: false,
			error: 'ai_no_tools',
			provider: 'anthropic',
		});
		expect(outcomes(db)).toEqual(['provider_error']);
	});

	it('maps a 401 to ai_bad_key', async () => {
		const { db, deps } = rig(async () => {
			throw Object.assign(new Error('unauthorized'), { statusCode: 401 });
		});
		expect(await runChat(deps, req)).toMatchObject({ ok: false, error: 'ai_bad_key' });
		expect(outcomes(db)).toEqual(['bad_key']);
	});

	it('maps other errors to ai_unavailable', async () => {
		const { deps } = rig(async () => {
			throw new Error('boom');
		});
		expect(await runChat(deps, req)).toMatchObject({ ok: false, error: 'ai_unavailable' });
	});
});

describe('defaultConverse', () => {
	it('runs a lookup the model calls, then returns the structured answer', async () => {
		const usage = {
			inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
			outputTokens: { total: 2, text: 2, reasoning: undefined },
		};
		const model = new MockLanguageModelV4({
			doGenerate: [
				{
					content: [
						{
							type: 'tool-call',
							toolCallId: 'c1',
							toolName: 'list_jobs',
							input: JSON.stringify({ stage: 'applied' }),
						},
					],
					finishReason: { unified: 'tool-calls', raw: undefined },
					usage,
					warnings: [],
				},
				{
					content: [{ type: 'text', text: JSON.stringify({ text: 'ok', sources: [] }) }],
					finishReason: { unified: 'stop', raw: undefined },
					usage,
					warnings: [],
				},
			],
		});
		mock.model = model;
		const ran: unknown[] = [];
		const listJobs: Lookup = {
			description: 'List jobs',
			input: z.object({ stage: z.string() }),
			run: (input) => {
				ran.push(input);
				return [{ id: 1 }];
			},
		};
		const res = await defaultConverse({
			provider: 'anthropic',
			model: 'claude-sonnet-5-5',
			caps: capsFor('anthropic', 'claude-sonnet-5-5'),
			apiKey: 'sk-test',
			temperature: 0,
			system: 's',
			messages: [{ role: 'user', text: 'What did I apply to?' }],
			lookups: { list_jobs: listJobs },
			maxSteps: 8,
			schema,
		});
		expect(ran).toEqual([{ stage: 'applied' }]);
		expect(res).toEqual({ output: { text: 'ok', sources: [] }, inputTokens: 6, outputTokens: 4 });
		expect(model.doGenerateCalls).toHaveLength(2);
		expect(model.doGenerateCalls[0]?.tools?.map((t) => t.name)).toEqual(['list_jobs']);
	});

	it('answers on the last step with what it found, instead of running out of steps mid-lookup', async () => {
		const usage = {
			inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
			outputTokens: { total: 2, text: 2, reasoning: undefined },
		};
		// A model that looks something else up whenever it may, like a broad "what's the status?".
		const model = new MockLanguageModelV4({
			doGenerate: async (options) => {
				const mayLookUp = (options.tools?.length ?? 0) > 0 && options.toolChoice?.type !== 'none';
				return mayLookUp
					? {
							content: [
								{
									type: 'tool-call' as const,
									toolCallId: `c${Math.random()}`,
									toolName: 'list_jobs',
									input: '{}',
								},
							],
							finishReason: { unified: 'tool-calls' as const, raw: undefined },
							usage,
							warnings: [],
						}
					: {
							content: [
								{ type: 'text' as const, text: JSON.stringify({ text: 'ok', sources: [] }) },
							],
							finishReason: { unified: 'stop' as const, raw: undefined },
							usage,
							warnings: [],
						};
			},
		});
		mock.model = model;
		const res = await defaultConverse({
			provider: 'anthropic',
			model: 'claude-sonnet-5-5',
			caps: capsFor('anthropic', 'claude-sonnet-5-5'),
			apiKey: 'sk-test',
			temperature: 0,
			system: 's',
			messages: [{ role: 'user', text: "What's the status with Larkspur?" }],
			lookups,
			maxSteps: 3,
			schema,
		});
		expect(res.output).toEqual({ text: 'ok', sources: [] });
		// Two lookups, then the last step answers.
		expect(model.doGenerateCalls).toHaveLength(3);
	});
});
