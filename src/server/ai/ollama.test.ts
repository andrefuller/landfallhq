import { describe, expect, it } from 'vitest';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { keyA, mailOnOllama, tempDb } from '../test/helpers.js';
import { ollamaReady } from './ollama.js';

function setup(reply: () => Promise<Response>) {
	const db = tempDb();
	mailOnOllama(db);
	let t = 1_000_000;
	const urls: string[] = [];
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => t,
		providerFetch: (async (url: string | URL | Request, init?: RequestInit) => {
			urls.push(String(url));
			expect(init?.signal).toBeInstanceOf(AbortSignal);
			return reply();
		}) as typeof fetch,
	};
	return { deps, urls, advance: (ms: number) => (t += ms) };
}

const tags = (...names: string[]) =>
	new Response(JSON.stringify({ models: names.map((name) => ({ name, model: name })) }));

describe('ollamaReady', () => {
	it('is false when fetch rejects', async () => {
		const { deps } = setup(() => Promise.reject(new Error('ECONNREFUSED')));
		expect(await ollamaReady(deps)).toBe(false);
	});

	it('is false when the model is not listed, or on a non-2xx', async () => {
		expect(await ollamaReady(setup(async () => tags('llama3:8b')).deps)).toBe(false);
		expect(await ollamaReady(setup(async () => new Response('', { status: 500 })).deps)).toBe(
			false,
		);
	});

	it('is true when the configured model is listed, asking {ollamaBaseUrl}/tags', async () => {
		const { deps, urls } = setup(async () => tags('llama3:8b', 'qwen2.5:7b-instruct'));
		expect(await ollamaReady(deps)).toBe(true);
		expect(urls).toEqual(['http://host.docker.internal:11434/api/tags']);
	});

	it('takes a model, matching an implicit :latest tag', async () => {
		const { deps } = setup(async () => tags('mistral:latest'));
		expect(await ollamaReady(deps, 'mistral')).toBe(true);
		expect(await ollamaReady(deps, 'qwen2.5:7b-instruct')).toBe(false);
	});

	it('caches the answer for 60 s', async () => {
		let up = false;
		const { deps, urls, advance } = setup(async () => (up ? tags('qwen2.5:7b-instruct') : tags()));
		expect(await ollamaReady(deps)).toBe(false);
		up = true;
		advance(59_000);
		expect(await ollamaReady(deps)).toBe(false);
		expect(urls).toHaveLength(1);
		advance(1_000);
		expect(await ollamaReady(deps)).toBe(true);
		expect(urls).toHaveLength(2);
	});
});
