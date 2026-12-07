import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { json, mockRoutes } from '../../test-api';
import {
	PREFETCH_FRESH_MS,
	prefetchJob,
	takePrefetchedCompany,
	takePrefetchedJob,
} from './prefetch';

const detail = { id: 1, title: 'Staff Engineer' };

afterEach(() => {
	vi.useRealTimers();
	// Leave nothing behind for the next test.
	takePrefetchedJob(1);
	takePrefetchedCompany(1);
});

describe('prefetchJob', () => {
	it('reads the job once, and the page takes that read', async () => {
		mockRoutes({ 'GET /api/jobs/1': () => detail });
		prefetchJob(1);
		prefetchJob(1);
		const read = takePrefetchedJob(1);
		expect(await read).toEqual(detail);
		expect(
			vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === '/api/jobs/1'),
		).toHaveLength(1);
	});

	it('is taken once: a reload reads the job anew', () => {
		mockRoutes({ 'GET /api/jobs/1': () => detail });
		prefetchJob(1);
		expect(takePrefetchedJob(1)).not.toBeNull();
		expect(takePrefetchedJob(1)).toBeNull();
	});

	it(`is stale after ${PREFETCH_FRESH_MS / 1000} s`, () => {
		vi.useFakeTimers();
		mockRoutes({ 'GET /api/jobs/1': () => detail });
		prefetchJob(1);
		vi.advanceTimersByTime(PREFETCH_FRESH_MS + 1);
		expect(takePrefetchedJob(1)).toBeNull();
	});

	it('is stale once anything has been saved since', async () => {
		mockRoutes({ 'GET /api/jobs/1': () => detail, 'PATCH /api/jobs/1': () => json(200, {}) });
		prefetchJob(1);
		await api.send('PATCH', '/api/jobs/1', { title: 'Principal Engineer' });
		expect(takePrefetchedJob(1)).toBeNull();
	});

	it("a failed early read is the page's to report, not an unhandled rejection", async () => {
		mockRoutes({ 'GET /api/jobs/1': () => new Response(null, { status: 500 }) });
		prefetchJob(1);
		await expect(takePrefetchedJob(1)).rejects.toBeTruthy();
	});

	it("reads the job's company too, which the page claims by the job's id, once", async () => {
		const company = { id: 9, name: 'Acme' };
		mockRoutes({ 'GET /api/jobs/1': () => detail, 'GET /api/companies/9': () => company });
		prefetchJob(1, 9);
		const read = takePrefetchedCompany(1);
		expect(await read).toEqual(company);
		expect(takePrefetchedCompany(1)).toBeNull();
	});

	it('claimed before a save, the company read stays good for the page', async () => {
		mockRoutes({
			'GET /api/jobs/1': () => detail,
			'GET /api/companies/9': () => ({ id: 9 }),
			'POST /api/mail/sync-sent': () => ({}),
		});
		prefetchJob(1, 9);
		const claimed = takePrefetchedCompany(1);
		await api.send('POST', '/api/mail/sync-sent');
		expect(await claimed).toEqual({ id: 9 });
	});
});
