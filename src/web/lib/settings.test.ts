import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, mockRoutes } from '../test-api';
import { api } from './api';
import { getSettings, knownTimeZone, lastSettings } from './settings';

const settings = (timeZone: string) => ({ dol: { timeZone, enabled: true } });

/** Counts the `/api/settings` reads, answering each with the next zone. */
function serve(...zones: string[]) {
	let n = 0;
	mockRoutes({
		'GET /api/settings': () => settings(zones[Math.min(n++, zones.length - 1)] as string),
		'PUT /api/settings': () => ({}),
		'POST /api/jobs': () => ({}),
	});
	return () => n;
}

describe('getSettings', () => {
	afterEach(() => vi.useRealTimers());

	it('callers at the same time share one request, and later ones reuse it', async () => {
		const reads = serve('America/New_York');
		const [a, b] = await Promise.all([getSettings(), getSettings()]);
		expect(a).toBe(b);
		await getSettings();
		expect(reads()).toBe(1);
	});

	it('any write, settings or not, makes the next read ask again', async () => {
		const reads = serve('America/New_York', 'Europe/Paris');
		await getSettings();
		await api.send('POST', '/api/jobs', {});
		expect((await getSettings()).dol.timeZone).toBe('Europe/Paris');
		expect(reads()).toBe(2);
	});

	it('a read that starts while a write is in flight is not reused', async () => {
		const reads = serve('America/New_York');
		const write = api.send('PUT', '/api/settings', {});
		await getSettings();
		await write;
		await getSettings();
		expect(reads()).toBe(2);
	});

	it('asks again after a minute, for changes made elsewhere', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const reads = serve('America/New_York', 'Europe/Paris');
		await getSettings();
		vi.advanceTimersByTime(59_000);
		await getSettings();
		expect(reads()).toBe(1);
		vi.advanceTimersByTime(2_000);
		expect((await getSettings()).dol.timeZone).toBe('Europe/Paris');
	});

	it('a failed read is not kept', async () => {
		let n = 0;
		mockRoutes({
			'GET /api/settings': () => (n++ === 0 ? json(500, { error: 'boom' }) : settings('UTC')),
		});
		await expect(getSettings()).rejects.toThrow();
		expect((await getSettings()).dol.timeZone).toBe('UTC');
	});

	it('knownTimeZone is the browser zone until a read, then the DOL zone', async () => {
		serve('Pacific/Auckland');
		expect(lastSettings()).toBeNull();
		expect(knownTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
		await getSettings();
		expect(knownTimeZone()).toBe('Pacific/Auckland');
	});
});
