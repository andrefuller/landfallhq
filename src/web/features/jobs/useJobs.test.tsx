import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JobListItem } from '../../../shared/api';
import { json } from '../../test-api';
import { useJobs } from './useJobs';

const job = (id: number) => ({ id, title: `Job ${id}` }) as JobListItem;

describe('useJobs', () => {
	it('an older /api/jobs answer arriving late does not replace a newer one', async () => {
		const answers: ((r: Response) => void)[] = [];
		const answer = (i: number, body: unknown) => act(async () => answers[i]?.(json(200, body)));
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			if (String(input) === '/api/jobs')
				return new Promise<Response>((r) => {
					answers.push(r);
				});
			if (String(input) === '/api/statuses') return json(200, { statuses: [] });
			return json(200, { dol: { timeZone: 'America/New_York' } });
		});
		const { result } = renderHook(() => useJobs());
		await waitFor(() => expect(answers).toHaveLength(1));
		await answer(0, { jobs: [job(1)] });
		await waitFor(() => expect(result.current.loaded).toBe(true));
		// Two refreshes: the newer answers first, then the older.
		act(() => {
			void result.current.refresh();
			void result.current.refresh();
		});
		await waitFor(() => expect(answers).toHaveLength(3));
		await answer(2, { jobs: [job(1), job(2)] });
		await waitFor(() => expect(result.current.jobs).toHaveLength(2));
		await answer(1, { jobs: [job(1)] });
		await act(async () => {});
		expect(result.current.jobs).toHaveLength(2);
	});

	it('retry fetches the statuses again after they failed', async () => {
		let fail = true;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = String(input);
			if (url === '/api/jobs') return json(200, { jobs: [] });
			if (url === '/api/statuses')
				return fail ? json(500, {}) : json(200, { statuses: [{ id: 1 }] });
			return json(200, { dol: { timeZone: 'America/New_York' } });
		});
		const { result } = renderHook(() => useJobs());
		await waitFor(() => expect(result.current.error).toBe(true));
		fail = false;
		await act(async () => result.current.retry());
		await waitFor(() => expect(result.current.statuses).toHaveLength(1));
		expect(result.current.error).toBe(false);
	});
});
