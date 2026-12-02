import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { MatchSettings } from './MatchSettings';

afterEach(() => vi.restoreAllMocks());

describe('MatchSettings', () => {
	it('says Loading… until the settings arrive', async () => {
		mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'GET /api/boards': () => ({ boards: [] }),
		});
		render(<MatchSettings />);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByLabelText('Target titles')).toBeInTheDocument();
	});

	it('a failed load offers Try again, which loads the settings', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => (fails ? json(500, { error: 'boom' }) : DEFAULT_SETTINGS),
			'GET /api/boards': () => ({ boards: [] }),
		});
		render(<MatchSettings />);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load settings.");
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByLabelText('Target titles')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('an Enter that picks an input-method word adds nothing; the next Enter adds', async () => {
		mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'GET /api/boards': () => ({ boards: [] }),
		});
		render(<MatchSettings />);
		const box = await screen.findByLabelText('Target titles');
		await userEvent.type(box, 'デザイナー');
		// Chrome and Firefox flag it; Safari can clear the flag but still sends keyCode 229.
		fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
		fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
		expect(box).toHaveValue('デザイナー');
		fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 });
		expect(box).toHaveValue('');
	});

	it('saves titles and locations in the whole google object', async () => {
		const google = { ...DEFAULT_SETTINGS.google, clientId: 'cid', targetTitles: [], locations: [] };
		const calls = mockRoutes({
			'GET /api/settings': () => ({ ...DEFAULT_SETTINGS, google }),
			'GET /api/boards': () => ({ boards: [] }),
			'PUT /api/settings': () => DEFAULT_SETTINGS,
		});
		render(<MatchSettings />);
		await userEvent.type(await screen.findByLabelText('Target titles'), 'Product Designer{Enter}');
		await userEvent.type(screen.getByLabelText('Locations'), 'New York{Enter}');
		await userEvent.click(screen.getByRole('switch', { name: 'Remote roles count' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			method: 'PUT',
			url: '/api/settings',
			body: {
				google: {
					...google,
					targetTitles: ['Product Designer'],
					locations: ['New York'],
					remoteOk: !google.remoteOk,
				},
			},
		});
	});
});
