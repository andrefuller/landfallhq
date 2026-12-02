import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

afterEach(() => vi.restoreAllMocks());

const ok = () =>
	new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });

describe('api', () => {
	it('a read gives up after a while; a write (AI, import, sync) is left to finish', async () => {
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok());
		await api.get('/api/today');
		await api.send('POST', '/api/paste/job', {});
		expect(spy.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
		expect(spy.mock.calls[1]?.[1]?.signal).toBeUndefined();
	});

	it('a read that times out says so in plain words', async () => {
		vi.spyOn(globalThis, 'fetch').mockRejectedValue(
			new DOMException('signal timed out', 'TimeoutError'),
		);
		await expect(api.get('/api/today')).rejects.toThrow('The server took too long to answer.');
	});
});
