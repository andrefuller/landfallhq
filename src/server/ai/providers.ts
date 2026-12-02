import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import {
	generateText,
	type LanguageModel,
	NoObjectGeneratedError,
	NoOutputGeneratedError,
	Output,
} from 'ai';
import { createOllama } from 'ai-sdk-ollama';
import { z } from 'zod';
import type { ModelCaps } from './capabilities.js';
import type { Generate } from './run.js';

export const TIMEOUT_MS = 90_000;
/** Caps every reply (lower when the model's own limit is); our largest output, a prep brief, is far below it. */
export const MAX_OUTPUT_TOKENS = 16_000;

export type Call = {
	model: LanguageModel;
	/** 'object' sends the schema to the provider; 'json' asks for JSON with the schema in the prompt. */
	output: 'object' | 'json';
	options: {
		temperature?: number;
		maxOutputTokens: number;
		providerOptions?: Record<string, Record<string, string | boolean>>;
	};
};

/**
 * The only place that knows per-provider quirks. Option names are the installed SDKs':
 * - @ai-sdk/anthropic `structuredOutputMode`: 'outputFormat' (native) | 'jsonTool' | 'auto'
 * - @ai-sdk/openai `strictJsonSchema` (strict mode rejects our optional fields)
 * - @openrouter/ai-sdk-provider model setting `structuredOutputs.strict`, same reason
 * JSON mode is the AI SDK's `Output.json()`, which these providers send as `json_object`.
 */
export function buildCall(
	a: Pick<Parameters<Generate>[0], 'provider' | 'model' | 'apiKey' | 'baseUrl' | 'temperature'>,
	caps: ModelCaps,
): Call {
	const base = {
		maxOutputTokens: Math.min(MAX_OUTPUT_TOKENS, caps.maxOutputTokens ?? MAX_OUTPUT_TOKENS),
		...(caps.temperature && { temperature: a.temperature }),
	};
	const json = caps.structured === 'json';
	switch (a.provider) {
		case 'anthropic': {
			// Anthropic has no JSON mode; for unknown models the SDK's 'auto' picks.
			const mode = { native: 'outputFormat', tool: 'jsonTool', json: undefined }[caps.structured];
			return {
				model: createAnthropic({ apiKey: a.apiKey })(a.model),
				output: 'object',
				options: {
					...base,
					...(mode && { providerOptions: { anthropic: { structuredOutputMode: mode } } }),
				},
			};
		}
		case 'openai':
			return {
				model: createOpenAI({ apiKey: a.apiKey })(a.model),
				output: json ? 'json' : 'object',
				options: {
					...base,
					...(!json && { providerOptions: { openai: { strictJsonSchema: false } } }),
				},
			};
		case 'openrouter':
			return {
				model: createOpenRouter({ apiKey: a.apiKey })(a.model, {
					structuredOutputs: { strict: false },
				}),
				output: json ? 'json' : 'object',
				options: base,
			};
		case 'ollama':
			return {
				// The Ollama client appends /api itself; our default setting already includes it.
				model: createOllama({ baseURL: a.baseUrl?.replace(/\/api\/?$/, '') })(a.model),
				// Ollama's `format` takes a JSON schema for any model.
				output: 'object',
				options: base,
			};
	}
}

export const jsonInstructions = (schema: z.ZodType) =>
	`\n\nReply with only a JSON object that matches this JSON schema:\n${JSON.stringify(
		z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }),
	)}`;

const MAX_REPLY_CHARS = 1_000_000;

const isTagChar = (c: string) => /^[\w.+-]$/.test(c);

/**
 * Best-effort JSON from a reply the SDK couldn't use: strips one surrounding code fence, with
 * its language tag on its own line or on the same line (```json {...}```); undefined if not JSON
 * or oversized. Linear: the text is untrusted, so no backtracking regex.
 */
export function parseLoose(text: string | undefined): unknown {
	if (!text || text.length > MAX_REPLY_CHARS) return undefined;
	let body = text.trim();
	if (body.length > 6 && body.startsWith('```') && body.endsWith('```')) {
		const nl = body.indexOf('\n');
		if (nl !== -1) body = body.slice(nl + 1, -3);
		else {
			// One line: skip a language tag (a run of word characters) right after the fence.
			let i = 3;
			while (i < body.length - 3 && isTagChar(body[i] as string)) i++;
			body = body.slice(i, -3);
		}
	}
	try {
		return JSON.parse(body);
	} catch {
		return undefined;
	}
}

export const defaultGenerate: Generate = async (a) => {
	const call = buildCall(a, a.caps);
	let result: Awaited<ReturnType<typeof generateText>>;
	try {
		result = await generateText({
			model: call.model,
			system: call.output === 'json' ? a.system + jsonInstructions(a.schema) : a.system,
			prompt: a.prompt,
			...call.options,
			// One timeout and no SDK retries: runAi's single retry is the only retry.
			abortSignal: AbortSignal.timeout(TIMEOUT_MS),
			maxRetries: 0,
			output: call.output === 'json' ? Output.json() : Output.object({ schema: a.schema }),
		});
	} catch (e) {
		// The SDK parses and validates inside generateText. Unparsable or wrong-shape output is
		// not a provider failure: hand back what we can and let runAi's zod check (and retry) decide.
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
		if (!NoOutputGeneratedError.isInstance(e)) throw e;
	}
	return {
		output,
		inputTokens: result.usage.inputTokens ?? 0,
		outputTokens: result.usage.outputTokens ?? 0,
	};
};
