import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	type Chip,
	chipKey,
	isChip,
	type KindDef,
	loadChips,
	loadFilter,
	pruneChips,
	rowMatches,
	saveFilter,
	suggest,
	textMatches,
	wordPrefix,
} from './chips';

type Job = { status: string; company: string };
const jobs: Job[] = [
	{ status: 'Applied', company: 'Stripe' },
	{ status: 'Saved', company: 'Stripe' },
	{ status: 'Applied', company: 'GitLab' },
];
const kinds: KindDef<Job>[] = [
	{ kind: 'status', kindLabel: 'Status', values: (j) => [{ value: j.status, label: j.status }] },
	{
		kind: 'company',
		kindLabel: 'Company',
		values: (j) => [{ value: j.company, label: j.company }],
	},
];
const chip = (kind: string, value: string): Chip => ({
	kind,
	kindLabel: kind === 'status' ? 'Status' : 'Company',
	value,
	label: value,
});

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

describe('wordPrefix', () => {
	it('matches the start of any word, case-insensitively', () => {
		expect(wordPrefix('Robert Half', 'rob')).toBe(true);
		expect(wordPrefix('Jamie Roberts', 'ROB')).toBe(true);
		expect(wordPrefix('Bob', 'ob')).toBe(false);
		expect(wordPrefix('Bob', '')).toBe(false);
	});

	it('needs every typed word to start some word, in any order', () => {
		expect(wordPrefix('Robert Half', 'rob h')).toBe(true);
		expect(wordPrefix('Robert Half', 'half  rob')).toBe(true);
		expect(wordPrefix('Robert Half', 'rob x')).toBe(false);
		expect(wordPrefix('Robert Half', 'obert h')).toBe(false);
		expect(wordPrefix('Robert Half', ' rob ')).toBe(true);
	});
});

describe('chipKey', () => {
	it('joins kind and value', () => {
		expect(chipKey({ kind: 'status', value: 'Applied' })).toBe('status:Applied');
	});
});

describe('rowMatches', () => {
	it('ORs within a kind and ANDs across kinds', () => {
		const both = [chip('company', 'Stripe'), chip('company', 'GitLab')];
		expect(jobs.filter((j) => rowMatches(j, kinds, both))).toHaveLength(3);
		const applied = [...both, chip('status', 'Applied')];
		expect(jobs.filter((j) => rowMatches(j, kinds, applied))).toEqual([jobs[0], jobs[2]]);
		expect(rowMatches(jobs[0] as Job, kinds, [])).toBe(true);
	});
});

describe('suggest', () => {
	it('counts against the other kinds and omits picked chips', () => {
		const out = suggest(jobs, kinds, [chip('status', 'Applied')], 'st');
		expect(out).toEqual([{ ...chip('company', 'Stripe'), count: 1 }]);
	});

	it('keeps kinds in order, sorts by count then label, and caps at max', () => {
		const rows = Array.from({ length: 12 }, (_, i) => ({
			status: 'Applied',
			company: `Co${String(i).padStart(2, '0')}`,
		}));
		const out = suggest(rows, kinds, [], 'co');
		expect(out).toHaveLength(8);
		expect(out.map((s) => s.label)).toEqual([
			'Co00',
			'Co01',
			'Co02',
			'Co03',
			'Co04',
			'Co05',
			'Co06',
			'Co07',
		]);
		const mixed = suggest(jobs, kinds, [], 's');
		expect(mixed.map((s) => s.kind)).toEqual(['status', 'company']);
		expect(mixed.map((s) => s.label)).toEqual(['Saved', 'Stripe']);
	});

	it('counts a row once when it has the same value twice', () => {
		type Row = { names: string[] };
		const byName: KindDef<Row>[] = [
			{
				kind: 'person',
				kindLabel: 'Person',
				values: (r) => r.names.map((n) => ({ value: n, label: n })),
			},
		];
		const out = suggest([{ names: ['Ann', 'Ann'] }, { names: ['Ann'] }], byName, [], 'an');
		expect(out).toEqual([
			{ kind: 'person', kindLabel: 'Person', value: 'Ann', label: 'Ann', count: 2 },
		]);
	});

	it('lists and matches each value of a kind with several values', () => {
		type Row = { id: number; names: string[] };
		const byName: KindDef<Row>[] = [
			{
				kind: 'person',
				kindLabel: 'Person',
				values: (r) => r.names.map((n) => ({ value: n, label: n })),
			},
		];
		const rows = [
			{ id: 1, names: ['Ann Lee', 'Bob Ash'] },
			{ id: 2, names: ['Bob Ash'] },
		];
		expect(suggest(rows, byName, [], 'a').map((s) => [s.label, s.count])).toEqual([
			['Bob Ash', 2],
			['Ann Lee', 1],
		]);
		const ann = { kind: 'person', kindLabel: 'Person', value: 'Ann Lee', label: 'Ann Lee' };
		expect(rows.filter((r) => rowMatches(r, byName, [ann])).map((r) => r.id)).toEqual([1]);
	});

	it('puts a higher count before an earlier label', () => {
		const rows: Job[] = [
			{ status: 'Applied', company: 'Zeta Labs' },
			{ status: 'Applied', company: 'Zeta Labs' },
			{ status: 'Applied', company: 'Alpha Labs' },
		];
		expect(suggest(rows, kinds, [], 'labs').map((s) => [s.label, s.count])).toEqual([
			['Zeta Labs', 2],
			['Alpha Labs', 1],
		]);
	});

	it('drops zero-count suggestions', () => {
		expect(suggest(jobs, kinds, [chip('company', 'GitLab')], 'saved')).toEqual([]);
	});
});

describe('textMatches', () => {
	it('matches substrings in any field; blank matches all', () => {
		expect(textMatches(['Staff Engineer', null], 'eng')).toBe(true);
		expect(textMatches(['Staff Engineer', null], 'zzz')).toBe(false);
		expect(textMatches(['Staff Engineer', null], '  ')).toBe(true);
	});
});

describe('pruneChips', () => {
	it('drops chips whose key is not available', () => {
		const a = chip('company', 'Stripe');
		const b = chip('company', 'Gone');
		expect(pruneChips([a, b], new Set([chipKey(a)]))).toEqual([a]);
	});
});

describe('loadFilter / saveFilter', () => {
	it('round-trips', () => {
		saveFilter('x', { a: 1 });
		expect(loadFilter('x', null)).toEqual({ a: 1 });
		expect(localStorage.getItem('landfallhq.filters.x')).toBe('{"a":1}');
	});

	it('falls back when getItem throws or JSON is invalid', () => {
		localStorage.setItem('landfallhq.filters.x', '{nope');
		expect(loadFilter('x', 'fb')).toBe('fb');
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('denied');
		});
		expect(loadFilter('x', 'fb')).toBe('fb');
	});

	it('does not throw when setItem throws', () => {
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('full');
		});
		expect(() => saveFilter('x', 1)).not.toThrow();
	});
});

describe('loadFilter with a check / loadChips', () => {
	it('falls back when the stored value fails the check', () => {
		saveFilter('x', 'text');
		const isNumber = (v: unknown): v is number => typeof v === 'number';
		expect(loadFilter('x', 0, isNumber)).toBe(0);
		saveFilter('x', 7);
		expect(loadFilter('x', 0, isNumber)).toBe(7);
	});

	it('keeps only well-formed chips, and starts empty on any other shape', () => {
		const good = chip('company', 'Stripe');
		saveFilter('x', { chips: [good, null, { kind: 'a' }], scope: 'all' });
		expect(loadChips('x')).toEqual({
			chips: [good],
			saved: expect.objectContaining({ scope: 'all' }),
		});
		for (const bad of ['x', 3, null, [good], { chips: 'x' }]) {
			saveFilter('x', bad);
			expect(loadChips('x')).toEqual({ chips: [], saved: expect.any(Object) });
		}
		localStorage.clear();
		expect(loadChips('x')).toEqual({ chips: [], saved: {} });
	});
});

describe('isChip', () => {
	it('accepts a chip and rejects anything else', () => {
		expect(isChip({ kind: 'a', kindLabel: 'A', value: 'v', label: 'V' })).toBe(true);
		expect(isChip({ kind: 'a', value: 'v', label: 'V' })).toBe(false);
		expect(isChip({ kind: 'a', kindLabel: 'A', value: 1, label: 'V' })).toBe(false);
		expect(isChip(null)).toBe(false);
		expect(isChip('chip')).toBe(false);
	});
});
