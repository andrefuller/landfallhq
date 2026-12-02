import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { json, mockRoutes } from '../test-api';
import { Contacts } from './Contacts';

function mount(post: () => unknown = () => json(201, { id: 9 })) {
	const calls = mockRoutes({
		'GET /api/contacts': () => ({ contacts: [] }),
		'GET /api/settings': () => ({ dol: { timeZone: 'America/New_York' } }),
		'POST /api/contacts': post,
	});
	render(
		<MemoryRouter>
			<Contacts />
		</MemoryRouter>,
	);
	return calls;
}

async function open() {
	await userEvent.click(await screen.findByRole('button', { name: 'Add contact' }));
	await userEvent.type(screen.getByLabelText('Name'), 'Pat Lee');
}

describe('Add contact', () => {
	it('suggests the fix for a mistyped email domain; a tap fills it in', async () => {
		const calls = mount();
		await open();
		await userEvent.type(screen.getByLabelText('Email'), 'pat@gmial.con');
		await userEvent.click(screen.getByRole('button', { name: 'Did you mean pat@gmail.com?' }));
		expect(screen.getByLabelText('Email')).toHaveValue('pat@gmail.com');
		expect(screen.queryByText(/Did you mean/)).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Save contact' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toMatchObject({ email: 'pat@gmail.com' });
	});

	it('says plainly when the server refuses the email', async () => {
		mount(() => json(400, { error: 'bad_request' }));
		await open();
		await userEvent.type(screen.getByLabelText('Email'), 'pat@acme');
		await userEvent.click(screen.getByRole('button', { name: 'Save contact' }));
		expect(
			await screen.findByText("That email address doesn't look right. Check it and save again."),
		).toBeInTheDocument();
	});

	it('a tap outside keeps what you typed', async () => {
		mount();
		await open();
		const overlay = document.querySelector('[data-slot="dialog-overlay"]') as Element;
		await userEvent.setup({ pointerEventsCheck: 0 }).click(overlay);
		expect(screen.getByRole('dialog', { name: 'Add contact' })).toBeInTheDocument();
		expect(screen.getByLabelText('Name')).toHaveValue('Pat Lee');
	});
});
