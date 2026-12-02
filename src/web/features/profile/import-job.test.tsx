import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { ImportItem } from '../../../shared/api';
import { AppShell } from '../../components/shell/AppShell';
import { ThemeProvider } from '../../lib/theme';
import { Profile } from '../../pages/Profile';
import { json, mockRoutes } from '../../test-api';

const items: ImportItem[] = [
	{
		key: 'n1',
		parentKey: null,
		status: 'new',
		draft: { kind: 'skill', text: 'Go' },
		existing: null,
		conflicts: [],
		defaultChoice: 'incoming',
	},
];
const pdf = () => new File(['x'], 'resume.pdf', { type: 'application/pdf' });

/** The real shell around Profile and a stand-in Pipeline page, so the import can be left. */
function mountApp() {
	let finish: (r: Response) => void = () => {};
	const calls = mockRoutes({
		'GET /api/settings': () => ({ theme: 'dark' }),
		'GET /api/profile': () => ({ facts: [] }),
		'POST /api/profile/import/resume': () =>
			new Promise<Response>((r) => {
				finish = r;
			}),
		'POST /api/profile/import/apply': () => ({ facts: [] }),
	});
	render(
		<ThemeProvider>
			<MemoryRouter initialEntries={['/profile']}>
				<Routes>
					<Route
						element={
							<AppShell>
								<Outlet />
							</AppShell>
						}
					>
						<Route path="profile" element={<Profile />} />
						<Route path="pipeline" element={<p>Pipeline page</p>} />
					</Route>
				</Routes>
			</MemoryRouter>
		</ThemeProvider>,
	);
	return { calls, finish: (r: Response) => finish(r) };
}

const sidebar = () => screen.getByRole('navigation', { name: 'Sidebar' });
const leaveProfile = () =>
	userEvent.click(within(sidebar()).getByRole('link', { name: 'Pipeline' }));
const fireUnload = () => {
	const e = new Event('beforeunload', { cancelable: true });
	window.dispatchEvent(e);
	return e.defaultPrevented;
};

describe('profile import at the app level', () => {
	it('keeps reading after leaving Profile, then offers the review from any page', async () => {
		const { finish } = mountApp();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		expect(await screen.findByRole('progressbar')).toBeInTheDocument();

		await leaveProfile();
		expect(await screen.findByText('Pipeline page')).toBeInTheDocument();
		const pill = await screen.findByRole('link', { name: /Reading resume…/ });
		expect(pill).toHaveAttribute('href', '/profile');
		expect(within(sidebar()).getByTestId('import-dot')).toBeInTheDocument();

		finish(json(200, { source: 'resume_pdf', items }));
		const ready = await screen.findByRole('link', { name: 'Resume ready — Review' });
		await userEvent.click(ready);
		expect(await screen.findByText('resume.pdf')).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'New' })).toBeInTheDocument();
		// On Profile the review sheet takes over; the pill is for other pages.
		expect(screen.queryByRole('link', { name: /ready — Review/ })).toBeNull();
	});

	it('closing the review forgets the import everywhere', async () => {
		const { finish } = mountApp();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		finish(json(200, { source: 'resume_pdf', items }));
		expect(await screen.findByRole('heading', { name: 'New' })).toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
		await leaveProfile();
		expect(await screen.findByText('Pipeline page')).toBeInTheDocument();
		expect(screen.queryByRole('link', { name: /ready — Review/ })).toBeNull();
		expect(within(sidebar()).queryByTestId('import-dot')).toBeNull();
	});

	it('a failure while away shows "Import failed — View", and Profile then shows the message', async () => {
		const { finish } = mountApp();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		await leaveProfile();
		finish(json(413, { error: 'too_large' }));
		await userEvent.click(await screen.findByRole('link', { name: 'Import failed — View' }));
		expect(await screen.findByText('That file is over 10 MB.')).toBeInTheDocument();
		await leaveProfile();
		expect(screen.queryByRole('link', { name: /Import failed/ })).toBeNull();
	});

	it('asks before a refresh or closed tab while reading or with an unreviewed result', async () => {
		const { finish } = mountApp();
		expect(await screen.findByLabelText('Import resume PDF file')).toBeInTheDocument();
		expect(fireUnload()).toBe(false);
		await userEvent.upload(screen.getByLabelText('Import resume PDF file'), pdf());
		expect(fireUnload()).toBe(true);
		finish(json(200, { source: 'resume_pdf', items }));
		expect(await screen.findByRole('heading', { name: 'New' })).toBeInTheDocument();
		expect(fireUnload()).toBe(true);
		await userEvent.keyboard('{Escape}');
		expect(fireUnload()).toBe(false);
	});

	it('marks the phone ☰ and names the import beside Profile in its menu', async () => {
		mountApp();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		const menu = screen.getByRole('button', { name: 'Menu' });
		expect(within(menu).getByTestId('import-dot')).toBeInTheDocument();
		await userEvent.click(menu);
		const sheet = await screen.findByRole('dialog');
		expect(within(sheet).getByRole('link', { name: /Profile/ })).toHaveTextContent('Reading…');
	});
});
