import { screen } from '@testing-library/react';
import { vi } from 'vitest';
import {
	AI_DEFAULTS,
	type AiProvider,
	DEFAULT_OLLAMA_URL,
	type ModelList,
} from '../../../../shared/ai';
import { AI_PROVIDERS } from '../../../../shared/ai-values';
import { json, mockRoutes } from '../../../test-api';

/** Shared fixtures for the Settings → AI tests. */
export const settings = { ai: { tasks: AI_DEFAULTS, ollamaBaseUrl: DEFAULT_OLLAMA_URL } };
export const usage = {
	month: '2026-11',
	runs: 8,
	inputTokens: 1234,
	outputTokens: 567,
	byModel: [
		{
			provider: 'anthropic',
			model: 'claude-sonnet-5-5',
			runs: 5,
			inputTokens: 1000,
			outputTokens: 400,
		},
		{ provider: 'openai', model: 'gpt-5-mini', runs: 3, inputTokens: 234, outputTokens: 167 },
	],
};
export const list = (provider: AiProvider, over: Partial<ModelList> = {}): ModelList => ({
	provider,
	models: [],
	fetchedAt: 1,
	error: null,
	...over,
});

type Setup = {
	keys?: Partial<Record<AiProvider, boolean>>;
	ai?: typeof settings.ai;
	models?: Partial<Record<AiProvider, ModelList>>;
	putFails?: boolean;
};

export function routes({ keys = {}, ai = settings.ai, models = {}, putFails = false }: Setup = {}) {
	const gets: string[] = [];
	const spy = (url: string, fn: () => unknown) => () => {
		gets.push(url);
		return fn();
	};
	const modelRoutes = Object.fromEntries(
		AI_PROVIDERS.flatMap((p) =>
			['', '&refresh=1'].map((q) => {
				const url = `/api/ai/models?provider=${p}${q}`;
				return [`GET ${url}`, spy(url, () => models[p] ?? list(p))];
			}),
		),
	);
	const calls = mockRoutes({
		'GET /api/settings': () => ({ ...settings, ai }),
		'GET /api/settings/secrets': () => ({
			secrets: [
				{ name: 'anthropic_api_key', set: !!keys.anthropic, readable: true },
				{ name: 'openai_api_key', set: !!keys.openai, readable: true },
				{ name: 'openrouter_api_key', set: !!keys.openrouter, readable: true },
			],
		}),
		'GET /api/ai/usage': () => usage,
		'PUT /api/settings': () => (putFails ? json(500, { error: 'boom' }) : json(200, settings)),
		'PUT /api/settings/secrets/anthropic_api_key': () => json(204, null),
		'PUT /api/settings/secrets/openai_api_key': () => json(204, null),
		'PUT /api/settings/secrets/openrouter_api_key': () => json(204, null),
		'DELETE /api/settings/secrets/openrouter_api_key': () => json(204, null),
		...modelRoutes,
	});
	return { calls, gets };
}

export const withTask = (task: keyof typeof AI_DEFAULTS, patch: object) => ({
	...settings.ai,
	tasks: { ...AI_DEFAULTS, [task]: { ...AI_DEFAULTS[task], ...patch } },
});

export const rowOf = (label: string) =>
	screen.getByRole('button', { name: label }).closest('[data-task-row]') as HTMLElement;

/** Holds every PUT /api/settings until `release()`. */
export function holdSettingsPut() {
	const fetchMock = vi.mocked(globalThis.fetch);
	const impl = fetchMock.getMockImplementation();
	let release = () => {};
	fetchMock.mockImplementation(async (input, init) => {
		if (init?.method === 'PUT' && String(input) === '/api/settings')
			await new Promise<void>((r) => {
				release = r;
			});
		return (impl as typeof fetch)(input, init);
	});
	return () => release();
}
