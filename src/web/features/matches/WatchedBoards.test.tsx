import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WatchedBoardItem } from '../../../shared/matches';
import { json, mockRoutes } from '../../test-api';
import { WatchedBoards } from './WatchedBoards';

afterEach(() => vi.restoreAllMocks());

const board = (over: Partial<WatchedBoardItem> = {}): WatchedBoardItem => ({
	id: 1,
	kind: 'greenhouse',
	slug: 'acme',
	company: 'Acme',
	url: 'https://boards.greenhouse.io/acme',
	addedAt: 1,
	lastCheckedAt: Date.UTC(2026, 10, 10, 15, 30),
	lastError: null,
	lastFailedAt: null,
	openRoles: 12,
	matching: 3,
	...over,
});

describe('WatchedBoards', () => {
	it('shows the API message when the link is not a board', async () => {
		mockRoutes({
			'GET /api/boards': () => ({ boards: [] }),
			'POST /api/boards': () =>
				json(400, {
					error: 'not_a_board',
					message: 'Paste the Greenhouse, Lever or Ashby link instead',
				}),
		});
		render(<WatchedBoards timeZone="America/New_York" />);
		await userEvent.type(await screen.findByLabelText('Board link'), 'vercel.com/careers');
		await userEvent.click(screen.getByRole('button', { name: 'Add' }));
		expect(
			await screen.findByText('Paste the Greenhouse, Lever or Ashby link instead'),
		).toBeInTheDocument();
	});

	it('shows the error line and no counts for a failed board', async () => {
		mockRoutes({
			'GET /api/boards': () => ({
				boards: [board({ lastError: 'http', lastFailedAt: Date.UTC(2026, 10, 9, 15) })],
			}),
		});
		render(<WatchedBoards timeZone="America/New_York" />);
		expect(await screen.findByText("Couldn't read the board on Nov 9")).toBeInTheDocument();
		expect(screen.queryByText('12')).toBeNull();
	});

	it('shows counts and the checked time in the given zone', async () => {
		mockRoutes({ 'GET /api/boards': () => ({ boards: [board()] }) });
		render(<WatchedBoards timeZone="America/New_York" />);
		expect(await screen.findByText('12')).toBeInTheDocument();
		expect(screen.getByText('3')).toBeInTheDocument();
		expect(screen.getByText(/Nov 10.*10:30/)).toBeInTheDocument();
	});

	it('Check now posts, shows the counts and refreshes the list', async () => {
		let reads = 0;
		const calls = mockRoutes({
			'GET /api/boards': () => {
				reads++;
				return { boards: [board()] };
			},
			'POST /api/boards/check': () => ({ boards: 1, failed: 0, added: 2, merged: 0, gone: 1 }),
		});
		render(<WatchedBoards timeZone="America/New_York" />);
		await userEvent.click(await screen.findByRole('button', { name: 'Check now' }));
		expect(await screen.findByRole('status')).toHaveTextContent(/2 added/);
		expect(calls.map((c) => c.url)).toEqual(['/api/boards/check']);
		await waitFor(() => expect(reads).toBe(2));
	});

	it('says so when a check is already running', async () => {
		mockRoutes({
			'GET /api/boards': () => ({ boards: [board()] }),
			'POST /api/boards/check': () => json(409, { error: 'busy' }),
		});
		render(<WatchedBoards timeZone="America/New_York" />);
		await userEvent.click(await screen.findByRole('button', { name: 'Check now' }));
		expect(await screen.findByText('A check is already running')).toBeInTheDocument();
	});

	it('says matches are paused when Check now is refused for that', async () => {
		mockRoutes({
			'GET /api/boards': () => ({ boards: [board()] }),
			'POST /api/boards/check': () => json(409, { error: 'matches_paused' }),
		});
		render(<WatchedBoards timeZone="America/New_York" />);
		await userEvent.click(await screen.findByRole('button', { name: 'Check now' }));
		expect(
			await screen.findByText('Matches are paused. Resume them on Review to check.'),
		).toBeInTheDocument();
	});

	it('Remove asks first and does nothing when cancelled', async () => {
		const calls = mockRoutes({
			'GET /api/boards': () => ({ boards: [board()] }),
			'DELETE /api/boards/1': () => ({ ok: true }),
		});
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
		render(<WatchedBoards timeZone="America/New_York" />);
		await userEvent.click(await screen.findByRole('button', { name: 'Remove Acme' }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(calls).toHaveLength(0);
		confirm.mockReturnValue(true);
		await userEvent.click(screen.getByRole('button', { name: 'Remove Acme' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/boards/1' });
	});

	it('renames a company with PATCH', async () => {
		const calls = mockRoutes({
			'GET /api/boards': () => ({ boards: [board()] }),
			'PATCH /api/boards/1': () => board({ company: 'Acme Inc' }),
		});
		render(<WatchedBoards timeZone="America/New_York" />);
		const input = await screen.findByLabelText('Company for acme');
		await userEvent.clear(input);
		await userEvent.type(input, 'Acme Inc');
		await userEvent.tab();
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({ method: 'PATCH', body: { company: 'Acme Inc' } });
	});
});
