import { describe, expect, it } from 'vitest';
import { newSetupCode, sameSetupCode } from './setup-code.js';

describe('setup code', () => {
	it('is two groups of four unambiguous characters, fresh each time', () => {
		const a = newSetupCode();
		expect(a).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
		expect(newSetupCode()).not.toBe(a);
	});

	it('matches regardless of case, dashes and spaces', () => {
		for (const given of ['abcd-2345', 'ABCD2345', ' abcd 2345 '])
			expect(sameSetupCode('ABCD-2345', given)).toBe(true);
	});

	it('refuses a different, empty or longer code', () => {
		for (const given of ['ABCD-2346', '', 'ABCD-23456'])
			expect(sameSetupCode('ABCD-2345', given)).toBe(false);
	});
});
