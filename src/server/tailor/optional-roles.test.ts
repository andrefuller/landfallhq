// Roles shown "only when relevant": left off the base resume and off a tailored one unless chosen.
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { type BaseResume, type TailoredResume, tailoredResume } from '../../shared/resume.js';
import { profileFact } from '../db/schema.js';
import { getFact, listFacts, updateFact } from '../profile/repo.js';
import { tempDb } from '../test/helpers.js';
import { buildBase, toResume } from './base.js';
import { checkContext } from './check.js';
import { applyPlan, buildReview, resumeAsText, tailorPlan, tailorPrompt } from './tailor.js';
import { profileChanged, type VersionRow } from './versions.js';

const fixture = (name: string) =>
	JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const ACME_FACTS = fixture('acme-base.json').facts as Record<string, unknown>[];
const ACME_PLAN = tailorPlan.parse(fixture('acme-plan.ai.json'));
const NOW = new Date('2026-11-09T12:00:00Z');
const INITECH = 2;

function setup(o: { initechOptional?: boolean } = { initechOptional: true }) {
	const db = tempDb();
	for (const f of ACME_FACTS)
		db.insert(profileFact)
			.values({ base: false, source: 'manual', createdAt: 1, updatedAt: 1, ...f } as never)
			.run();
	if (o.initechOptional)
		db.update(profileFact).set({ onlyWhenRelevant: true }).where(eq(profileFact.id, INITECH)).run();
	return { db, base: buildBase(db) as BaseResume, ctx: checkContext(listFacts(db), NOW) };
}
const companies = (base: BaseResume, t?: TailoredResume) =>
	toResume(base, t).experience.map((c) => c.company);

describe('only-when-relevant roles', () => {
	it('are marked on the base, and the base resume leaves them off', () => {
		const { base } = setup();
		expect(base.roles.map((r) => [r.factId, r.optional])).toEqual([
			[1, false],
			[INITECH, true],
		]);
		expect(companies(base)).toEqual(['Acme']);
	});

	it('the prompt marks them; a plan that includes one shows it, one that does not leaves it off', () => {
		const { base } = setup();
		expect(tailorPrompt(base, { title: 'x', company: 'y', description: '' })).toMatch(
			/\[2\] Senior Engineer, Initech \(2017–2020\) \[only when relevant\]/,
		);
		const off = applyPlan(base, ACME_PLAN);
		expect(off.omittedRoles).toEqual([INITECH]);
		expect(companies(base, off)).toEqual(['Acme']);
		const on = applyPlan(base, { ...ACME_PLAN, includeRoles: [INITECH] });
		expect(on.omittedRoles).toEqual([]);
		expect(companies(base, on)).toEqual(['Acme', 'Initech']);
		expect(tailoredResume.safeParse(on).success).toBe(true);
	});

	it('the AI can never leave off a role that always shows', () => {
		const { base } = setup({ initechOptional: false });
		expect(applyPlan(base, { ...ACME_PLAN, includeRoles: [] }).omittedRoles).toEqual([]);
	});

	it('a role left off counts no issues in the review, and is marked not shown', () => {
		const { base, ctx } = setup();
		const t: TailoredResume = {
			...applyPlan(base, { ...ACME_PLAN, includeRoles: [INITECH] }),
		};
		const initech = t.roles.find((r) => r.roleFactId === INITECH);
		if (!initech?.bullets[0]) throw new Error('no Initech bullet');
		initech.bullets[0].text = `${initech.bullets[0].text} using Salesforce`;
		const shown = buildReview(base, t, ctx);
		const left = buildReview(base, { ...t, omittedRoles: [INITECH] }, ctx);
		expect(shown.roles[1]).toMatchObject({ optional: true, shown: true });
		expect(left.roles[1]).toMatchObject({ optional: true, shown: false });
		expect(shown.blocking).toBe(left.blocking + 1);
		expect(resumeAsText({ ...t, omittedRoles: [INITECH] }, base)).toContain(
			'Initech (left off this resume)',
		);
	});

	it('they can leave off any role on one resume', () => {
		const { base } = setup({ initechOptional: false });
		expect(companies(base, { ...applyPlan(base, ACME_PLAN), omittedRoles: [1] })).toEqual([
			'Initech',
		]);
	});

	it('a version from before this leaves off only-when-relevant roles; its snapshot then differs', () => {
		const { db, base } = setup({ initechOptional: false });
		const { omittedRoles: _o, ...before } = applyPlan(base, ACME_PLAN);
		const row = {
			content: before,
			approvedAt: 1,
			renderSnapshot: toResume(base, before),
		} as unknown as VersionRow;
		expect(profileChanged(db, 1, row)).toBe(false);
		db.update(profileFact).set({ onlyWhenRelevant: true }).where(eq(profileFact.id, INITECH)).run();
		expect(profileChanged(db, 1, row)).toBe(true);
	});

	it('an edit keeps the switch, and only a role can have it', () => {
		const { db } = setup({ initechOptional: false });
		updateFact(
			db,
			INITECH,
			{ kind: 'role', company: 'Initech', title: 'Senior Engineer', onlyWhenRelevant: true },
			2,
		);
		expect(getFact(db, INITECH)?.onlyWhenRelevant).toBe(true);
		updateFact(db, 10, { kind: 'bullet', text: 'Led the migration', onlyWhenRelevant: true }, 2);
		expect(getFact(db, 10)?.onlyWhenRelevant).toBe(false);
	});
});
