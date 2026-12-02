import { describe, expect, it } from 'vitest';
import { findIconLinks, pageText } from './html';

describe('pageText', () => {
	it('drops scripts, splits blocks, decodes entities', () => {
		expect(pageText('<script>x</script><p>Hi&amp;bye</p><div>Two</div>')).toBe('Hi&bye\nTwo');
	});

	it('caps at 60000 chars', () => {
		expect(pageText(`<p>${'a'.repeat(70000)}</p>`).length).toBe(60000);
	});
});

describe('findIconLinks', () => {
	it('orders apple-touch-icon, icon, og:image, favicon.ico', () => {
		const html = `<head>
			<link rel="icon" href="/f.png">
			<link rel="apple-touch-icon" href="a.png">
			<meta property="og:image" content="https://cdn.x/og.jpg">
		</head>`;
		expect(findIconLinks(html, 'https://x.com/jobs/1')).toEqual([
			'https://x.com/jobs/a.png',
			'https://x.com/f.png',
			'https://cdn.x/og.jpg',
			'https://x.com/favicon.ico',
		]);
	});

	it('dedupes', () => {
		const html = '<link rel="shortcut icon" href="/favicon.ico">';
		expect(findIconLinks(html, 'https://x.com/')).toEqual(['https://x.com/favicon.ico']);
	});
});

describe('hostile pages', () => {
	const fast = (fn: () => unknown) => {
		const t = performance.now();
		fn();
		expect(performance.now() - t).toBeLessThan(1000);
	};
	it('pageText stays fast on many open brackets', () => {
		fast(() => pageText('<'.repeat(2_000_000)));
	});
	it('pageText stays fast on unclosed scripts', () => {
		fast(() => pageText('<script '.repeat(300_000)));
	});
	it('findIconLinks stays fast on unclosed links', () => {
		fast(() => findIconLinks('<link '.repeat(300_000), 'https://x.test/'));
	});
	it('drops the rest of the page after an unclosed script or comment', () => {
		expect(pageText('<p>a</p><script>b<p>c</p>')).toBe('a');
		expect(pageText('<p>a</p><!-- b<p>c</p>')).toBe('a');
	});
	it('ignores icon links after </head>', () => {
		const out = findIconLinks(
			'<head><link rel="icon" href="/a.png"></head><body><link rel="icon" href="/b.png">',
			'https://x.test/',
		);
		expect(out).toContain('https://x.test/a.png');
		expect(out).not.toContain('https://x.test/b.png');
	});
});
