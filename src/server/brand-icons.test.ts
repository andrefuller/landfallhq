import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** A PNG's width, height and colour type (2 = RGB, no alpha; 6 = RGBA), from its IHDR chunk. */
const png = (name: string) => {
	const b = readFileSync(new URL(`../../public/icons/${name}`, import.meta.url));
	expect(b.subarray(1, 4).toString()).toBe('PNG');
	return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), type: b[25] };
};

describe('the app icon set (planted l)', () => {
	it('has every size the head tags and manifest name, square', () => {
		for (const [name, size] of [
			['favicon-16.png', 16],
			['favicon-32.png', 32],
			['favicon-48.png', 48],
			['apple-touch-icon.png', 180],
			['icon-192.png', 192],
			['icon-512.png', 512],
			['icon-maskable-512.png', 512],
		] as const)
			expect(png(name), name).toMatchObject({ w: size, h: size });
	});

	it('the iOS icon is fully opaque: iOS turns transparency black', () => {
		expect(png('apple-touch-icon.png').type).toBe(2);
	});

	it('the SVG icons are the planted l small cut: the favicon tile and the one-colour glyph', () => {
		const read = (n: string) =>
			readFileSync(new URL(`../../public/icons/${n}`, import.meta.url), 'utf8');
		const flag = 'M78.70 31h89.25l-29.75 29.75 29.75 29.75H78.70z'; // the small cut's flag
		expect(read('favicon.svg')).toContain(flag);
		expect(read('icon-mono.svg')).toContain(flag);
		expect(
			readFileSync(new URL('../../public/icons/favicon.ico', import.meta.url)).readUInt16LE(4),
		).toBe(3);
	});
});
