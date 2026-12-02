import type { AiProvider } from './ai.js';

/**
 * What a model accepts. `structured` picks the structured-output mode:
 * 'native' is the provider's own schema mode, 'tool' a forced tool or schema
 * mode the model advertises, 'json' plain JSON mode with the schema in the prompt.
 */
export type ModelCaps = {
	temperature: boolean;
	structured: 'tool' | 'native' | 'json';
	/** The model's own output limit, from its model list; absent when the list doesn't say. */
	maxOutputTokens?: number;
};

const KNOWN: { provider: AiProvider; model: RegExp; caps: ModelCaps }[] = [
	{
		provider: 'anthropic',
		model: /^claude-.+-5-5(-\d{8})?$/,
		caps: { temperature: false, structured: 'native' },
	},
	{
		provider: 'openai',
		model: /^gpt-5(-mini|-nano)?(-\d{4}-\d{2}-\d{2})?$/,
		caps: { temperature: false, structured: 'native' },
	},
	// Ollama takes temperature and a JSON schema `format` for every model.
	{ provider: 'ollama', model: /^/, caps: { temperature: true, structured: 'native' } },
];

/** Unknown models get no temperature: a rejected parameter fails the call, a missing one doesn't. */
const UNKNOWN: ModelCaps = { temperature: false, structured: 'json' };

export function capsFor(
	provider: AiProvider,
	model: string,
	listed?: { supportedParameters?: string[]; maxOutputTokens?: number },
): ModelCaps {
	const max = listed?.maxOutputTokens;
	return { ...baseCaps(provider, model, listed), ...(max && { maxOutputTokens: max }) };
}

function baseCaps(
	provider: AiProvider,
	model: string,
	listed?: { supportedParameters?: string[] },
): ModelCaps {
	const params = listed?.supportedParameters;
	if (provider === 'openrouter' && params) {
		return {
			temperature: params.includes('temperature'),
			// Only `structured_outputs` means the routed provider honours a json_schema response
			// format; many tools-only providers ignore it, so those get the schema in the prompt.
			structured: params.includes('structured_outputs') ? 'tool' : 'json',
		};
	}
	const hit = KNOWN.find((k) => k.provider === provider && k.model.test(model));
	return hit ? { ...hit.caps } : { ...UNKNOWN };
}
