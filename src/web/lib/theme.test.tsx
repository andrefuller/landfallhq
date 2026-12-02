import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useServerTheme, useTheme } from './theme';

function Probe() {
	const { theme, resolved, setTheme } = useTheme();
	return (
		<div>
			<span data-testid="t">{`${theme}/${resolved}`}</span>
			<button type="button" onClick={() => setTheme('light')}>
				light
			</button>
			<button type="button" onClick={() => setTheme('system')}>
				system
			</button>
		</div>
	);
}

function Synced() {
	useServerTheme();
	return <Probe />;
}

const mount = () =>
	render(
		<ThemeProvider>
			<Probe />
		</ThemeProvider>,
	);

describe('theme', () => {
	it('defaults to dark', () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
		mount();
		expect(document.documentElement).toHaveClass('dark');
		expect(screen.getByTestId('t')).toHaveTextContent('dark/dark');
	});

	it('renders, in dark, when browser storage is blocked', () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('SecurityError');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('SecurityError');
		});
		mount();
		expect(screen.getByTestId('t')).toHaveTextContent('dark/dark');
		act(() => screen.getByText('light').click());
		expect(screen.getByTestId('t')).toHaveTextContent('light/light');
	});

	it('a stored value that is not a theme falls back to dark', () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
		localStorage.setItem('lf_theme', 'bogus');
		mount();
		expect(screen.getByTestId('t')).toHaveTextContent('dark/dark');
	});

	it('setTheme(light) removes the dark class and saves it', () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
		mount();
		act(() => screen.getByText('light').click());
		expect(document.documentElement).not.toHaveClass('dark');
		expect(localStorage.getItem('lf_theme')).toBe('light');
		expect(fetch).toHaveBeenCalledWith('/api/settings', expect.objectContaining({ method: 'PUT' }));
	});

	it('keeps the status-bar colour (theme-color) in step with the theme', () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
		const meta = document.createElement('meta');
		meta.name = 'theme-color';
		document.head.append(meta);
		mount();
		expect(meta.content).toBe('#0B0F14');
		act(() => screen.getByText('light').click());
		expect(meta.content).toBe('#F7F8FA');
		meta.remove();
	});

	it('system follows prefers-color-scheme', () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
		vi.spyOn(window, 'matchMedia').mockImplementation(
			(q) =>
				({
					matches: q.includes('light'),
					media: q,
					addEventListener() {},
					removeEventListener() {},
				}) as unknown as MediaQueryList,
		);
		mount();
		act(() => screen.getByText('system').click());
		expect(screen.getByTestId('t')).toHaveTextContent('system/light');
	});

	it('adopts the theme saved on the server without writing it back', async () => {
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async () => new Response(JSON.stringify({ theme: 'light' })));
		render(
			<ThemeProvider>
				<Synced />
			</ThemeProvider>,
		);
		// The text changes on render; the class follows in an effect, so wait for both (a busy
		// machine can run this check in between).
		await vi.waitFor(() => {
			expect(screen.getByTestId('t')).toHaveTextContent('light/light');
			expect(document.documentElement).not.toHaveClass('dark');
		});
		expect(localStorage.getItem('lf_theme')).toBe('light');
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith('/api/settings', expect.objectContaining({ method: 'GET' }));
	});
});
