import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appVersion } from './version.js';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

describe('appVersion', () => {
	it('reads the version from package.json and the commit from LANDFALL_COMMIT', () => {
		expect(appVersion({ LANDFALL_COMMIT: 'a6e23e2' })).toEqual({ version, commit: 'a6e23e2' });
		expect(appVersion({ LANDFALL_COMMIT: 'a6e23e2-dirty' }).commit).toBe('a6e23e2-dirty');
	});

	it('has no commit outside Docker, or when the value is not a SHA', () => {
		expect(appVersion({}).commit).toBeNull();
		expect(appVersion({ LANDFALL_COMMIT: '' }).commit).toBeNull();
		expect(appVersion({ LANDFALL_COMMIT: '<script>' }).commit).toBeNull();
		expect(appVersion({ LANDFALL_COMMIT: 'abc' }).commit).toBeNull();
	});
});
