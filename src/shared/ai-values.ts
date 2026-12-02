// Zod-free: the browser imports these from here, not ./ai.js, so zod stays out of its bundle.

import type { AiProvider, AiTask } from './ai.js';
import type { SecretName } from './secrets.js';

export const AI_TASKS = [
	'job_extract',
	'company_details',
	'fit_score',
	'profile_import',
	'thread_paste',
	'prep_brief',
	'tailor_resume',
	'cover_letter',
	'screening_answers',
	'alert_extract',
	'mail_triage',
	'audit_scan',
	'follow_up',
	'offer_weigh',
	'analytics_summary',
	'ask',
] as const;

export const AI_PROVIDERS = ['anthropic', 'openai', 'openrouter', 'ollama'] as const;

export const PROVIDER_NAMES: Record<AiProvider, string> = {
	anthropic: 'Claude',
	openai: 'OpenAI',
	openrouter: 'OpenRouter',
	ollama: 'Ollama',
};

/** Where a task's data goes: shown beside every task. */
export const PROVIDER_LABELS: Record<AiProvider, string> = {
	anthropic: 'Sends data to Anthropic',
	openai: 'Sends data to OpenAI',
	openrouter: "Sends data via OpenRouter to the model's provider",
	ollama: 'Stays on this machine',
};

/** The secret holding each provider's API key. Ollama needs none. */
export const KEY_SECRET: Partial<Record<AiProvider, SecretName>> = {
	anthropic: 'anthropic_api_key',
	openai: 'openai_api_key',
	openrouter: 'openrouter_api_key',
};

export const AI_TASK_LABELS: Record<AiTask, string> = {
	job_extract: 'Extract a pasted job',
	company_details: 'Company details',
	fit_score: 'Fit score',
	profile_import: 'Resume import',
	thread_paste: 'Thread paste',
	prep_brief: 'Interview prep brief',
	tailor_resume: 'Tailor resume',
	cover_letter: 'Cover letter',
	screening_answers: 'Screening answers',
	alert_extract: 'Read alert emails',
	mail_triage: 'Read company replies',
	audit_scan: 'Scan old mail for the DOL audit',
	follow_up: 'Follow-ups and thank-yous',
	offer_weigh: 'Things to weigh on offers',
	analytics_summary: 'This week in words',
	ask: 'Ask anything (chat)',
};

/**
 * The first field of a task setting the server's `aiTaskSetting` would refuse, in its order
 * (provider, model, temperature), or null when it would take it. Plain code, so Settings can check
 * before saving without loading zod; ai-values.test.ts holds the two to the same answers.
 */
export function badTaskField(s: unknown): 'setting' | 'provider' | 'model' | 'temperature' | null {
	if (typeof s !== 'object' || s === null || Array.isArray(s)) return 'setting';
	const { provider, model, temperature } = s as Record<string, unknown>;
	if (!(AI_PROVIDERS as readonly unknown[]).includes(provider)) return 'provider';
	if (typeof model !== 'string' || model.length < 1 || model.length > 100) return 'model';
	if (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 1))
		return 'temperature';
	return null;
}
