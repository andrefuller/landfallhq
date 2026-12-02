import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import type { Theme } from '../../shared/api';
import { api } from './api';
import { getSettings } from './settings';

type ThemeState = {
	theme: Theme;
	resolved: 'dark' | 'light';
	setTheme(t: Theme): void;
	/** Apply locally without saving (the value came from the server). */
	adopt(t: Theme): void;
};

const ThemeContext = createContext<ThemeState | null>(null);
const KEY = 'lf_theme';

const resolve = (t: Theme) =>
	t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;

// Browser storage can be blocked (Safari); the theme then starts dark and follows the server.
const readTheme = (): Theme => {
	try {
		const t = localStorage.getItem(KEY);
		if (t === 'light' || t === 'dark' || t === 'system') return t;
	} catch {}
	return 'dark';
};
const saveTheme = (t: Theme) => {
	try {
		localStorage.setItem(KEY, t);
	} catch {}
};

export function ThemeProvider({ children }: { children: ReactNode }) {
	const [theme, setThemeState] = useState<Theme>(readTheme);
	const resolved = resolve(theme);

	useEffect(() => {
		document.documentElement.classList.toggle('dark', resolved === 'dark');
		// The phone's status bar and Safari's toolbar follow the page colour (--bg in styles.css).
		document
			.querySelector('meta[name="theme-color"]')
			?.setAttribute('content', resolved === 'dark' ? '#0B0F14' : '#F7F8FA');
	}, [resolved]);

	const adopt = (t: Theme) => {
		saveTheme(t);
		setThemeState(t);
	};
	const setTheme = (t: Theme) => {
		adopt(t);
		api.send('PUT', '/api/settings', { theme: t }).catch(() => {}); // local choice still applies offline
	};

	return <ThemeContext value={{ theme, resolved, setTheme, adopt }}>{children}</ThemeContext>;
}

export function useTheme() {
	const ctx = useContext(ThemeContext);
	if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
	return ctx;
}

/** Once signed in, follow the theme saved on the server (e.g. chosen on another device). */
export function useServerTheme() {
	const { adopt } = useTheme();
	// biome-ignore lint/correctness/useExhaustiveDependencies: run once per sign-in
	useEffect(() => {
		getSettings().then(
			(s) => adopt(s.theme),
			() => {},
		);
	}, []);
}
