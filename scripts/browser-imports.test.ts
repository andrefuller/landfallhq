import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'src/web');

/**
 * Every module specifier a file loads at run time: static and dynamic imports and re-exports,
 * but not `import type` / `export type`, which the build drops.
 */
function specifiers(code: string): string[] {
	const out: string[] = [];
	const statement = /^\s*(import|export)\s+(?!type\b)[^;]*?\bfrom\s+'([^']+)'/gms;
	for (const m of code.matchAll(statement)) out.push(m[2] as string);
	for (const m of code.matchAll(/^\s*import\s+'([^']+)'/gm)) out.push(m[1] as string);
	for (const m of code.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)) out.push(m[1] as string);
	return out;
}

function resolveLocal(from: string, spec: string): string | null {
	const base = spec.startsWith('@/') ? join(web, spec.slice(2)) : resolve(dirname(from), spec);
	const bare = base.replace(/\.js$/, '');
	for (const p of [
		bare,
		`${bare}.ts`,
		`${bare}.tsx`,
		join(bare, 'index.ts'),
		join(bare, 'index.tsx'),
	])
		if (/\.tsx?$/.test(p) && existsSync(p)) return p;
	return null;
}

/** The chain of files from the entry to the first one that loads zod, or null when none does. */
function chainToZod(entry: string): string[] | null {
	const parent = new Map<string, string | null>([[entry, null]]);
	const queue = [entry];
	while (queue.length > 0) {
		const file = queue.shift() as string;
		for (const spec of specifiers(readFileSync(file, 'utf8'))) {
			if (spec === 'zod' || spec.startsWith('zod/')) {
				const chain = [file];
				for (let p = parent.get(file); p; p = parent.get(p)) chain.unshift(p);
				return chain.map((f) => relative(root, f));
			}
			if (!spec.startsWith('.') && !spec.startsWith('@/')) continue;
			const next = resolveLocal(file, spec);
			if (next && !parent.has(next)) {
				parent.set(next, file);
				queue.push(next);
			}
		}
	}
	return null;
}

describe('the browser bundle', () => {
	// zod is ~25 KB gzipped: the web app takes plain values from the *-values.ts files and only
	// types (import type) from the schema files, which stay the server's.
	it('loads no zod, from any page', () => {
		expect(chainToZod(join(web, 'main.tsx'))).toBeNull();
	});

	it('the check finds zod when a browser file does load it', () => {
		const chain = chainToZod(join(root, 'src/shared/ai.ts'));
		expect(chain).toEqual(['src/shared/ai.ts']);
	});
});
