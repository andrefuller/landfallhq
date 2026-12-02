import { describe, expect, it } from 'vitest';
import { isoDate } from './api.js';

describe('isoDate', () => {
	it('rejects impossible dates and accepts leap day', () => {
		expect(isoDate.safeParse('2027-02-30').success).toBe(false);
		expect(isoDate.safeParse('2026-04-31').success).toBe(false);
		expect(isoDate.safeParse('2028-02-29').success).toBe(true);
	});
});
