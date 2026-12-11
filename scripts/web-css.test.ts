import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'tailwindcss';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The web app's real stylesheet, built by Tailwind the way the app build does, for the classes
 * its components use. Web tests run with CSS turned off, so a class with no CSS behind it (say, a
 * slide whose package was never imported) passes them; this checks the CSS itself.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ui = join(root, 'src/web/components/ui');

/** A package's stylesheet: its `style` export, else its index.css. */
function packageCss(id: string) {
	const dir = join(root, 'node_modules', id);
	const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	const dot = pkg.exports?.['.'];
	const file = (typeof dot === 'object' && (dot.style ?? dot.default)) || pkg.style || 'index.css';
	return join(dir, file);
}

async function loadStylesheet(id: string, base: string) {
	const path = id.startsWith('.') ? resolve(base, id) : packageCss(id);
	return { path, base: dirname(path), content: readFileSync(path, 'utf8') };
}

/** Every class token written in a component file's strings. */
const tokens = (file: string) =>
	[...readFileSync(file, 'utf8').matchAll(/['"`]([^'"`]*)['"`]/g)].flatMap((m) =>
		(m[1] as string).split(/\s+/).filter(Boolean),
	);

/** The CSS Tailwind writes for these classes, with the app's styles.css as the entry. */
async function build(classes: string[]) {
	const entry = join(root, 'src/web/styles.css');
	const compiler = await compile(readFileSync(entry, 'utf8'), {
		base: dirname(entry),
		loadStylesheet,
	});
	return compiler.build(classes);
}

/** The body of the rule for one class (its selector escaped as Tailwind writes it). */
function rule(css: string, cls: string) {
	const escaped = cls.replace(/[[\]=:.%/]/g, (c) => `\\${c}`);
	const at = css.indexOf(`.${escaped}`);
	if (at < 0) return null;
	const open = css.indexOf('{', at);
	// The class's own block, and anything nested in it (a data-[state] selector nests one level).
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		if (css[i] === '{') depth++;
		else if (css[i] === '}' && --depth === 0) return css.slice(open, i + 1);
	}
	return null;
}

const ANIMATED =
	/^(?:[\w-]+:|data-\[[^\]]+\]:)*(?:animate-(?:in|out)|fade-(?:in|out)|zoom-(?:in|out)|slide-(?:in|out)-)/;

describe('the side panel (Sheet) slides, in real CSS', () => {
	const sheet = tokens(join(ui, 'sheet.tsx'));
	let css = '';
	beforeAll(async () => {
		css = await build(sheet);
	}, 30_000);

	it('defines the enter and exit keyframes its animations run', () => {
		expect(css).toMatch(/@keyframes enter\s*\{/);
		expect(css).toMatch(/@keyframes exit\s*\{/);
	});

	it('runs enter as it opens and exit as it closes', () => {
		expect(rule(css, 'data-[state=open]:animate-in')).toMatch(/animation:\s*enter\b/);
		expect(rule(css, 'data-[state=closed]:animate-out')).toMatch(/animation:\s*exit\b/);
	});

	it('starts off the right edge and leaves by it', () => {
		expect(rule(css, 'data-[state=open]:slide-in-from-right')).toMatch(
			/--tw-enter-translate-x:\s*100%/,
		);
		expect(rule(css, 'data-[state=closed]:slide-out-to-right')).toMatch(
			/--tw-exit-translate-x:\s*100%/,
		);
	});

	it('slides in over 200 ms and out over 150 ms, easing out', () => {
		// The slide takes its length and curve from the duration and ease classes' variables.
		expect(rule(css, 'data-[state=open]:animate-in')).toMatch(/var\(--tw-duration\b/);
		expect(rule(css, 'data-[state=open]:animate-in')).toMatch(/var\(--tw-ease\b/);
		expect(rule(css, 'data-[state=open]:duration-200')).toMatch(/--tw-duration:\s*200ms/);
		expect(rule(css, 'data-[state=closed]:duration-150')).toMatch(/--tw-duration:\s*150ms/);
		expect(rule(css, 'ease-out')).toMatch(/--tw-ease:/);
	});

	it('fades its backdrop in and out', () => {
		expect(rule(css, 'data-[state=open]:fade-in-0')).toMatch(/--tw-enter-opacity:\s*0/);
		expect(rule(css, 'data-[state=closed]:fade-out-0')).toMatch(/--tw-exit-opacity:\s*0/);
	});
});

describe('Reduce Motion', () => {
	it('turns the panels, dialogs and menus animations off', async () => {
		const css = await build([]);
		const at = css.indexOf('@media (prefers-reduced-motion: reduce)');
		expect(at).toBeGreaterThanOrEqual(0);
		const block = css.slice(at, css.indexOf('}', css.indexOf('animation', at)) + 1);
		expect(block).toContain('[data-slot$="-content"]');
		expect(block).toContain('[data-slot$="-overlay"]');
		expect(block).toMatch(/animation:\s*none/);
		// At the top level (inside no @layer), so it beats the animate-in utilities without !important.
		const before = css.slice(0, at);
		expect(before.split('{').length - before.split('}').length).toBe(0);
	}, 30_000);
});

/** The CSS before `at`: how many blocks are still open there (0: at the top level, in no layer). */
const depthAt = (css: string, at: number) => {
	const before = css.slice(0, at);
	return before.split('{').length - before.split('}').length;
};

describe("the page keeps its scrollbar's room", () => {
	let css = '';
	beforeAll(async () => {
		css = await build([]);
	}, 30_000);

	it('always, so pages that scroll and ones that do not are the same width', () => {
		const at = css.search(/(^|\n)html\s*\{[^}]*scrollbar-gutter:\s*stable/);
		expect(at).toBeGreaterThanOrEqual(0);
		expect(depthAt(css, at + 1)).toBe(0);
	});

	it("drops the scroll lock's make-up margin, so opening a panel does not shift the page", () => {
		const at = css.search(
			/html body\[data-scroll-locked\]\s*\{[^}]*margin-right:\s*0\s*!important/,
		);
		expect(at).toBeGreaterThanOrEqual(0);
		// In no layer, like the lock's own rule, so it wins on specificity: html body[attr] beats
		// body[attr].
		expect(depthAt(css, at)).toBe(0);
	});
});

describe("a requirement's evidence keeps its bullets", () => {
	let css = '';
	beforeAll(async () => {
		css = await build(['list-disc', 'line-clamp-3']);
	}, 30_000);

	it('list-disc draws a disc', () => {
		expect(rule(css, 'list-disc')).toMatch(/list-style-type:\s*disc/);
	});

	it('line-clamp swaps the display (so it goes on the text, never on the list item)', () => {
		// An <li> needs display: list-item for its bullet; -webkit-box replaces it.
		expect(rule(css, 'line-clamp-3')).toMatch(/display:\s*-webkit-box/);
	});
});

describe('every animation class in the UI components has CSS behind it', () => {
	const files = readdirSync(ui)
		.filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
		.map((f) => join(ui, f));
	const animated = [...new Set(files.flatMap(tokens).filter((t) => ANIMATED.test(t)))];

	it('finds the components that animate', () => {
		expect(existsSync(join(ui, 'sheet.tsx'))).toBe(true);
		expect(animated).toContain('data-[state=open]:slide-in-from-right');
	});

	it('writes a rule for each one', async () => {
		const css = await build(animated);
		const missing = animated.filter((cls) => rule(css, cls) === null);
		expect(missing).toEqual([]);
	}, 30_000);
});
