import { describe, expect, it } from 'vitest';
import { selectCls } from './form';

// Every web component's source, read as text (tests and form.tsx, which defines selectCls, left out).
const sources = import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx', '!./form.tsx'], {
	query: '?raw',
	import: 'default',
	eager: true,
});

describe('selectCls', () => {
	it('uses 16px text everywhere, so iOS does not zoom on focus', () => {
		expect(selectCls).toMatch(/(^| )text-body( |$)/);
		expect(selectCls).not.toMatch(/(^| )md:text-/);
	});

	it('may shrink below its longest option, so a long one never widens a form or dialog', () => {
		expect(selectCls).toMatch(/(^| )min-w-0( |$)/);
		expect(selectCls).toMatch(/(^| )max-w-full( |$)/);
	});

	it('is the only select class in the app (no local 14px copies)', () => {
		expect(Object.keys(sources).length).toBeGreaterThan(50);
		const offenders: string[] = [];
		for (const [file, src] of Object.entries(sources)) {
			if (/const selectCls\s*=/.test(src)) offenders.push(`${file}: local selectCls`);
			for (const m of src.matchAll(/<select\b[^>]*?className=("[^"]*"|\{[^}]*\})/gs)) {
				const cls = m[1] ?? '';
				if (!cls.includes('selectCls') && !/\btext-body\b/.test(cls))
					offenders.push(`${file}: ${cls}`);
			}
		}
		expect(offenders).toEqual([]);
	});
});
