import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AI_DEFAULTS, DEFAULT_OLLAMA_URL } from '../../shared/ai';

// A stub AI section that always reports unsaved changes, to test the side-menu guard alone.
vi.mock('../features/settings/ai/AiSettings', async () => {
	const { useEffect } = await import('react');
	return {
		AiSettings: ({ onDirtyChange }: { onDirtyChange?: (d: boolean) => void }) => {
			useEffect(() => onDirtyChange?.(true), [onDirtyChange]);
			return <h2>AI</h2>;
		},
	};
});

import { ThemeProvider } from '../lib/theme';
import { mockRoutes } from '../test-api';
import { Settings } from './Settings';

function setup(path: string) {
	mockRoutes({
		'GET /api/statuses': () => ({ statuses: [] }),
		'GET /api/settings': () => ({
			theme: 'dark',
			pipeline: { startStatusId: null },
			dol: {
				required: 3,
				timeZone: 'America/New_York',
				idKind: 'none',
			},
			ai: { tasks: AI_DEFAULTS, ollamaBaseUrl: DEFAULT_OLLAMA_URL },
		}),
		'GET /api/settings/secrets': () => ({ secrets: [] }),
	});
	render(
		<ThemeProvider>
			<MemoryRouter initialEntries={[path]}>
				<Routes>
					<Route path="/settings/:section?" element={<Settings />} />
				</Routes>
			</MemoryRouter>
		</ThemeProvider>,
	);
}

describe('Settings: side-menu guard', () => {
	it('keeps you on AI when the discard prompt is cancelled', async () => {
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
		setup('/settings/ai');
		await userEvent.click(await screen.findByRole('link', { name: 'DOL' }));
		expect(confirm).toHaveBeenCalledWith('Discard unsaved AI changes?');
		expect(screen.getByRole('heading', { name: 'AI' })).toBeInTheDocument();
	});

	it('leaves AI when the discard prompt is accepted', async () => {
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
		setup('/settings/ai');
		await userEvent.click(await screen.findByRole('link', { name: 'DOL' }));
		expect(confirm).toHaveBeenCalledWith('Discard unsaved AI changes?');
		expect(await screen.findByRole('region', { name: 'DOL' })).toBeInTheDocument();
	});
});
