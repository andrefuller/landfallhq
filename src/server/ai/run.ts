import type { z } from 'zod';
import { type AiError, type AiProvider, type AiTask, KEY_SECRET } from '../../shared/ai.js';
import type { Db } from '../db/client.js';
import { aiRun } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import type { ModelCaps } from './capabilities.js';
import { modelCaps } from './models.js';
import { defaultGenerate } from './providers.js';

export type Generate = (a: {
	provider: AiProvider;
	model: string;
	caps: ModelCaps;
	apiKey?: string;
	baseUrl?: string;
	temperature: number;
	system: string;
	prompt: string;
	schema: z.ZodType;
}) => Promise<{ output: unknown; inputTokens: number; outputTokens: number }>;

export type { AiError };
export type AiResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: AiError; provider: AiProvider };

export const aiErrorStatus = (e: AiError): 409 | 502 =>
	e === 'ai_no_key' || e === 'ai_bad_key' ? 409 : 502;

/** The JSON body of a failed AI call: the web names the provider in its hint. */
export const aiErrorBody = (r: { error: AiError; provider: AiProvider }) => ({
	error: r.error,
	provider: r.provider,
});

/** HTTP status of a provider error (the SDK's APICallError.statusCode), if any. */
const statusOf = (e: unknown): unknown =>
	(e as { statusCode?: unknown } | null)?.statusCode ??
	(e as { lastError?: { statusCode?: unknown } } | null)?.lastError?.statusCode;

export const generateOf = (deps: Pick<Deps, 'generate'>): Generate =>
	deps.generate ?? defaultGenerate;

/** The effective background runner: detached, errors logged without contents. */
export const runInBackground =
	(deps: Pick<Deps, 'background'>) =>
	(job: () => Promise<void>): void => {
		if (deps.background) {
			deps.background(job);
			return;
		}
		job().catch(() => console.error('background job failed'));
	};

type AiRunRow = typeof aiRun.$inferInsert;

/** One `ai_run` row: tokens and timing only, never prompt or reply text. */
export function logAiRun(db: Db, entry: AiRunRow): void {
	db.insert(aiRun).values(entry).run();
}

/** A task's provider, model and key from settings. With no key it logs `no_key` and says so. */
export function resolveTask(
	deps: Pick<Deps, 'db' | 'secrets' | 'now'>,
	task: AiTask,
):
	| {
			provider: AiProvider;
			model: string;
			temperature: number;
			caps: ModelCaps;
			apiKey?: string;
			baseUrl?: string;
	  }
	| { error: AiError; provider: AiProvider } {
	const { db } = deps;
	const ai = readSettings(db).ai;
	const { provider, model, temperature } = ai.tasks[task];
	const secret = KEY_SECRET[provider];
	const apiKey = secret ? (deps.secrets.get(secret) ?? undefined) : undefined;
	if (secret && !apiKey) {
		logAiRun(db, { at: (deps.now ?? Date.now)(), task, provider, model, outcome: 'no_key' });
		return { error: 'ai_no_key', provider };
	}
	return {
		provider,
		model,
		temperature,
		caps: modelCaps(db, provider, model),
		apiKey,
		baseUrl: provider === 'ollama' ? ai.ollamaBaseUrl : undefined,
	};
}

/** A logger for one task's calls: the row's time, task, provider and model are filled in. */
export const taskLogger =
	(deps: Pick<Deps, 'db' | 'now'>, task: AiTask, provider: AiProvider, model: string) =>
	(outcome: AiRunRow['outcome'], started: number, inputTokens = 0, outputTokens = 0) =>
		logAiRun(deps.db, {
			at: (deps.now ?? Date.now)(),
			task,
			provider,
			model,
			inputTokens,
			outputTokens,
			durationMs: Date.now() - started,
			outcome,
		});

/** 'bad_key' for an HTTP 401 or 403 from the provider, else 'provider_error'. */
export const failureOf = (e: unknown): 'bad_key' | 'provider_error' => {
	const status = statusOf(e);
	return status === 401 || status === 403 ? 'bad_key' : 'provider_error';
};

export async function runAi<T>(
	deps: Pick<Deps, 'db' | 'secrets' | 'now' | 'generate'>,
	task: AiTask,
	req: { system: string; prompt: string; schema: z.ZodType<T> },
): Promise<AiResult<T>> {
	const t = resolveTask(deps, task);
	const fail = (error: AiError): AiResult<T> => ({ ok: false, error, provider: t.provider });
	if ('error' in t) return fail(t.error);
	const log = taskLogger(deps, task, t.provider, t.model);
	const generate = generateOf(deps);
	for (let attempt = 0; attempt < 2; attempt++) {
		const started = Date.now();
		let res: Awaited<ReturnType<Generate>>;
		try {
			res = await generate({
				...t,
				system: req.system,
				prompt: req.prompt,
				schema: req.schema,
			});
		} catch (e) {
			const failure = failureOf(e);
			log(failure, started);
			return fail(failure === 'bad_key' ? 'ai_bad_key' : 'ai_unavailable');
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
