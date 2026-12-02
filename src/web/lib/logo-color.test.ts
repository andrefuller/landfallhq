import { describe, expect, it } from 'vitest';
import { dominantColor } from './logo-color';

type Px = [number, number, number, number];
/** n copies of each pixel, flattened like ImageData.data. */
const pixels = (...runs: [Px, number][]) =>
	new Uint8ClampedArray(runs.flatMap(([px, n]) => Array.from({ length: n }, () => px).flat()));

describe('dominantColor', () => {
	it('returns the most common bucket as lowercase #rrggbb', () => {
		expect(dominantColor(pixels([[122, 0, 93, 255], 60], [[0, 120, 200, 255], 40]))).toBe(
			'#7a005d',
		);
	});

	it('averages the pixels in the winning bucket', () => {
		expect(dominantColor(pixels([[120, 0, 90, 255], 50], [[124, 2, 94, 255], 50]))).toBe('#7a015c');
	});

	it('skips transparent, grey, near-black and near-white pixels', () => {
		const data = pixels(
			[[255, 0, 0, 100], 500], // see-through
			[[128, 128, 128, 255], 500], // grey
			[[30, 0, 10, 255], 500], // near black
			[[240, 230, 235, 255], 500], // near white
			[[0, 120, 200, 255], 100],
		);
		expect(dominantColor(data)).toBe('#0078c8');
	});

	it("is '' when nothing is usable", () => {
		expect(dominantColor(pixels([[0, 0, 0, 255], 100], [[255, 255, 255, 255], 100]))).toBe('');
		expect(dominantColor(new Uint8ClampedArray())).toBe('');
	});

	it("is '' when the top color covers under 3% of the visible pixels", () => {
		expect(dominantColor(pixels([[0, 0, 0, 255], 98], [[0, 120, 200, 255], 2]))).toBe('');
		expect(dominantColor(pixels([[0, 0, 0, 255], 96], [[0, 120, 200, 255], 4]))).toBe('#0078c8');
	});
});
