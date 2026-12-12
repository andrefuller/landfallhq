import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { Login } from './Login';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers },
	});

/** Fakes the endpoints the page calls; a fresh Response per call. */
function mockApi({
	hasUser = true,
	login = () => json(200, { username: 'casey' }),
	setup = () => json(200, { username: 'casey' }),
} = {}) {
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
		const url = String(input);
		if (url.endsWith('/api/auth/status')) return json(200, { hasUser, authenticated: false });
		return url.endsWith('/api/auth/setup') ? setup() : login();
	});
}

async function create(repeat = 'correct-horse-battery') {
	await userEvent.type(await screen.findByLabelText('Username'), 'casey');
	await userEvent.type(screen.getByLabelText('Password'), 'correct-horse-battery');
	await userEvent.type(screen.getByLabelText('Repeat password'), repeat);
	await userEvent.type(screen.getByLabelText('Setup code'), 'ABCD-2345');
	await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
}

function mount(from?: string) {
	render(
		<MemoryRouter initialEntries={[{ pathname: '/login', state: from ? { from } : undefined }]}>
			<Routes>
				<Route path="/login" element={<Login />} />
				<Route path="/" element={<p>home</p>} />
				<Route path="/settings/google" element={<p>google page</p>} />
			</Routes>
		</MemoryRouter>,
	);
}

async function submit() {
	await userEvent.type(screen.getByLabelText('Username'), 'casey');
	await userEvent.type(screen.getByLabelText('Password'), 'correct-horse-battery');
	await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
}

describe('Login', () => {
	it('returns to the page they were going to after logging in', async () => {
		mockApi();
		mount('/settings/google?error=logged_out');
		await submit();
		expect(await screen.findByText('google page')).toBeInTheDocument();
	});

	it.each([
		'//evil.example',
		'https://evil.example',
		'/\\evil.example',
		'/login',
		// Browsers drop a tab, CR or LF in a URL, so these would read as //evil.example.
		'/\t/evil.example',
		'/\n/evil.example',
		'/\r/evil.example',
		'/jobs\n',
	])('falls back to home for a from of %j', async (from) => {
		mockApi();
		mount(from);
		await submit();
		expect(await screen.findByText('home')).toBeInTheDocument();
	});

	it('shows Create your account when there is no user', async () => {
		mockApi({ hasUser: false });
		mount();
		expect(await screen.findByRole('button', { name: 'Create account' })).toBeInTheDocument();
		expect(
			screen.getByRole('heading', { level: 1, name: 'Create your account' }),
		).toBeInTheDocument();
		expect(screen.getByLabelText('Setup code')).toBeInTheDocument();
		expect(screen.getByText(/docker compose logs app/)).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Log in' })).toBeNull();
	});

	it('shows the sign-in form when a user exists', async () => {
		mockApi({ hasUser: true });
		mount();
		await screen.findByRole('button', { name: 'Log in' });
		await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
		expect(screen.queryByLabelText('Setup code')).toBeNull();
	});

	it('shows the create form if login returns no_user', async () => {
		mockApi({ login: () => json(401, { error: 'no_user' }) });
		mount();
		await submit();
		expect(await screen.findByRole('button', { name: 'Create account' })).toBeInTheDocument();
	});

	it('catches a mismatched repeat before sending', async () => {
		mockApi({ hasUser: false });
		mount();
		await create('something-else-entirely');
		expect(await screen.findByRole('alert')).toHaveTextContent("The passwords don't match.");
		expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).endsWith('/api/auth/setup'))).toBe(
			false,
		);
	});

	it('creates the account and lands on Today', async () => {
		mockApi({ hasUser: false });
		mount();
		await create();
		expect(await screen.findByText('home')).toBeInTheDocument();
		const call = vi.mocked(fetch).mock.calls.find(([u]) => String(u).endsWith('/api/auth/setup'));
		expect(JSON.parse(String(call?.[1]?.body))).toEqual({
			username: 'casey',
			password: 'correct-horse-battery',
			code: 'ABCD-2345',
		});
	});

	it('explains a wrong setup code', async () => {
		mockApi({ hasUser: false, setup: () => json(401, { error: 'bad_setup_code' }) });
		mount();
		await create();
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"That setup code doesn't match. Check the app's log; the code changes when the app restarts.",
		);
	});

	it('shows the password rule when the server refuses it', async () => {
		mockApi({
			hasUser: false,
			setup: () =>
				json(400, { error: 'bad_request', message: 'password must be at least 12 characters' }),
		});
		mount();
		await create();
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'password must be at least 12 characters',
		);
	});

	it('falls back to sign-in when an account already exists', async () => {
		mockApi({ hasUser: false, setup: () => json(409, { error: 'user_exists' }) });
		mount();
		await create();
		expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument();
		expect(screen.getByRole('alert')).toHaveTextContent(
			'An account already exists. Log in instead.',
		);
	});

	it('explains bad_origin and how to fix it', async () => {
		mockApi({ login: () => json(403, { error: 'bad_origin' }) });
		mount();
		await submit();
		const msg = await screen.findByText(/isn't allowed to sign in/);
		expect(msg).toHaveTextContent(window.location.origin);
		expect(msg).toHaveTextContent('ALLOWED_ORIGINS');
	});

	it('shows rate limit minutes from Retry-After', async () => {
		mockApi({ login: () => json(429, { error: 'rate_limited' }, { 'retry-after': '600' }) });
		mount();
		await submit();
		expect(await screen.findByText('Too many attempts. Try again in 10 min.')).toBeInTheDocument();
	});

	it('a short wait is shown in seconds', async () => {
		mockApi({ login: () => json(429, { error: 'rate_limited' }, { 'retry-after': '8' }) });
		mount();
		await submit();
		expect(await screen.findByText('Too many attempts. Try again in 8 s.')).toBeInTheDocument();
	});

	it('shows wrong credentials message', async () => {
		mockApi({ login: () => json(401, { error: 'invalid_credentials' }) });
		mount();
		await submit();
		expect(await screen.findByText('Wrong username or password.')).toBeInTheDocument();
	});

	it('navigates home on success', async () => {
		mockApi();
		mount();
		await submit();
		expect(await screen.findByText('home')).toBeInTheDocument();
	});

	it('says up front when the server cannot be reached', async () => {
		vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
		mount();
		expect(
			await screen.findByText('Could not reach LandfallHQ. Is it running?'),
		).toBeInTheDocument();
	});
});
