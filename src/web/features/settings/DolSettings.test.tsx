import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { DolSettings } from './DolSettings';

afterEach(() => vi.restoreAllMocks());

describe('DolSettings', () => {
	it('says Loading… until the settings arrive', async () => {
		mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'GET /api/settings/secrets': () => ({ secrets: [] }),
		});
		render(<DolSettings />);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByRole('button', { name: /Save/ })).toBeInTheDocument();
		expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
	});

	it('a failed load offers Try again, which loads the settings', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => (fails ? json(500, { error: 'boom' }) : DEFAULT_SETTINGS),
			'GET /api/settings/secrets': () => ({ secrets: [] }),
		});
		render(<DolSettings />);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load DOL settings.");
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('button', { name: /Save/ })).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});
});
