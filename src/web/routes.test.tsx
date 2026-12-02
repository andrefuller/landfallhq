import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../shared/api';
import { ThemeProvider } from './lib/theme';
import { AppRoutes } from './routes';
import { json } from './test-api';

afterEach(() => vi.restoreAllMocks());

describe('AppRoutes', () => {
	it('after login, returns to the page they were going to and shows its message', async () => {
		let loggedIn = false;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === '/api/auth/status')
				return json(200, { hasUser: true, authenticated: loggedIn, username: 'casey' });
			if (url === '/api/auth/login' && init?.method === 'POST') {
				loggedIn = true;
				return json(200, { username: 'casey' });
			}
			if (url === '/api/settings') return json(200, DEFAULT_SETTINGS);
			if (url === '/api/google/status')
				return json(200, {
					configured: true,
					connected: false,
					needsReconnect: false,
					email: null,
					redirectUri: 'http://localhost:8090/api/google/callback',
					scopes: [],
					lastRuns: [],
					ollamaReady: true,
				});
			return json(404, { error: 'not_found' });
		});
		render(
			<ThemeProvider>
				<MemoryRouter initialEntries={['/settings/google?error=logged_out']}>
					<AppRoutes />
				</MemoryRouter>
			</ThemeProvider>,
		);
		await userEvent.type(await screen.findByLabelText('Username'), 'casey');
		await userEvent.type(screen.getByLabelText('Password'), 'correct-horse-battery');
		await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
		expect(
			await screen.findByText('You were logged out. Log in, then press Connect again.'),
		).toBeInTheDocument();
	});

	it('a shared link survives login and opens the paste flow reading that link', async () => {
		let loggedIn = false;
		const reads: unknown[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === '/api/auth/status')
				return json(200, { hasUser: true, authenticated: loggedIn, username: 'casey' });
			if (url === '/api/auth/login' && init?.method === 'POST') {
				loggedIn = true;
				return json(200, { username: 'casey' });
			}
			if (url === '/api/settings') return json(200, DEFAULT_SETTINGS);
			if (url === '/api/paste/job' && init?.method === 'POST') {
				reads.push(JSON.parse(String(init.body)));
				return new Promise(() => {}); // stay on "reading"
			}
			return json(404, { error: 'not_found' });
		});
		const link = 'https://boards.example.com/jobs/42?ref=share';
		render(
			<ThemeProvider>
				<MemoryRouter initialEntries={[`/share?url=${encodeURIComponent(link)}`]}>
					<AppRoutes />
				</MemoryRouter>
			</ThemeProvider>,
		);
		await userEvent.type(await screen.findByLabelText('Username'), 'casey');
		await userEvent.type(screen.getByLabelText('Password'), 'correct-horse-battery');
		await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
		expect(await screen.findByRole('dialog', { name: 'Add a job' })).toBeInTheDocument();
		await waitFor(() => expect(reads).toEqual([{ url: link }]));
	});

	it('a save refused because the session ran out goes to login, then back', async () => {
		let expired = true;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = String(input);
			// The status check passed when the page opened; the session ran out after.
			if (url === '/api/auth/status')
				return json(200, { hasUser: true, authenticated: true, username: 'casey' });
			if (url === '/api/auth/login' && init?.method === 'POST') {
				expired = false;
				return json(200, { username: 'casey' });
			}
			if (url === '/api/profile')
				return expired ? json(401, { error: 'unauthenticated' }) : json(200, { facts: [] });
			return json(404, { error: 'not_found' });
		});
		render(
			<ThemeProvider>
				<MemoryRouter initialEntries={['/profile']}>
					<AppRoutes />
				</MemoryRouter>
			</ThemeProvider>,
		);
		await userEvent.type(await screen.findByLabelText('Username'), 'casey');
		await userEvent.type(screen.getByLabelText('Password'), 'correct-horse-battery');
		await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
		expect(await screen.findByRole('heading', { name: 'Profile', level: 1 })).toBeInTheDocument();
	});

	it('a status check that cannot reach the server offers Try again instead of login', async () => {
		let down = true;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = String(input);
			if (url === '/api/auth/status') {
				if (down) throw new TypeError('Failed to fetch');
				return json(200, { hasUser: true, authenticated: true, username: 'casey' });
			}
			if (url === '/api/profile') return json(200, { facts: [] });
			return json(404, { error: 'not_found' });
		});
		render(
			<ThemeProvider>
				<MemoryRouter initialEntries={['/profile']}>
					<AppRoutes />
				</MemoryRouter>
			</ThemeProvider>,
		);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByText(/Couldn't load landfallhq/)).toBeInTheDocument();
		expect(screen.queryByLabelText('Username')).not.toBeInTheDocument();
		down = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('heading', { name: 'Profile', level: 1 })).toBeInTheDocument();
	});
});
