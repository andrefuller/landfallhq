import type { AiProvider } from '../../shared/ai';
import { AI_PROVIDERS, PROVIDER_NAMES } from '../../shared/ai-values';
/**
 * The copy for a missing or rejected provider key, or null for any other error. Takes an
 * `ApiError`, or just the code of a background run's error.
 */
export function aiErrorMessage(err: {
	code: string;
	body?: { error?: string; provider?: AiProvider };
}): { text: string; settingsLink: boolean } | null {
	const p = err.body?.provider;
	const name = PROVIDER_NAMES[p && AI_PROVIDERS.includes(p) ? p : 'anthropic'];
	if (err.code === 'ai_no_key')
		return { text: `Add your ${name} key in Settings`, settingsLink: true };
	if (err.code === 'ai_bad_key')
		return { text: `Check your ${name} key in Settings`, settingsLink: true };
	return null;
}
