// The optional Projects section: profile projects a tailored resume may show, each citing itself.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type BaseResume, type TailoredResume, tailoredResume } from '../../shared/resume.js';
import { profileFact } from '../db/schema.js';
import { listFacts } from '../profile/repo.js';
import { tempDb } from '../test/helpers.js';
import { buildBase, toResume } from './base.js';
import { checkContext } from './check.js';
import { applyPlan, buildReview, tailorPlan, tailorPrompt, withoutName } from './tailor.js';
import { profileChanged, type VersionRow } from './versions.js';

const fixture = (name: string) =>
	JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const ACME_FACTS = fixture('acme-base.json').facts as Record<string, unknown>[];
const ACME_PLAN = tailorPlan.parse(fixture('acme-plan.ai.json'));
const NOW = new Date('2026-11-09T12:00:00Z');

function setup(o: { baseProject?: boolean } = {}) {
	const db = tempDb();
	for (const f of ACME_FACTS)
		db.insert(profileFact)
			.values({ base: false, source: 'manual', createdAt: 1, updatedAt: 1, ...f } as never)
			.run();
	const project = (title: string, text: string, base = false) =>
		db
			.insert(profileFact)
			.values({ kind: 'project', title, text, base, source: 'manual', createdAt: 1, updatedAt: 1 })
			.returning()
			.get().id;
	const landfall = project(
		'Landfall HQ',
		'A self-hosted job search app built from scratch with React and TypeScript.',
	);
	const trips = project(
		'Trips',
		'A multi-tenant travel platform with shareable trip hubs.',
		o.baseProject,
	);
	const base = buildBase(db) as BaseResume;
	return { db, base, ctx: checkContext(listFacts(db), NOW), landfall, trips };
}

describe('projects in the base resume', () => {
	it('lists every profile project, base ones first; the base resume shows only base ones', () => {
		const { base, landfall, trips } = setup({ baseProject: true });
		expect(base.projects.map((p) => [p.factId, p.name, p.base])).toEqual([
			[trips, 'Trips', true],
			[landfall, 'Landfall HQ', false],
		]);
		expect(toResume(base).projects).toEqual([
			{ name: 'Trips', description: 'A multi-tenant travel platform with shareable trip hubs.' },
		]);
	});

	it('with no projects shown, the resume has no projects key at all', () => {
		const { base } = setup();
		expect(toResume(base)).not.toHaveProperty('projects');
	});
});

describe('tailoring projects', () => {
	it('the prompt lists the projects with their ids', () => {
		const { base, landfall } = setup();
		expect(tailorPrompt(base, { title: 'Principal', company: 'Steel', description: '' })).toContain(
			`[${landfall}] Landfall HQ: A self-hosted job search app`,
		);
	});

	it('keeps only profile projects, once each; a blank description keeps its own', () => {
		const { base, landfall, trips } = setup();
		const t = applyPlan(base, {
			...ACME_PLAN,
			projects: [
				{ factId: trips, text: '' },
				{ factId: landfall, text: 'A self-hosted job search app built with React.' },
				{ factId: trips, text: 'again' },
				{ factId: 99_999, text: 'not a project' },
			],
		});
		expect(t.projects).toEqual([
			{ factId: trips, text: 'A multi-tenant travel platform with shareable trip hubs.' },
			{ factId: landfall, text: 'A self-hosted job search app built with React.' },
		]);
		expect(tailoredResume.safeParse(t).success).toBe(true);
		expect(toResume(base, t).projects?.map((p) => p.name)).toEqual(['Trips', 'Landfall HQ']);
	});

	it('a description that repeats the name drops it: the name prints above it', () => {
		const { base, landfall, trips } = setup();
		const t = applyPlan(base, {
			...ACME_PLAN,
			projects: [
				{ factId: landfall, text: 'Landfall HQ: A self-hosted job search app built with React.' },
				{ factId: trips, text: 'Trips' },
			],
		});
		expect(t.projects).toEqual([
			{ factId: landfall, text: 'A self-hosted job search app built with React.' },
			// Nothing left: its own description.
			{ factId: trips, text: 'A multi-tenant travel platform with shareable trip hubs.' },
		]);
	});

	it('withoutName takes off only a leading name and its separator', () => {
		expect(withoutName('trips — A travel platform', 'Trips')).toBe('A travel platform');
		expect(withoutName('Trips | A travel platform', 'Trips')).toBe('A travel platform');
		expect(withoutName('Trips - A travel platform', 'Trips')).toBe('A travel platform');
		expect(withoutName('Trips-based planning for groups', 'Trips')).toBe(
			'Trips-based planning for groups',
		);
		expect(withoutName('Trips lets groups plan together', 'Trips')).toBe(
			'Trips lets groups plan together',
		);
		expect(withoutName('A travel platform: Trips', 'Trips')).toBe('A travel platform: Trips');
	});

	it('a plan without projects (older AI output) shows none', () => {
		const { base } = setup({ baseProject: true });
		const { projects: _p, ...old } = ACME_PLAN;
		const t = applyPlan(base, tailorPlan.parse(old));
		expect(t.projects).toEqual([]);
		expect(toResume(base, t)).not.toHaveProperty('projects');
	});

	it('the review checks a shown project against its own fact and lists the rest as not shown', () => {
		const { base, ctx, landfall, trips } = setup();
		const t: TailoredResume = {
			...applyPlan(base, ACME_PLAN),
			projects: [{ factId: landfall, text: 'A job search app built with React and Salesforce.' }],
		};
		const review = buildReview(base, t, ctx);
		expect(review.projects.map((p) => [p.factId, p.included])).toEqual([
			[landfall, true],
			[trips, false],
		]);
		expect(review.projects[0]?.issues).toContainEqual({ kind: 'unknown_term', term: 'Salesforce' });
		const clean = buildReview(
			base,
			{ ...t, projects: [{ factId: landfall, text: 'A job search app built with React.' }] },
			ctx,
		);
		expect(review.blocking).toBe(clean.blocking + 1);
	});

	it('a version from before projects shows the base projects, and stays approved', () => {
		const { db, base, trips } = setup({ baseProject: false });
		const { projects: _p, ...before } = applyPlan(base, ACME_PLAN);
		// Approved before projects existed: its snapshot has no projects key.
		const snap = toResume(base, before);
		expect(snap).not.toHaveProperty('projects');
		const row = { content: before, approvedAt: 1, renderSnapshot: snap } as unknown as VersionRow;
		expect(profileChanged(db, 1, row)).toBe(false);
		expect(
			buildReview(base, before, checkContext(listFacts(db), NOW)).projects.every(
				(p) => !p.included,
			),
		).toBe(true);
		void trips;
	});
});
