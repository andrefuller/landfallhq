import { describe, expect, it } from 'vitest';
import type { FactRow, ImportItem } from '../../../shared/api';
import { defaultPlace, groupNew, newRoleAt, postedItems } from './import-groups';

const row = (over: Partial<FactRow>): FactRow => ({
	id: 1,
	onlyWhenRelevant: false,
	kind: 'role',
	parentId: null,
	source: 'manual',
	handMade: false,
	createdAt: 0,
	updatedAt: 0,
	company: null,
	title: null,
	text: null,
	startYear: null,
	startMonth: null,
	endYear: null,
	endMonth: null,
	isCurrent: null,
	groupLabel: null,
	location: null,
	base: false,
	basePosition: null,
	...over,
});
const item = (over: Partial<ImportItem> & Pick<ImportItem, 'key' | 'status'>): ImportItem => ({
	parentKey: null,
	draft: { kind: 'skill', text: 'Go' },
	existing: null,
	conflicts: [],
	defaultChoice: 'incoming',
	...over,
});

const acme = row({ id: 7, company: 'Acme', title: 'Dev' });
const items: ImportItem[] = [
	item({ key: 's1', status: 'new', draft: { kind: 'skill', text: 'Go' } }),
	item({ key: 'rA', status: 'same', draft: { kind: 'role', company: 'Acme' }, existing: acme }),
	item({ key: 'bA', status: 'new', parentKey: 'rA', draft: { kind: 'bullet', text: 'A' } }),
	item({ key: 'rB', status: 'new', draft: { kind: 'role', company: 'Beta', title: 'EM' } }),
	item({ key: 'rC', status: 'new', draft: { kind: 'role', company: 'Gamma' } }),
	item({ key: 'bB', status: 'new', parentKey: 'rB', draft: { kind: 'bullet', text: 'B' } }),
	item({ key: 'old', status: 'kept', draft: { kind: 'skill', text: 'Old' } }),
];

describe('import groups', () => {
	it('places bullets under the matched profile role, else the import role', () => {
		expect(defaultPlace(items, items[2] as ImportItem)).toBe('id:7');
		expect(defaultPlace(items, items[5] as ImportItem)).toBe('k:rB');
	});

	it('finds only roles new in this import', () => {
		expect(newRoleAt(items, 'k:rB')?.key).toBe('rB');
		expect(newRoleAt(items, 'k:rA')).toBeUndefined();
		expect(newRoleAt(items, 'id:7')).toBeUndefined();
	});

	it('groups new items by role in first-seen order, then by kind', () => {
		const groups = groupNew(items, [acme], (i) => defaultPlace(items, i));
		expect(
			groups.map((g) => [g.key, g.label, g.tag, g.role?.key, g.members.map((m) => m.key)]),
		).toEqual([
			['id:7', 'Dev · Acme', 'In your profile', undefined, ['bA']],
			['k:rB', 'EM · Beta', 'New role', 'rB', ['bB']],
			['k:rC', 'Gamma', 'New role', 'rC', []],
			['skill', 'Skills', undefined, undefined, ['s1']],
		]);
	});

	it('follows a picked placement', () => {
		const groups = groupNew(items, [acme], (i) =>
			i.key === 'bB' ? 'id:7' : defaultPlace(items, i),
		);
		expect(groups.find((g) => g.key === 'id:7')?.members.map((m) => m.key)).toEqual(['bA', 'bB']);
		expect(groups.find((g) => g.key === 'k:rB')?.members).toEqual([]);
	});

	it('bullets with no parent role group under "No role", with no profile tag', () => {
		const loose = [item({ key: 'b', status: 'new', draft: { kind: 'bullet', text: 'Loose' } })];
		const [g] = groupNew(loose, [acme], (i) => defaultPlace(loose, i));
		expect(g).toMatchObject({ label: 'No role', members: [loose[0]] });
		expect(g?.tag).toBeUndefined();
	});

	it('keeps the groups it is told to keep, in that order, even when they empty', () => {
		const groups = groupNew(
			items,
			[acme],
			(i) => (i.key === 'bA' ? 'k:rB' : defaultPlace(items, i)),
			['id:7', 'k:rB'],
		);
		expect(groups.map((g) => [g.key, g.members.map((m) => m.key)])).toEqual([
			['id:7', []],
			['k:rB', ['bA', 'bB']],
			['k:rC', []],
			['skill', ['s1']],
		]);
	});

	it('a LinkedIn accept appends same items only when a posted bullet needs them', () => {
		const li = [
			item({ key: 'rA', status: 'same', draft: { kind: 'role', company: 'Acme' }, existing: acme }),
			item({ key: 'rB', status: 'same', draft: { kind: 'role', company: 'Beta' }, existing: acme }),
			item({ key: 'bA', status: 'new', parentKey: 'rA', draft: { kind: 'bullet', text: 'A' } }),
		];
		const choiceFor = (i: ImportItem) => (i.status === 'new' ? 'incoming' : null);
		const out = postedItems(li, choiceFor, (i) => ({ parentKey: i.parentKey }), false);
		expect(out.map((o) => o.item.key)).toEqual(['bA', 'rA']);
	});

	it('accept posts same items in review order', () => {
		const resume = [
			item({ key: 'x', status: 'new', draft: { kind: 'skill', text: 'A' } }),
			item({ key: 'y', status: 'same', draft: { kind: 'skill', text: 'B' }, existing: acme }),
			item({ key: 'z', status: 'new', draft: { kind: 'skill', text: 'C' } }),
			item({ key: 'w', status: 'kept', draft: { kind: 'skill', text: 'D' } }),
		];
		const choiceFor = (i: ImportItem) =>
			i.key === 'z'
				? 'skip'
				: i.status === 'new'
					? 'incoming'
					: i.status === 'same'
						? null
						: 'existing';
		const out = postedItems(resume, choiceFor, (i) => ({ parentKey: i.parentKey }), true);
		expect(out.map((o) => [o.item.key, o.choice])).toEqual([
			['x', 'incoming'],
			['y', 'existing'],
			['w', 'existing'],
		]);
	});
});
