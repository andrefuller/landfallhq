import { describe, expect, it } from 'vitest';
import { aiTaskSetting } from './ai.js';
import { badTaskField } from './ai-values.js';

/** What the server's schema says: null when it takes it, else the first refused field. */
const server = (s: unknown) => {
	const r = aiTaskSetting.safeParse(s);
	return r.success ? null : ((r.error.issues[0]?.path[0] as string | undefined) ?? 'setting');
};

describe('badTaskField', () => {
	const ok = { provider: 'anthropic', model: 'claude-sonnet-5-5', temperature: 0.3 };
	const cases: unknown[] = [
		ok,
		{ ...ok, extra: 1 },
		{ ...ok, provider: 'gemini' },
		{ ...ok, provider: undefined },
		{ ...ok, model: '' },
		{ ...ok, model: 'x'.repeat(100) },
		{ ...ok, model: 'x'.repeat(101) },
		{ ...ok, model: 7 },
		{ ...ok, temperature: -0.01 },
		{ ...ok, temperature: 0 },
		{ ...ok, temperature: 1 },
		{ ...ok, temperature: 1.01 },
		{ ...ok, temperature: Number.NaN },
		{ ...ok, temperature: '0.3' },
		{ provider: 'nope', model: '', temperature: 9 },
		{ model: '', temperature: 9 },
		{},
		null,
		'anthropic',
		[],
	];
	it.each(cases.map((c) => [JSON.stringify(c) ?? String(c), c]))(
		'agrees with the server on %s',
		(_, c) => {
			expect(badTaskField(c)).toBe(server(c));
		},
	);
});
