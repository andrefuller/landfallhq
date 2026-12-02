import { describe, expect, it } from 'vitest';
import { list, settings } from './ai-settings-fixtures';
import { dirtyTasks } from './TaskModels';
import { chipFor } from './TaskRow';

describe('dirtyTasks', () => {
	const ai = settings.ai;
	it('lists tasks whose provider, model or temperature changed, in task order', () => {
		expect(dirtyTasks(ai, ai)).toEqual([]);
		const edited = {
			...ai,
			ollamaBaseUrl: 'http://elsewhere/api',
			tasks: {
				...ai.tasks,
				prep_brief: { ...ai.tasks.prep_brief, temperature: 0.9 },
				job_extract: { ...ai.tasks.job_extract, model: 'other' },
				fit_score: { ...ai.tasks.fit_score, provider: 'openai' as const },
			},
		};
		expect(dirtyTasks(ai, edited)).toEqual(['job_extract', 'fit_score', 'prep_brief']);
	});
});

describe('chipFor', () => {
	const t = { provider: 'openai' as const, model: 'gpt-x', temperature: 0 };
	it('is null with no list, an unavailable list, an empty one or a listed model', () => {
		expect(chipFor(t, undefined)).toBeNull();
		expect(chipFor(t, list('openai', { error: 'unavailable' }))).toBeNull();
		expect(chipFor(t, list('openai'))).toBeNull();
		expect(chipFor(t, list('openai', { models: [{ id: 'gpt-x' }] }))).toBeNull();
	});
	it('names the key problem or the missing model', () => {
		expect(chipFor(t, list('openai', { error: 'ai_no_key' }))).toEqual({
			short: 'No key',
			full: 'Add your OpenAI key in Provider keys above.',
		});
		expect(chipFor(t, list('openai', { error: 'ai_bad_key' }))).toEqual({
			short: 'Check key',
			full: 'Check your OpenAI key in Settings',
		});
		expect(chipFor(t, list('openai', { models: [{ id: 'gpt-y' }] }))).toEqual({
			short: "Not in OpenAI's list",
			full: "gpt-x isn't in OpenAI's model list. It will still be sent as typed.",
		});
		expect(
			chipFor({ ...t, provider: 'ollama' }, list('ollama', { models: [{ id: 'llama3' }] })),
		).toEqual({
			short: 'Not installed',
			full: "gpt-x isn't in Ollama's model list. It will still be sent as typed.",
		});
	});
});
