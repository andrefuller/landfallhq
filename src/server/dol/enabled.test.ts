import { describe, expect, it } from 'vitest';
import { enableDol, tempDb } from '../test/helpers.js';
import { dolOn } from './enabled.js';

describe('dolOn', () => {
	it('is off on a fresh database', () => {
		expect(dolOn(tempDb())).toBe(false);
	});

	it('follows enableDol', () => {
		const db = tempDb();
		enableDol(db);
		expect(dolOn(db)).toBe(true);
		enableDol(db, false);
		expect(dolOn(db)).toBe(false);
	});
});
