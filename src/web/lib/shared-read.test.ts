import { describe, expect, it } from 'vitest';
import { json, mockRoutes } from '../test-api';
import { api } from './api';
import { getContacts, getGoogleStatus } from './shared-read';

/** Counts the reads of each path. */
function serve() {
	const reads: Record<string, number> = {};
	const count = (path: string, body: unknown) => () => {
		reads[path] = (reads[path] ?? 0) + 1;
		return body;
	};
	mockRoutes({
		'GET /api/contacts': count('contacts', { contacts: [{ id: 1, name: 'Ada' }] }),
		'GET /api/google/status': count('status', { connected: true }),
		'POST /api/contacts': () => ({ id: 2 }),
	});
	return reads;
}

describe('shared reads', () => {
	it('every caller at once shares one request per path', async () => {
		const reads = serve();
		const [a, b] = await Promise.all([getContacts(), getContacts(), getGoogleStatus()]);
		expect(a).toEqual([{ id: 1, name: 'Ada' }]);
		expect(b).toBe(a);
		await getGoogleStatus();
		expect(reads).toEqual({ contacts: 1, status: 1 });
	});

	it('a write makes each path ask again', async () => {
		const reads = serve();
		await Promise.all([getContacts(), getGoogleStatus()]);
		await api.send('POST', '/api/contacts', { name: 'Grace' });
		await Promise.all([getContacts(), getGoogleStatus()]);
		expect(reads).toEqual({ contacts: 2, status: 2 });
	});

	it("a failed read isn't kept", async () => {
		let n = 0;
		mockRoutes({
			'GET /api/contacts': () => (n++ === 0 ? json(500, {}) : { contacts: [] }),
		});
		await expect(getContacts()).rejects.toThrow();
		await expect(getContacts()).resolves.toEqual([]);
		expect(n).toBe(2);
	});
});
