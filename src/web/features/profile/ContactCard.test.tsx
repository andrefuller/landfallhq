import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import { mockRoutes } from '../../test-api';
import { ContactCard } from './ContactCard';

describe('ContactCard', () => {
	it('suggests the fix for a mistyped email domain, without blocking save', async () => {
		const calls = mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'PUT /api/settings': () => DEFAULT_SETTINGS,
		});
		render(<ContactCard />);
		await userEvent.type(await screen.findByLabelText('Email'), 'ada@gamil.com');
		await userEvent.click(screen.getByRole('button', { name: 'Did you mean ada@gmail.com?' }));
		expect(screen.getByLabelText('Email')).toHaveValue('ada@gmail.com');
		expect(screen.queryByText(/Did you mean/)).toBeNull();
		// Ignoring the hint still saves what was typed.
		await userEvent.clear(screen.getByLabelText('Email'));
		await userEvent.type(screen.getByLabelText('Email'), 'ada@gmail.con');
		expect(screen.getByRole('button', { name: 'Did you mean ada@gmail.com?' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toMatchObject({ contact: { email: 'ada@gmail.con' } });
	});

	it('edits the first and last name with the other contact details', async () => {
		const calls = mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'PUT /api/settings': () => DEFAULT_SETTINGS,
		});
		render(<ContactCard />);
		await userEvent.type(await screen.findByLabelText('First name'), 'Renée');
		await userEvent.type(screen.getByLabelText('Last name'), 'Ellis');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toEqual({
			contact: { ...DEFAULT_SETTINGS.contact, firstName: 'Renée', lastName: 'Ellis' },
		});
	});
});
