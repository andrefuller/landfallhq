import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { a, chat, q, settings } from '../features/ask/fixtures';
import { Announcer } from '../features/moments/announce';
import { mockRoutes } from '../test-api';
import { Ask } from './Ask';

function Where() {
	return <p data-testid="where">{useLocation().pathname}</p>;
}

const mount = (path: string) =>
	render(
		<MemoryRouter initialEntries={[path]}>
			<Announcer>
				<Routes>
					<Route path="/ask/:id?" element={<Ask />} />
				</Routes>
				<Where />
			</Announcer>
		</MemoryRouter>,
	);

describe('Ask (phone)', () => {
	it('shows two suggestions on a new chat, and tapping one sends it', async () => {
		const calls = mockRoutes({
			'GET /api/settings': () => settings,
			'POST /api/ask/chats': (b) =>
				chat(7, [q(1, (b as { question: string }).question), a(2, 'Three left.')], 'DOL left'),
		});
		mount('/ask');
		const screenEl = screen.getByRole('region', { name: 'Ask' });
		expect(screenEl).toHaveClass('fixed', 'inset-0');
		expect(screen.getByRole('button', { name: 'Quiet 2+ weeks?' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'DOL left this week?' }));
		expect(await screen.findByText('Three left.')).toBeInTheDocument();
		expect(calls).toEqual([
			{ method: 'POST', url: '/api/ask/chats', body: { question: 'DOL left this week?' } },
		]);
		// React Router applies a navigation as a transition, which can land after the answer renders.
		await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/ask/7'));
		expect(screen.queryByRole('button', { name: 'DOL left this week?' })).toBeNull();
	});

	it('loads a saved chat from its id', async () => {
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats/12': () => chat(12, [q(1, 'old'), a(2, 'Saved answer.')], 'Saved'),
		});
		mount('/ask/12');
		expect(await screen.findByText('Saved answer.')).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Saved' })).toBeInTheDocument();
	});

	it('Past chats opens the list, and a chat there opens its route', async () => {
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats': () => ({
				chats: [{ id: 12, title: 'Saved', firstQuestion: 'old', updatedAt: Date.now() }],
			}),
			'GET /api/ask/chats/12': () => chat(12, [q(1, 'old'), a(2, 'Saved answer.')], 'Saved'),
		});
		mount('/ask');
		await userEvent.click(screen.getByRole('button', { name: 'Past chats' }));
		expect(screen.getByRole('heading', { name: 'Past chats' })).toBeInTheDocument();
		await userEvent.click(await screen.findByRole('button', { name: /^Saved/ }));
		expect(await screen.findByText('Saved answer.')).toBeInTheDocument();
		await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/ask/12'));
	});
});
