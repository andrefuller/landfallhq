// The chat's AI call: a tool loop over read-only lookups, ending in a structured answer.
// The one-shot path (Generate, runAi) is separate and unchanged.
import {
	generateText,
	NoObjectGeneratedError,
	NoOutputGeneratedError,
	Output,
	stepCountIs,
	type ToolSet,
	tool,
} from 'ai';
import type { z } from 'zod';
import type { AiError, AiProvider } from '../../shared/ai.js';
import type { Lookup } from '../ask/lookups.js';
import type { Deps } from '../http/context.js';
import { buildCall, jsonInstructions, parseLoose, TIMEOUT_MS } from './providers.js';
import { failureOf, type Generate, resolveTask, taskLogger } from './run.js';

export type ChatTurn = { role: 'user' | 'assistant'; text: string };

export type Converse = (
	a: Omit<Parameters<Generate>[0], 'prompt'> & {
		messages: ChatTurn[];
		lookups: Record<string, Lookup>;
		maxSteps: number;
	},
) => Promise<{ output: unknown; inputTokens: number; outputTokens: number }>;

export type ChatResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: AiError | 'ai_no_tools'; provider: AiProvider };

/** Lookup steps per answer (spec limits); a retry gets its own. */
const MAX_STEPS = 8;

export const defaultConverse: Converse = async (a) => {
	const call = buildCall(a, a.caps);
	const tools: ToolSet = Object.fromEntries(
		Object.entries(a.lookups).map(([name, l]) => [
			name,
			tool({ description: l.description, inputSchema: l.input, execute: l.run }),
		]),
	);
	let result: Awaited<ReturnType<typeof generateText>>;
	try {
		result = await generateText({
			model: call.model,
			system: call.output === 'json' ? a.system + jsonInstructions(a.schema) : a.system,
			messages: a.messages.map((m) => ({ role: m.role, content: m.text })),
			tools,
			stopWhen: stepCountIs(a.maxSteps),
			// The last step answers with what the lookups found: a broad question ("what's the
			// status?") could otherwise spend every step on lookups and end with no answer at all.
			prepareStep: ({ stepNumber }) =>
				stepNumber === a.maxSteps - 1 ? { toolChoice: 'none' as const } : undefined,
			...call.options,
			// One timeout and no SDK retries: runChat's single retry is the only retry.
			abortSignal: AbortSignal.timeout(TIMEOUT_MS),
			maxRetries: 0,
			output: call.output === 'json' ? Output.json() : Output.object({ schema: a.schema }),
		});
	} catch (e) {
		// As in defaultGenerate: unusable output is not a provider failure; runChat's check decides.
		if (!NoObjectGeneratedError.isInstance(e)) throw e;
		return {
			output: parseLoose(e.text),
			inputTokens: e.usage?.inputTokens ?? 0,
			outputTokens: e.usage?.outputTokens ?? 0,
		};
	}
	let output: unknown;
	try {
		output = result.output;
	} catch (e) {
		// No final answer, e.g. the step limit ran out mid-lookup.
		if (!NoOutputGeneratedError.isInstance(e)) throw e;
	}
	return {
		output,
		inputTokens: result.totalUsage.inputTokens ?? 0,
		outputTokens: result.totalUsage.outputTokens ?? 0,
	};
};

export const converseOf = (deps: Pick<Deps, 'converse'>): Converse =>
	deps.converse ?? defaultConverse;

const messageOf = (e: unknown): string => {
	const err = e as { message?: unknown; lastError?: { message?: unknown } } | null;
	return [err?.message, err?.lastError?.message].filter((m) => typeof m === 'string').join(' ');
};

/** Provider wording for a model that can't call tools (Ollama, OpenRouter, OpenAI-compatible). */
const NO_TOOLS = /(?:not|n't) support tools|support tool use|tools? (?:is|are) not supported/i;

/** Answers a chat with the `ask` task, retrying once if the answer fails its schema. */
export async function runChat<T>(
	deps: Pick<Deps, 'db' | 'secrets' | 'now' | 'converse'>,
	req: {
		system: string;
		messages: ChatTurn[];
		lookups: Record<string, Lookup>;
		schema: z.ZodType<T>;
	},
): Promise<ChatResult<T>> {
	const t = resolveTask(deps, 'ask');
	const fail = (error: AiError | 'ai_no_tools'): ChatResult<T> => ({
		ok: false,
		error,
		provider: t.provider,
	});
	if ('error' in t) return fail(t.error);
	const log = taskLogger(deps, 'ask', t.provider, t.model);
	const converse = converseOf(deps);
	for (let attempt = 0; attempt < 2; attempt++) {
		const started = Date.now();
		let res: Awaited<ReturnType<Converse>>;
		try {
			res = await converse({ ...t, ...req, maxSteps: MAX_STEPS });
		} catch (e) {
			const failure = failureOf(e);
			log(failure, started);
			if (failure === 'bad_key') return fail('ai_bad_key');
			return fail(NO_TOOLS.test(messageOf(e)) ? 'ai_no_tools' : 'ai_unavailable');
		}
		const parsed = req.schema.safeParse(res.output);
		if (parsed.success) {
			log('ok', started, res.inputTokens, res.outputTokens);
			return { ok: true, data: parsed.data };
		}
		log('invalid_output', started, res.inputTokens, res.outputTokens);
	}
	return fail('ai_invalid_output');
}
