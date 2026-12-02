import { describe, expect, it } from 'vitest';
import { compact, monthName } from './format';

describe('format', () => {
	it('compacts counts', () => {
		expect(compact(8)).toBe('8');
		expect(compact(999)).toBe('999');
		expect(compact(1234)).toBe('1.2k');
		expect(compact(24417)).toBe('24.4k');
		expect(compact(1_250_000)).toBe('1.3M');
	});
	it('names the month', () => {
		expect(monthName('2026-11')).toBe('November');
	});
});
