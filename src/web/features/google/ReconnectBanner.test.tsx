import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/lib/theme';
import { AppShell } from '../../components/shell/AppShell';
import { mockRoutes } from '../../test-api';
import { googleStatus } from '../mail/fixtures';

// Final review 1: `Reconnect Google` is a banner at the top of every page (approved mockup).

function mount(status: unknown, path = '/') {
	mockRoutes({
		'GET /api/settings': () => ({ theme: 'light' }),
		'GET /api/google/status': () => status,
	});
	return render(
		<ThemeProvider>
			<MemoryRouter initialEntries={[path]}>
				<AppShell>
					<p>page</p>
				</AppShell>
			</MemoryRouter>
		</ThemeProvider>,
	);
}

describe('Reconnect Google banner', () => {
	it('shows on every page when Google needs reconnecting, linking to Settings → Google', async () => {
		mount(googleStatus({ needsReconnect: true }));
		const link = await screen.findByRole('link', { name: 'Reconnect Google' });
		expect(link).toHaveAttribute('href', '/settings/google');
		expect(screen.getByText('Google stopped accepting this connection.')).toBeInTheDocument();
		expect(screen.getByText('page')).toBeInTheDocument();
	});

	it('is absent while the connection works, and when status fails', async () => {
		const ok = mount(googleStatus());
		await vi.waitFor(() =>
			expect(
				(globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.some((c) =>
					String(c[0]).includes('/api/google/status'),
				),
			).toBe(true),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.queryByRole('link', { name: 'Reconnect Google' })).not.toBeInTheDocument();
		ok.unmount();
		mount(new Response('{}', { status: 500 }), '/pipeline');
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.queryByRole('link', { name: 'Reconnect Google' })).not.toBeInTheDocument();
	});

	it('reads the status once, not again when the page changes', async () => {
		mount(googleStatus({ needsReconnect: true }));
		await screen.findByRole('link', { name: 'Reconnect Google' });
		const side = screen.getByRole('navigation', { name: 'Sidebar' });
		await userEvent.click(within(side).getByRole('link', { name: 'Pipeline' }));
		expect(screen.getByRole('link', { name: 'Reconnect Google' })).toBeInTheDocument();
		const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
		expect(calls.filter((c) => String(c[0]) === '/api/google/status')).toHaveLength(1);
	});
});
