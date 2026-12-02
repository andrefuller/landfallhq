import { render, screen } from '@testing-library/react';
import { lazy, Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { reloadForNewVersion } from '@/lib/new-version';
import { PageError } from './page-error';

/** A page whose code is gone: its import fails, as an old tab's does after a rebuild. */
const Gone = lazy(() => Promise.reject(new Error('Failed to fetch dynamically imported module')));

const mount = () =>
	render(
		<PageError>
			<Suspense fallback={<p>Loading…</p>}>
				<Gone />
			</Suspense>
		</PageError>,
	);

describe('PageError', () => {
	it('shows Loading… while the reload for the new build runs', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		reloadForNewVersion(Date.now(), () => {});
		mount();
		// The failed import settles first; then the boundary keeps saying Loading….
		await vi.waitFor(() => expect(screen.getByText('Loading…')).toBeInTheDocument());
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('with no reload pending, says the page could not load and offers Try again', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		mount();
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this page.");
		expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
	});
});
