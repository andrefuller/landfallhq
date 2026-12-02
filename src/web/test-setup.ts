import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetNewVersion } from './lib/new-version';
import { resetSettingsCache } from './lib/settings';

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.restoreAllMocks();
	resetSettingsCache();
	resetNewVersion();
});

// jsdom lacks matchMedia; default to a dark, motion-friendly device.
Object.defineProperty(window, 'matchMedia', {
	writable: true,
	value: (query: string) => ({
		matches: query.includes('dark'),
		media: query,
		addEventListener: () => {},
		removeEventListener: () => {},
	}),
});

// jsdom lacks scrollIntoView; tests spy on it to see where "Show next" went.
Element.prototype.scrollIntoView = function scrollIntoView() {};
