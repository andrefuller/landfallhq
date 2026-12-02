import { describe, expect, it } from 'vitest';
import type { FactDraft, FactRow, FactSource } from '../../shared/api.js';
import { tempDb } from '../test/helpers.js';
import { diffImport } from './diff.js';
import { hasProfile, insertFact, listFacts } from './repo.js';

function seed(draft: FactDraft, source: FactSource, parentId: number | null = null): FactRow {
	return insertFact(db, draft, source, parentId, 1);
}
let db = tempDb();
const role: FactDraft = {
	kind: 'role',
	company: 'Acme',
	title: 'Staff Engineer',
	startYear: 2021,
	startMonth: 6,
	endYear: 2023,
};
const d = (key: string, draft: FactDraft, parentKey: string | null = null) => ({
	key,
	parentKey,
	draft,
});

describe('diffImport', () => {
	it('marks a new role and its bullets new', () => {
		db = tempDb();
		const items = diffImport(listFacts(db), 'resume_pdf', [
			d('r', role),
			d('b1', { kind: 'bullet', text: 'Led X' }, 'r'),
			d('b2', { kind: 'bullet', text: 'Shipped Y' }, 'r'),
		]);
		expect(items.map((i) => i.status)).toEqual(['new', 'new', 'new']);
		expect(items[1]?.parentKey).toBe('r');
		expect(items[2]?.parentKey).toBe('r');
	});

	it('same role unchanged is same, bullets match across all roles', () => {
		db = tempDb();
		const r = seed(role, 'resume_pdf');
		seed({ kind: 'bullet', text: 'Led X' }, 'resume_pdf', r.id);
		const other = seed({ ...role, company: 'Other' }, 'resume_pdf');
		seed({ kind: 'bullet', text: 'Only other' }, 'resume_pdf', other.id);
		const items = diffImport(listFacts(db), 'resume_pdf', [
			d('r', role),
			d('b', { kind: 'bullet', text: 'led x.' }, 'r'),
			d('c', { kind: 'bullet', text: 'Only other' }, 'r'),
		]);
		expect(items.map((i) => i.status)).toEqual(['same', 'same', 'same']);
	});

	it('a moved (manual) bullet comes back kept under its new parent; else prefers the matched parent, then oldest', () => {
		db = tempDb();
		const a = seed(role, 'resume_pdf');
		const b = seed({ ...role, company: 'Other' }, 'resume_pdf');
		const moved = seed({ kind: 'bullet', text: 'Led X' }, 'manual', b.id);
		let items = diffImport(listFacts(db), 'resume_pdf', [
			d('r', role),
			d('b', { kind: 'bullet', text: 'Led X' }, 'r'),
		]);
		expect(items[1]).toMatchObject({ status: 'kept' });
		expect(items[1]?.existing).toMatchObject({ id: moved.id, parentId: b.id });
		// two copies, none manual: the one under the matched role wins, else the oldest
		db = tempDb();
		const a2 = seed(role, 'resume_pdf');
		const b2 = seed({ ...role, company: 'Other' }, 'resume_pdf');
		const first = seed({ kind: 'bullet', text: 'Z' }, 'resume_pdf', b2.id);
		const second = seed({ kind: 'bullet', text: 'Z' }, 'resume_pdf', a2.id);
		items = diffImport(listFacts(db), 'resume_pdf', [
			d('r', role),
			d('b', { kind: 'bullet', text: 'Z' }, 'r'),
		]);
		expect(items[1]?.existing?.id).toBe(second.id);
		items = diffImport(listFacts(db), 'resume_pdf', [d('b', { kind: 'bullet', text: 'Z' })]);
		expect(items[0]?.existing?.id).toBe(first.id);
		expect(a.id).toBeLessThan(b.id);
	});

	it('one existing bullet is claimed by only one incoming bullet', () => {
		db = tempDb();
		const a = seed(role, 'resume_pdf');
		const bullet = seed({ kind: 'bullet', text: 'Mentored engineers' }, 'resume_pdf', a.id);
		const items = diffImport(listFacts(db), 'resume_pdf', [
			d('c', { ...role, company: 'Newco' }),
			d('cb', { kind: 'bullet', text: 'Mentored engineers' }, 'c'),
			d('r', role),
			d('rb', { kind: 'bullet', text: 'Mentored engineers' }, 'r'),
		]);
		expect(items.find((i) => i.key === 'rb')?.existing?.id).toBe(bullet.id);
		expect(items.find((i) => i.key === 'cb')?.status).toBe('new');
	});

	it('handles date precision', () => {
		db = tempDb();
		seed(role, 'resume_pdf');
		const year = diffImport(listFacts(db), 'resume_pdf', [
			d('r', { ...role, startMonth: undefined }),
		]);
		expect(year[0]?.status).toBe('same');
		const diff = diffImport(listFacts(db), 'resume_pdf', [
			d('r', { ...role, startYear: 2022, startMonth: undefined }),
		]);
		expect(diff[0]?.status).toBe('conflict');
		expect(diff[0]?.conflicts).toEqual(['startYear']);
	});

	it('proposes a month the existing value lacks, as incoming', () => {
		db = tempDb();
		seed({ ...role, startMonth: undefined }, 'resume_pdf');
		const [item] = diffImport(listFacts(db), 'linkedin_export', [d('r', role)]);
		expect(item?.conflicts).toEqual(['startMonth']);
		expect(item?.defaultChoice).toBe('incoming');
	});

	it('does not conflict on fields missing from the incoming draft', () => {
		db = tempDb();
		seed(role, 'resume_pdf');
		const [item] = diffImport(listFacts(db), 'linkedin_export', [
			d('r', { kind: 'role', company: 'Acme', title: 'Staff Engineer' }),
		]);
		expect(item?.status).toBe('same');
	});

	it('LinkedIn vs resume: title casing matches, resume wins by default', () => {
		db = tempDb();
		seed(role, 'resume_pdf');
		const [item] = diffImport(listFacts(db), 'linkedin_export', [
			d('r', { ...role, title: 'staff engineer', endYear: 2024 }),
		]);
		expect(item?.status).toBe('conflict');
		expect(item?.conflicts).toEqual(['endYear']);
		expect(item?.defaultChoice).toBe('existing');
	});

	it('resume vs LinkedIn: resume pre-selected; LinkedIn re-import takes incoming', () => {
		db = tempDb();
		seed(role, 'linkedin_export');
		const changed = { ...role, endYear: 2024 };
		expect(diffImport(listFacts(db), 'resume_pdf', [d('r', changed)])[0]?.defaultChoice).toBe(
			'incoming',
		);
		expect(diffImport(listFacts(db), 'linkedin_export', [d('r', changed)])[0]?.defaultChoice).toBe(
			'incoming',
		);
	});

	it('keeps manual and about_me facts', () => {
		db = tempDb();
		seed({ kind: 'skill', text: 'TypeScript' }, 'manual');
		const [item] = diffImport(listFacts(db), 'resume_pdf', [
			d('s', { kind: 'skill', text: 'typescript' }),
		]);
		expect(item?.status).toBe('kept');
		expect(item?.defaultChoice).toBe('existing');
	});

	it('LinkedIn only on an empty profile is all new', () => {
		db = tempDb();
		expect(hasProfile(db)).toBe(false);
		const items = diffImport(listFacts(db), 'linkedin_export', [
			d('r', role),
			d('s', { kind: 'skill', text: 'Go' }),
			d('h', { kind: 'headline', text: 'Eng' }),
		]);
		expect(items.every((i) => i.status === 'new')).toBe(true);
	});

	it('a LinkedIn end year against a current resume role is a conflict, resume pre-selected', () => {
		db = tempDb();
		seed({ ...role, endYear: undefined, isCurrent: true }, 'resume_pdf');
		const [item] = diffImport(listFacts(db), 'linkedin_export', [
			d('r', { ...role, endYear: 2024 }),
		]);
		expect(item?.status).toBe('conflict');
		expect(item?.conflicts).toContain('endYear');
		expect(item?.defaultChoice).toBe('existing');
	});

	it('drops duplicate roles and bullets within one import, re-pointing bullets', () => {
		db = tempDb();
		const items = diffImport(listFacts(db), 'resume_pdf', [
			d('r1', role),
			d('b1', { kind: 'bullet', text: 'Led X' }, 'r1'),
			d('r2', { ...role, title: 'staff engineer' }),
			d('b2', { kind: 'bullet', text: 'Shipped Y' }, 'r2'),
			d('b3', { kind: 'bullet', text: 'led x' }, 'r2'),
		]);
		expect(items.map((i) => i.key)).toEqual(['r1', 'b1', 'b2']);
		expect(items[2]?.parentKey).toBe('r1');
	});

	it('a group label fills a blank as an upgrade, differs as a conflict', () => {
		db = tempDb();
		seed({ kind: 'skill', text: 'Go' }, 'resume_pdf');
		seed({ kind: 'skill', text: 'Rust', groupLabel: 'Systems' }, 'resume_pdf');
		const items = diffImport(listFacts(db), 'linkedin_export', [
			d('a', { kind: 'skill', text: 'Go', groupLabel: 'Languages' }),
			d('b', { kind: 'skill', text: 'Rust', groupLabel: 'Languages' }),
		]);
		expect(items[0]).toMatchObject({
			status: 'conflict',
			conflicts: ['groupLabel'],
			defaultChoice: 'incoming',
		});
		expect(items[1]).toMatchObject({
			status: 'conflict',
			conflicts: ['groupLabel'],
			defaultChoice: 'existing',
		});
	});
});
