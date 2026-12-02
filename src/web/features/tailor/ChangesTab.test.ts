import { describe, expect, it } from 'vitest';
import type { ResumeReview, ReviewBullet, TailoredResume } from '../../../shared/resume';
import { buildContent, type Draft } from './ChangesTab';

const bullet = (over: Partial<ReviewBullet> & Pick<ReviewBullet, 'path' | 'factId'>) =>
	({
		text: `B${over.factId}`,
		baseText: `B${over.factId}`,
		basePos: null,
		pos: null,
		states: ['kept'],
		swap: null,
		replacesText: null,
		source: 'resume_pdf',
		issues: [],
		...over,
	}) as ReviewBullet;

// Base order 1, 2, 3, 4. The version shows 1, 2, 4; 3 was dropped.
const review: ResumeReview = {
	headline: { text: 'H', allowed: true },
	summary: null,
	roles: [
		{
			roleFactId: 100,
			company: 'Acme',
			title: 'Dev',
			period: '',
			optional: false,
			shown: true,
			bullets: [
				bullet({ path: 'roles.0.bullets.0', factId: 1, basePos: 1, pos: 1 }),
				bullet({ path: 'roles.0.bullets.1', factId: 2, basePos: 2, pos: 2 }),
				bullet({ path: 'roles.0.bullets.2', factId: 4, basePos: 4, pos: 3 }),
				bullet({ path: 'roles.0.dropped.3', factId: 3, basePos: 3, states: ['dropped'] }),
			],
		},
	],
	skillGroups: [],
	projects: [],
	blocking: 0,
};
const content: TailoredResume = {
	headline: 'H',
	summary: null,
	roles: [
		{
			roleFactId: 100,
			bullets: [1, 2, 4].map((factId) => ({
				factId,
				text: `B${factId}`,
				replaces: null,
				swap: null,
			})),
		},
	],
	skillGroups: [],
};
const draft = (over: Partial<Draft>): Draft => ({
	content,
	removed: [],
	kept: [],
	confirmed: {},
	summaryConfirmed: null,
	...over,
});
const order = (d: Draft) => buildContent(d, review).roles[0]?.bullets.map((b) => b.factId);

describe('buildContent', () => {
	it('a kept bullet goes back to its base place', () => {
		expect(order(draft({ kept: ['roles.0.dropped.3'] }))).toEqual([1, 2, 3, 4]);
	});

	it('it stays before the bullets after it in the base when earlier ones were removed', () => {
		expect(order(draft({ kept: ['roles.0.dropped.3'], removed: ['roles.0.bullets.0'] }))).toEqual([
			2, 3, 4,
		]);
		expect(
			order(
				draft({
					kept: ['roles.0.dropped.3'],
					removed: ['roles.0.bullets.0', 'roles.0.bullets.1'],
				}),
			),
		).toEqual([3, 4]);
	});

	it('it goes last when nothing after it in the base is left', () => {
		expect(order(draft({ kept: ['roles.0.dropped.3'], removed: ['roles.0.bullets.2'] }))).toEqual([
			1, 2, 3,
		]);
	});
});
