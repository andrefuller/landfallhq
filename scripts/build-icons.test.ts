import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildIcons } from './build-icons.js';

const pngSize = (file: string) => {
	const b = readFileSync(file);
	return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
};

describe('buildIcons', () => {
	it('renders all icons at the right sizes', async () => {
		const out = join(tmpdir(), `lfq-icons-${randomUUID()}`);
		const files = await buildIcons(out);
		const expected: Record<string, number> = {
			'favicon-16.png': 16,
			'favicon-32.png': 32,
			'favicon-48.png': 48,
			'apple-touch-icon.png': 180,
			'icon-192.png': 192,
			'icon-512.png': 512,
			'icon-maskable-512.png': 512,
		};
		for (const [name, size] of Object.entries(expected)) {
			const s = pngSize(join(out, name));
			expect(s.w, name).toBe(size);
			expect(s.h, name).toBe(size);
			expect(s.bytes, name).toBeGreaterThan(200);
		}
		expect(files.map((f) => f.split('/').pop())).toEqual(
			expect.arrayContaining([
				'favicon.svg',
				'icon-mono.svg',
				'favicon.ico',
				...Object.keys(expected),
			]),
		);
		// iOS turns transparency black: the home-screen icons have no alpha channel.
		expect(readFileSync(join(out, 'apple-touch-icon.png'))[25]).toBe(2);
		// favicon.ico holds the 16, 32 and 48 px favicons.
		const icoFile = readFileSync(join(out, 'favicon.ico'));
		expect(icoFile.readUInt16LE(4)).toBe(3);
		expect([icoFile[6], icoFile[22], icoFile[38]]).toEqual([16, 32, 48]);
	}, 30_000);
});
