import { z } from 'zod';
import { AI_PROVIDERS, AI_TASKS } from './ai-values.js';

export {
	AI_PROVIDERS,
	AI_TASK_LABELS,
	AI_TASKS,
	KEY_SECRET,
	PROVIDER_LABELS,
	PROVIDER_NAMES,
} from './ai-values.js';

export type AiTask = (typeof AI_TASKS)[number];

export type AiProvider = (typeof AI_PROVIDERS)[number];

/** Why an AI call failed (the server's runAi). */
export type AiError = 'ai_no_key' | 'ai_bad_key' | 'ai_invalid_output' | 'ai_unavailable';
/** A background draft's last failure: an AI error, or `run_failed` when anything else threw. */
export type RunError = AiError | 'run_failed';

export const aiTaskSetting = z.object({
	provider: z.enum(AI_PROVIDERS),
	model: z.string().min(1).max(100),
	temperature: z.number().min(0).max(1),
});
export type AiTaskSetting = z.infer<typeof aiTaskSetting>;

const sonnet = { provider: 'anthropic', model: 'claude-sonnet-5-5', temperature: 0 } as const;
export const AI_DEFAULTS: Record<AiTask, AiTaskSetting> = {
	job_extract: sonnet,
	company_details: sonnet,
	fit_score: sonnet,
	profile_import: sonnet,
	thread_paste: sonnet,
	prep_brief: { provider: 'anthropic', model: 'claude-opus-5-5', temperature: 0.3 },
	tailor_resume: sonnet,
	cover_letter: { provider: 'anthropic', model: 'claude-sonnet-5-5', temperature: 0.3 },
	screening_answers: { provider: 'anthropic', model: 'claude-sonnet-5-5', temperature: 0.3 },
	alert_extract: { provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0 },
	mail_triage: sonnet,
	audit_scan: { provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0 },
	follow_up: { provider: 'anthropic', model: 'claude-sonnet-5-5', temperature: 0.3 },
	offer_weigh: { provider: 'anthropic', model: 'claude-sonnet-5-5', temperature: 0.3 },
	analytics_summary: { provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0.2 },
	ask: sonnet,
};

export const DEFAULT_OLLAMA_URL = 'http://host.docker.internal:11434/api';

export const aiSettings = z.object({
	tasks: z
		.partialRecord(z.enum(AI_TASKS), aiTaskSetting)
		.default({})
		.transform((t): Record<AiTask, AiTaskSetting> => ({ ...AI_DEFAULTS, ...t })),
	ollamaBaseUrl: z.url().default(DEFAULT_OLLAMA_URL),
});

export type ModelInfo = {
	id: string;
	name?: string;
	inputPerMTok?: number;
	outputPerMTok?: number;
	supportedParameters?: string[];
	/** The most output tokens the model allows, when its provider's list says. */
	maxOutputTokens?: number;
};
export type ModelList = {
	provider: AiProvider;
	models: ModelInfo[];
	fetchedAt: number | null;
	error: 'ai_no_key' | 'ai_bad_key' | 'unavailable' | null;
};

export type AiUsage = {
	month: string;
	runs: number;
	inputTokens: number;
	outputTokens: number;
	byModel: {
		provider: AiProvider;
		model: string;
		runs: number;
		inputTokens: number;
		outputTokens: number;
	}[];
};
