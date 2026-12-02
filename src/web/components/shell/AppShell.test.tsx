import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DolGate, useDol } from '@/lib/dol';
import { ThemeProvider } from '@/lib/theme';
import { json } from '../../test-api';
import { AppShell } from './AppShell';

beforeEach(() => {
	vi.spyOn(globalThis, 'fetch').mockImplementation(
		async () => new Response(JSON.stringify({ theme: 'dark', dol: { enabled: true } })),
	);
});

const mount = (path = '/') =>
	render(
		<ThemeProvider>
			<MemoryRouter initialEntries={[path]}>
				<AppShell>
					<p>page</p>
				</AppShell>
			</MemoryRouter>
		</ThemeProvider>,
	);

describe('AppShell', () => {
	it('phone tab bar shows Today, Review, add, Pipeline, DOL in order, with add in the centre', async () => {
		mount();
		const bar = screen.getByRole('navigation', { name: 'Tabs' });
		await within(bar).findByRole('link', { name: 'DOL' });
		const names = Array.from(bar.querySelectorAll('a, button')).map(
			(el) => el.getAttribute('aria-label') ?? el.textContent?.trim(),
		);
		expect(names).toEqual(['Today', 'Review', 'Add a job', 'Pipeline', 'DOL']);
	});

	it('the expanded sidebar shows the landfall HQ lockup alone; collapsed, just the app icon', async () => {
		mount();
		const side = screen.getByRole('navigation', { name: 'Sidebar' });
		expect(within(side).getByRole('img', { name: 'landfall HQ' }).tagName.toLowerCase()).toBe(
			'svg',
		);
		expect(within(side).queryByRole('img', { name: 'landfallhq' })).toBeNull();
		await userEvent.click(within(side).getByRole('button', { name: /collapse/i }));
		expect(within(side).getByRole('img', { name: 'landfallhq' })).toHaveAttribute(
			'src',
			'/icons/favicon.svg',
		);
		expect(within(side).queryByRole('img', { name: 'landfall HQ' })).toBeNull();
	});

	it('the phone header has an ✦ Ask link to /ask, left of the menu', () => {
		mount();
		const ask = screen.getByRole('link', { name: 'Ask' });
		expect(ask).toHaveAttribute('href', '/ask');
		expect(ask).toHaveClass('md:hidden');
		const menu = screen.getByRole('button', { name: 'Menu' });
		expect(ask.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('keeps the page mounted from /ask to /ask/:id, and remounts it for another page', async () => {
		render(
			<ThemeProvider>
				<MemoryRouter initialEntries={['/ask']}>
					<AppShell>
						<Link to="/ask/7">to chat</Link>
						<Link to="/pipeline">to pipeline</Link>
					</AppShell>
				</MemoryRouter>
			</ThemeProvider>,
		);
		const main = screen.getByRole('main');
		await userEvent.click(screen.getByRole('link', { name: 'to chat' }));
		expect(screen.getByRole('main')).toBe(main);
		await userEvent.click(screen.getByRole('link', { name: 'to pipeline' }));
		expect(screen.getByRole('main')).not.toBe(main);
	});

	it('the header logo goes to Today', () => {
		mount('/pipeline');
		expect(screen.getByRole('link', { name: 'landfallHQ, go to Today' })).toHaveAttribute(
			'href',
			'/',
		);
	});

	it('the header ☰ opens a menu with Contacts, Offers, Analytics, Profile, Settings, and closes on a pick', async () => {
		mount();
		await within(screen.getByRole('navigation', { name: 'Tabs' })).findByRole('link', {
			name: 'DOL',
		});
		await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
		const dialog = await screen.findByRole('dialog');
		const menu = within(dialog).getByRole('navigation', { name: 'Menu' });
		expect(
			within(menu)
				.getAllByRole('link')
				.map((l) => l.textContent),
		).toEqual(['Contacts', 'Offers', 'Analytics', 'Profile', 'Settings']);
		await userEvent.click(within(menu).getByRole('link', { name: 'Settings' }));
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
	});

	it('sidebar starts expanded with labels, collapses to icons, and remembers it', async () => {
		const { unmount } = mount();
		const side = screen.getByRole('navigation', { name: 'Sidebar' });
		expect(within(side).getByText('Pipeline')).toBeInTheDocument();
		await userEvent.click(within(side).getByRole('button', { name: 'Collapse sidebar' }));
		expect(within(side).queryByText('Pipeline')).not.toBeInTheDocument();
		expect(within(side).getByRole('link', { name: 'Pipeline' })).toBeInTheDocument();
		unmount();
		mount();
		const again = screen.getByRole('navigation', { name: 'Sidebar' });
		expect(within(again).queryByText('Pipeline')).not.toBeInTheDocument();
		await userEvent.click(within(again).getByRole('button', { name: 'Expand sidebar' }));
		expect(within(again).getByText('Pipeline')).toBeInTheDocument();
	});

	it('active route has aria-current=page', () => {
		mount('/pipeline');
		const bar = screen.getByRole('navigation', { name: 'Tabs' });
		expect(within(bar).getByRole('link', { name: 'Pipeline' })).toHaveAttribute(
			'aria-current',
			'page',
		);
		const side = screen.getByRole('navigation', { name: 'Sidebar' });
		expect(within(side).getByRole('link', { name: 'Pipeline' })).toHaveAttribute(
			'aria-current',
			'page',
		);
	});
});

const settingsAs = (enabled: boolean) =>
	vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async () => json(200, { theme: 'dark', dol: { enabled } }));

function Where() {
	return <p data-testid="where">{useLocation().pathname}</p>;
}
function Page() {
	const { setEnabled } = useDol();
	return (
		<button type="button" onClick={() => setEnabled(false)}>
			turn off
		</button>
	);
}
const mountRoutes = (path: string) =>
	render(
		<ThemeProvider>
			<MemoryRouter initialEntries={[path]}>
				<AppShell>
					<Where />
					<Routes>
						<Route
							path="/dol"
							element={
								<DolGate>
									<Page />
								</DolGate>
							}
						/>
					</Routes>
				</AppShell>
			</MemoryRouter>
		</ThemeProvider>,
	);

describe('AppShell with DOL off', () => {
	beforeEach(() => localStorage.clear());

	it('has no DOL link in the sidebar or tab bar, and Contacts takes the tab', async () => {
		settingsAs(false);
		mount();
		const bar = screen.getByRole('navigation', { name: 'Tabs' });
		await waitFor(() =>
			expect(within(bar).getByRole('link', { name: 'Contacts' })).toBeInTheDocument(),
		);
		expect(screen.queryByRole('link', { name: 'DOL' })).toBeNull();
	});

	it('stays on /dol while the settings answer is still coming', () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
		mountRoutes('/dol');
		expect(screen.getByTestId('where')).toHaveTextContent('/dol');
		expect(screen.getByRole('button', { name: 'turn off' })).toBeInTheDocument();
	});

	it('redirects /dol to Today once loaded and off', async () => {
		settingsAs(false);
		mountRoutes('/dol');
		await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/));
	});

	it('turning DOL off while on /dol goes to Today and drops the nav item', async () => {
		settingsAs(true);
		mountRoutes('/dol');
		const bar = screen.getByRole('navigation', { name: 'Tabs' });
		await waitFor(() => expect(within(bar).getByRole('link', { name: 'DOL' })).toBeInTheDocument());
		await userEvent.click(screen.getByRole('button', { name: 'turn off' }));
		expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
		expect(screen.queryByRole('link', { name: 'DOL' })).toBeNull();
	});
});
