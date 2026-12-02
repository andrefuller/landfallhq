import { describe, expect, it } from 'vitest';
import { aiSettings } from './ai';

describe('mail_triage default', () => {
	it('mail_triage defaults to Claude Sonnet, and a saved Ollama choice is kept', () => {
		expect(aiSettings.parse({}).tasks.mail_triage).toEqual({
			provider: 'anthropic',
			model: 'claude-sonnet-5-5',
			temperature: 0,
		});
		const saved = { provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0 };
		expect(aiSettings.parse({ tasks: { mail_triage: saved } }).tasks.mail_triage).toEqual(saved);
	});
});
