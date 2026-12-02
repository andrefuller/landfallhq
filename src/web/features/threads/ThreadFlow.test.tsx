import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { mockRoutes } from '../../test-api';
import { NORTHWIND_REVIEW } from './northwind-review';
import { ThreadFlow } from './ThreadFlow';

const STORED = { stored: { mailId: 4, jobId: 9, subject: 'Re: Staff Engineer' } };

function Where() {
	const l = useLocation();
	return <p>at {l.pathname + l.search}</p>;
}

function mount(replies: unknown[], initialText = 'the email') {
	const calls = mockRoutes({ 'POST /api/paste/thread': () => replies.shift() });
	render(
		<MemoryRouter>
			<Routes>
				<Route
					path="*"
					element={
						<>
							<ThreadFlow initialText={initialText} onDone={() => {}} />
							<Where />
						</>
					}
				/>
			</Routes>
		</MemoryRouter>,
	);
	return calls;
}

describe('ThreadFlow', () => {
	it('shows This email is already in the app with Open it and Paste anyway', async () => {
		const calls = mount([STORED, NORTHWIND_REVIEW]);
		expect(await screen.findByText('This email is already in the app')).toBeInTheDocument();
		expect(screen.getByText('Re: Staff Engineer')).toBeInTheDocument();
		expect(calls[0]?.body).toEqual({ text: 'the email' });
		await userEvent.click(screen.getByRole('button', { name: 'Paste anyway' }));
		expect(await screen.findByDisplayValue('Jordan Lee')).toBeInTheDocument();
		expect(calls[1]?.body).toEqual({ text: 'the email', force: true });
	});

	it('Open it goes to the job', async () => {
		mount([STORED]);
		await userEvent.click(await screen.findByRole('button', { name: 'Open it' }));
		expect(await screen.findByText('at /pipeline?job=9')).toBeInTheDocument();
	});

	it('a paste over 30,000 characters says so and reads nothing', async () => {
		const calls = mount([], 'x'.repeat(30_001));
		expect(
			await screen.findByText('That thread is too long. Paste at most 30,000 characters.'),
		).toBeInTheDocument();
		expect(calls).toEqual([]);
	});
});
