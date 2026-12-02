import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { navigate } from '@/lib/navigate';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { DataSettings } from './DataSettings';

vi.mock('@/lib/navigate', () => ({ navigate: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

const status = (over: Record<string, unknown> = {}) => ({
	enabled: true,
	lastRunAt: null,
	lastOutcome: null,
	lastError: null,
	lastFile: null,
	...over,
});

function setup(s = status(), post?: () => Response, after?: ReturnType<typeof status>) {
	let backedUp = false;
	const calls = mockRoutes({
		'GET /api/settings': () => DEFAULT_SETTINGS,
		'GET /api/data/backup': () => (backedUp && after ? after : s),
		'POST /api/data/backup': () => {
			backedUp = true;
			return post ? post() : json(200, { file: 'landfallhq-x-pre-manual.tgz' });
		},
	});
	render(<DataSettings />);
	return calls;
}

describe('DataSettings', () => {
	it('says Loading… until the backup status arrives', async () => {
		setup();
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByRole('button', { name: 'Back up now' })).toBeInTheDocument();
	});

	it('a failed load offers Try again, which loads the backup status', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'GET /api/data/backup': () => (fails ? json(500, { error: 'boom' }) : status()),
		});
		render(<DataSettings />);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load backup status.");
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('button', { name: 'Back up now' })).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	describe('Export everything', () => {
		const stubAssign = () => vi.mocked(navigate).mockClear();

		it.each([
			['a 401', () => json(401, { error: 'unauthenticated' })],
			['authenticated: false', () => json(200, { hasUser: true, authenticated: false })],
		])('with %s shows the expired-session message and does not navigate', async (_n, res) => {
			const assign = stubAssign();
			mockRoutes({
				'GET /api/settings': () => DEFAULT_SETTINGS,
				'GET /api/data/backup': () => status(),
				'GET /api/auth/status': res,
			});
			render(<DataSettings />);
			await userEvent.click(await screen.findByRole('button', { name: 'Export everything' }));
			expect(await screen.findByRole('alert')).toHaveTextContent(
				'Your session has expired. Log in again, then export.',
			);
			expect(assign).not.toHaveBeenCalled();
		});

		it('with a good session starts the download by navigation', async () => {
			const assign = stubAssign();
			mockRoutes({
				'GET /api/settings': () => DEFAULT_SETTINGS,
				'GET /api/data/backup': () => status(),
				'GET /api/auth/status': () => ({ hasUser: true, authenticated: true }),
			});
			render(<DataSettings />);
			await userEvent.click(await screen.findByRole('button', { name: 'Export everything' }));
			await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/api/data/export'));
			expect(screen.queryByRole('alert')).toBeNull();
		});

		it('when the session check itself fails (not a 401) still tries the download', async () => {
			const assign = stubAssign();
			mockRoutes({
				'GET /api/settings': () => DEFAULT_SETTINGS,
				'GET /api/data/backup': () => status(),
				'GET /api/auth/status': () => json(500, { error: 'internal' }),
			});
			render(<DataSettings />);
			await userEvent.click(await screen.findByRole('button', { name: 'Export everything' }));
			await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/api/data/export'));
			expect(screen.queryByRole('alert')).toBeNull();
		});
	});

	it('shows the last backup date in the DOL zone and its file', async () => {
		// 2026-11-11 02:00 UTC is still 2026-11-10 in New York.
		setup(
			status({
				lastFileAt: Date.UTC(2026, 10, 11, 2),
				lastFile: 'landfallhq-nightly-2026-11-10.tgz',
			}),
		);
		expect(
			await screen.findByText('Last backup 2026-11-10 · landfallhq-nightly-2026-11-10.tgz'),
		).toBeInTheDocument();
	});

	it('shows the Last backup line for a file with no nightly run record', async () => {
		setup(
			status({
				lastFile: 'landfallhq-2026-11-10-pre-x.tgz',
				lastFileAt: Date.UTC(2026, 10, 10, 15),
			}),
		);
		expect(
			await screen.findByText('Last backup 2026-11-10 · landfallhq-2026-11-10-pre-x.tgz'),
		).toBeInTheDocument();
		expect(screen.queryByText('No backup yet')).not.toBeInTheDocument();
	});

	it('says No backup yet', async () => {
		setup();
		expect(await screen.findByText('No backup yet')).toBeInTheDocument();
	});

	it('shows the error line when the last run failed', async () => {
		setup(status({ lastRunAt: 1, lastOutcome: 'error', lastError: 'disk full' }));
		expect(await screen.findByText(/disk full/)).toBeInTheDocument();
	});

	it('Back up now shows the new file', async () => {
		const calls = setup();
		await userEvent.click(await screen.findByRole('button', { name: 'Back up now' }));
		expect(await screen.findByText(/landfallhq-x-pre-manual\.tgz/)).toBeInTheDocument();
		expect(calls.some((c) => c.method === 'POST' && c.url === '/api/data/backup')).toBe(true);
	});

	it('refreshes the status line after Back up now', async () => {
		setup(
			status(),
			undefined,
			status({ lastFile: 'landfallhq-x-pre-manual.tgz', lastFileAt: Date.UTC(2026, 10, 10, 15) }),
		);
		expect(await screen.findByText('No backup yet')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Back up now' }));
		expect(
			await screen.findByText('Last backup 2026-11-10 · landfallhq-x-pre-manual.tgz'),
		).toBeInTheDocument();
	});

	it('shows a plain failure message', async () => {
		setup(status(), () => json(409, { error: 'busy' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Back up now' }));
		expect(await screen.findByRole('alert')).toHaveTextContent(/already running/);
	});

	it('shows the off-device note', async () => {
		setup();
		expect(
			await screen.findByText('Backups stay on this Mac. Copy them somewhere else yourself.'),
		).toBeInTheDocument();
	});

	it('disables Back up now with a tip when BACKUP_DIR is not set', async () => {
		setup(status({ enabled: false }));
		expect(await screen.findByRole('button', { name: 'Back up now' })).toBeDisabled();
		expect(screen.getByText("Nightly backups are off: BACKUP_DIR isn't set.")).toBeInTheDocument();
	});
});
