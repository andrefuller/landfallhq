import { describe, expect, it } from 'vitest';
import type { FactDraft } from '../../shared/api.js';
import type { TailoredResume } from '../../shared/resume.js';
import { profileFact, setting } from '../db/schema.js';
import { listCompanies, upsertCompany } from '../profile/repo.js';
import { tempDb } from '../test/helpers.js';
import { buildBase, formatPeriod, toResume } from './base.js';

type Extra = {
	parentId?: number;
	base?: boolean;
	basePosition?: number;
	source?: 'manual' | 'linkedin_export' | 'resume_pdf';
};
function add(db: ReturnType<typeof tempDb>, d: FactDraft, x: Extra = {}) {
	return db
		.insert(profileFact)
		.values({
			kind: d.kind,
			company: d.company ?? null,
			title: d.title ?? null,
			text: d.text ?? null,
			startYear: d.startYear ?? null,
			endYear: d.endYear ?? null,
			isCurrent: d.isCurrent ?? null,
			groupLabel: d.groupLabel ?? null,
			location: d.location ?? null,
			parentId: x.parentId ?? null,
			source: x.source ?? 'manual',
			base: x.base ?? false,
			basePosition: x.basePosition ?? null,
			createdAt: 1,
			updatedAt: 1,
		})
		.returning()
		.get().id;
}

function seed() {
	const db = tempDb();
	const r1 = add(
		db,
		{ kind: 'role', company: 'Acme', title: 'Lead', startYear: 2023, endYear: 2025 },
		{ base: true, basePosition: 1 },
	);
	const r0 = add(
		db,
		{ kind: 'role', company: 'Acme', title: 'Engineer', startYear: 2021, endYear: 2023 },
		{ base: true, basePosition: 0 },
	);
	const r2 = add(
		db,
		{ kind: 'role', company: 'Beta', title: 'CTO', startYear: 2025, isCurrent: true },
		{ base: true, basePosition: 2 },
	);
	const nonBase = add(db, { kind: 'role', company: 'Old', title: 'Intern' });
	const b0 = add(
		db,
		{ kind: 'bullet', text: 'Built X' },
		{ parentId: r0, base: true, basePosition: 0 },
	);
	const b1 = add(
		db,
		{ kind: 'bullet', text: 'Built Y' },
		{ parentId: r0, base: true, basePosition: 1 },
	);
	const cand = add(
		db,
		{ kind: 'bullet', text: 'Cand' },
		{ parentId: r0, source: 'linkedin_export' },
	);
	add(db, { kind: 'bullet', text: 'Hidden' }, { parentId: nonBase });
	const s1 = add(
		db,
		{ kind: 'skill', text: 'TS', groupLabel: 'Langs' },
		{ base: true, basePosition: 0 },
	);
	const s2 = add(db, { kind: 'skill', text: 'Excel' }, { base: true, basePosition: 1 });
	const hl = add(db, { kind: 'headline', text: 'Engineering Leader' }, { base: true });
	add(db, { kind: 'headline', text: 'cto' });
	const sum = add(db, { kind: 'summary', text: 'Sum' }, { base: true });
	add(
		db,
		{
			kind: 'education',
			company: 'MIT',
			title: 'BSc',
			text: 'CS',
			location: 'MA',
			startYear: 2010,
			endYear: 2014,
		},
		{ base: true },
	);
	upsertCompany(db, { name: 'acme', location: 'NYC', positioning: 'Fintech' });
	return { db, r0, r1, r2, nonBase, b0, b1, cand, s1, s2, hl, sum };
}

describe('buildBase', () => {
	it('follows basePosition, excludes non-base facts, lists candidates under base roles only', () => {
		const s = seed();
		const base = buildBase(s.db);
		expect(base?.roles.map((r) => r.factId)).toEqual([s.r0, s.r1, s.r2]);
		expect(base?.roles[0]?.bullets.map((b) => b.text)).toEqual(['Built X', 'Built Y']);
		expect(base?.roles[0]?.period).toBe('2021–2023');
		expect(base?.candidates).toEqual([
			{ factId: s.cand, text: 'Cand', roleFactId: s.r0, source: 'linkedin_export' },
		]);
		expect(base?.skillGroups).toEqual([
			{ label: 'Langs', skills: [{ factId: s.s1, text: 'TS' }] },
			{ label: '', skills: [{ factId: s.s2, text: 'Excel' }] },
		]);
		expect(base?.education[0]).toMatchObject({
			institution: 'MIT',
			degree: 'BSc, CS',
			location: 'MA',
			period: '2010–2014',
		});
		expect(base?.summary).toEqual({ factId: s.sum, text: 'Sum' });
		expect(base?.companies.acme).toEqual({ location: 'NYC', positioning: 'Fintech' });
	});

	it('candidates come in the order they were added, and an unexpected source reads as manual', () => {
		const s = seed();
		const odd = add(
			s.db,
			{ kind: 'bullet', text: 'Odd' },
			{ parentId: s.r1, source: 'about_me' as never },
		);
		const base = buildBase(s.db);
		expect(base?.candidates.map((c) => [c.factId, c.source])).toEqual([
			[s.cand, 'linkedin_export'],
			[odd, 'manual'],
		]);
	});

	it('headlineOptions = headline fact then role titles, deduped case-insensitively', () => {
		const base = buildBase(seed().db);
		expect(base?.headline?.text).toBe('Engineering Leader');
		expect(base?.headlineOptions).toEqual(['Engineering Leader', 'cto', 'Engineer', 'Lead']);
		expect(base?.identity.title).toBe('Engineering Leader');
	});

	it('returns null with no base role', () => {
		const db = tempDb();
		add(db, { kind: 'role', company: 'X', title: 'Y' });
		expect(buildBase(db)).toBeNull();
	});
});

describe('formatPeriod', () => {
	it('formats ranges', () => {
		expect(formatPeriod({ startYear: 2021, endYear: 2023, isCurrent: null })).toBe('2021–2023');
		expect(formatPeriod({ startYear: 2025, endYear: null, isCurrent: true })).toBe('2025–Present');
		expect(formatPeriod({ startYear: 2021, endYear: null, isCurrent: null })).toBe('2021');
		expect(formatPeriod({ startYear: null, endYear: 2023, isCurrent: null })).toBe('');
	});
});

describe('toResume', () => {
	it('groups consecutive same-company roles and fills location', () => {
		const base = buildBase(seed().db);
		if (!base) throw new Error('no base');
		const r = toResume(base);
		expect(r.experience.map((c) => [c.company, c.location, c.positioning, c.roles.length])).toEqual(
			[
				['Acme', 'NYC', 'Fintech', 2],
				['Beta', '', undefined, 1],
			],
		);
		expect(r.summary).toBe('Sum');
		expect(r.skills).toEqual([
			{ label: 'Langs', skills: ['TS'] },
			{ label: '', skills: ['Excel'] },
		]);
		expect(r.education[0]).toMatchObject({ institution: 'MIT', degree: 'BSc, CS' });
	});

	it('applies a tailored resume, reverting rejected swaps', () => {
		const s = seed();
		const base = buildBase(s.db);
		if (!base) throw new Error('no base');
		const t: TailoredResume = {
			headline: 'Tailored Title',
			summary: { text: 'New sum', factIds: [] },
			roles: [
				{
					roleFactId: s.r0,
					bullets: [
						{ factId: s.cand, text: 'Cand', replaces: s.b0, swap: 'accepted' },
						{ factId: s.b1, text: 'Built Y', replaces: null, swap: null },
						{ factId: s.cand, text: 'Cand', replaces: s.b0, swap: 'rejected' },
						{ factId: s.cand, text: 'Cand', replaces: null, swap: 'rejected' },
					],
				},
				{ roleFactId: s.r1, bullets: [] },
				{ roleFactId: s.r2, bullets: [] },
			],
			skillGroups: [{ label: 'Langs', skillIds: [s.s2, s.s1] }],
		};
		const r = toResume(base, t);
		expect(r.identity.title).toBe('Tailored Title');
		expect(r.summary).toBe('New sum');
		expect(r.experience[0]?.roles[0]?.bullets).toEqual(['Cand', 'Built Y', 'Built X']);
		// R15: Excel belongs to the unlabeled group, so it can't move into Langs; that group,
		// absent from t, keeps its base skills.
		expect(r.skills).toEqual([
			{ label: 'Langs', skills: ['TS'] },
			{ label: '', skills: ['Excel'] },
		]);
	});
});

describe('Copilot review fixes (PR #2)', () => {
	it('a saved phone number reaches the resume identity; a blank one is left out', () => {
		const s = seed();
		const contact = {
			name: 'Ada',
			location: 'Austin',
			email: 'ada@example.com',
			website: '',
			websiteUrl: '',
			linkedin: '',
			linkedinUrl: '',
		};
		const save = (phone: string) =>
			s.db
				.insert(setting)
				.values({ key: 'contact', value: JSON.stringify({ ...contact, phone }), updatedAt: 1 })
				.onConflictDoUpdate({
					target: setting.key,
					set: { value: JSON.stringify({ ...contact, phone }) },
				})
				.run();
		save(' +1 512 555 0100 ');
		expect(buildBase(s.db)?.identity.phone).toBe('+1 512 555 0100');
		save('  ');
		expect(buildBase(s.db)?.identity).not.toHaveProperty('phone');
	});

	it('an education entry with only a graduation year shows that year', () => {
		const s = seed();
		add(
			s.db,
			{ kind: 'education', company: 'State University', title: 'BS', endYear: 2014 },
			{
				base: true,
			},
		);
		const edu = buildBase(s.db)?.education.find((e) => e.institution === 'State University');
		expect(edu?.period).toBe('2014');
	});

	it('upsertCompany matches a non-ASCII name in any case instead of inserting a duplicate', () => {
		const db = tempDb();
		upsertCompany(db, { name: 'Élan', location: 'Paris' });
		upsertCompany(db, { name: 'élan', positioning: 'Design studio' });
		upsertCompany(db, { name: 'Élan', positioning: 'Design studio' });
		expect(listCompanies(db)).toMatchObject([
			{ name: 'Élan', location: 'Paris', positioning: 'Design studio' },
		]);
	});
});
