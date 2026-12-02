import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const manifest = JSON.parse(read('public/manifest.webmanifest'));

describe('installing the app', () => {
	it('the manifest makes a standalone app whose icons all exist', () => {
		expect(manifest).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone' });
		for (const icon of manifest.icons)
			expect(existsSync(join(root, 'public', icon.src))).toBe(true);
		expect(manifest.icons.map((i: { purpose: string }) => i.purpose)).toEqual(
			expect.arrayContaining(['any', 'maskable']),
		);
	});

	it('registers /share as a GET share target with the link in url (Android)', () => {
		expect(manifest.share_target).toEqual({
			action: '/share',
			method: 'GET',
			params: { title: 'title', text: 'text', url: 'url' },
		});
	});

	it('the page carries the iPhone home-screen tags and the manifest', () => {
		const html = read('index.html');
		for (const tag of [
			'<link rel="manifest" href="/manifest.webmanifest" />',
			'<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />',
			'<meta name="apple-mobile-web-app-capable" content="yes" />',
			'<meta name="apple-mobile-web-app-title" content="landfallhq" />',
			'viewport-fit=cover',
		])
			expect(html).toContain(tag);
	});

	it('the status-bar colours match the page backgrounds in both themes', () => {
		const css = read('src/web/styles.css');
		const bg = (block: string) =>
			css.match(new RegExp(`${block} \\{[^}]*--bg: (#[0-9a-f]{6})`, 'i'))?.[1]?.toUpperCase();
		const [light, dark] = [bg(':root'), bg('\\.dark')];
		expect([light, dark]).toEqual(['#F7F8FA', '#0B0F14']);
		for (const file of ['public/theme-init.js', 'src/web/lib/theme.tsx'])
			for (const colour of [light, dark]) expect(read(file)).toContain(`'${colour}'`);
	});
});
