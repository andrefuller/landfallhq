import { describe, expect, it } from 'vitest';
import { contrastOnWhite, HEX, readableAccent } from './color.js';

describe('readableAccent', () => {
	it('darkens a light color until it reads at 4.5:1 on white', () => {
		const out = readableAccent('#ffd400');
		expect(out).toMatch(HEX);
		expect(out).not.toBe('#ffd400');
		expect(contrastOnWhite(out ?? '')).toBeGreaterThanOrEqual(4.5);
		// Only as far as needed: one step lighter would not read.
		const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt((out ?? '').slice(i, i + 2), 16) / 0.92);
		const lighter = `#${[r, g, b]
			.map((c) =>
				Math.round(c ?? 0)
					.toString(16)
					.padStart(2, '0'),
			)
			.join('')}`;
		expect(contrastOnWhite(lighter)).toBeLessThan(4.5);
	});

	it('keeps a color that already reads, and lowercases it', () => {
		expect(readableAccent('#7a005d')).toBe('#7a005d');
		expect(readableAccent('#7A005D')).toBe('#7a005d');
	});

	it('is null for anything but #rrggbb', () => {
		for (const bad of ['', 'red', '#fff', '#7a005', '7a005d', '#7a005dd'])
			expect(readableAccent(bad)).toBeNull();
	});

	it('measures contrast on white', () => {
		expect(contrastOnWhite('#000000')).toBeCloseTo(21);
		expect(contrastOnWhite('#ffffff')).toBeCloseTo(1);
	});
});
