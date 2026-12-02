import { describe, expect, it } from 'vitest';
import { answerProblems, keepSources } from './check.js';

describe('answerProblems', () => {
	it('passes a number the lookups returned', () => {
		expect(answerProblems('Quiet 19 days', '{"daysQuiet":19}')).toEqual([]);
	});
	it('flags a number that is not in the evidence', () => {
		expect(answerProblems('Quiet 21 days', '{"daysQuiet":19}')).toEqual(['21']);
	});
	it('passes a difference the lookups returned', () => {
		expect(answerProblems('Copperleaf leads by $8,570', '"difference":"$8,570"')).toEqual([]);
	});
	it('flags a worked-out number', () => {
		expect(answerProblems('leads by $8,600', '"$342,940" "$334,370"')).toEqual(['$8,600']);
	});
	it('compares money on value, not on how it is written', () => {
		expect(answerProblems('342,940', '$342,940')).toEqual([]);
		expect(answerProblems('$342.9k', '$342,940')).toEqual(['$342.9k']);
	});
	it('passes dates and times written another way', () => {
		expect(answerProblems('Thursday, Nov 19 at 1:00 PM', 'Thu, Nov 19 1:00 PM')).toEqual([]);
	});
	it('gives no free pass to small numbers', () => {
		expect(answerProblems('3 rounds', '"rounds":2')).toEqual(['3']);
	});
	it('reads numbers in other scripts', () => {
		expect(answerProblems('٩٠ days', '19')).toEqual(['90']);
		expect(answerProblems('٩٠ days', '90')).toEqual([]);
	});
	it('reads a plan name as a name, not a number', () => {
		expect(answerProblems('a 401(k) match of $9,000', '"match":"$9,000"')).toEqual([]);
	});
	it('names each problem once', () => {
		expect(answerProblems('21 days, 21 days', '"daysQuiet":19')).toEqual(['21']);
	});
	it('names the words that pick a job or offer', () => {
		expect(answerProblems('You should take Copperleaf', '')).toEqual([
			'the words "you should take"',
		]);
		expect(answerProblems('I would Go  With Copperleaf', '')).toEqual(['the words "go with"']);
		expect(answerProblems('I recommend Copperleaf', '')).toEqual(['the words "recommend"']);
		expect(answerProblems("I'd take the offer from Copperleaf", '')).toEqual([
			'the words "take the offer"',
		]);
		expect(answerProblems('Copperleaf is the better choice', '')).toEqual([
			'the words "better choice"',
		]);
		expect(answerProblems('Copperleaf pays more', '')).toEqual([]);
	});
	it('passes prep tips and quoted text that use "should", "pick" or "prefer"', () => {
		expect(
			answerProblems(
				'You should prepare the migration story; pick a second story about accessibility.',
				'',
			),
		).toEqual([]);
		expect(answerProblems('The posting says "Preferred: Go".', '')).toEqual([]);
		expect(answerProblems('Overall, both rounds are on Zoom.', '')).toEqual([]);
	});
});

describe('the headline questions', () => {
	// What the evidence holds for an answer: the "Today is" line, the question, then the lookups.
	const today = 'Today is Wed, Nov 18 (Wednesday). Dates and times are in America/New_York.';

	it('which jobs have been quiet 2 weeks', () => {
		const evidence = [
			today,
			"Which jobs haven't heard back in 2 weeks?",
			JSON.stringify({
				filters: { minQuiet: 14, openOnly: true },
				count: 2,
				items: [
					{ id: 1, company: 'Northwind Labs', daysQuiet: 19, lastContact: 'Fri, Oct 30' },
					{ id: 2, company: 'Lumen Freight', daysQuiet: 15, lastContact: 'Tue, Nov 3' },
				],
			}),
		].join('\n');
		expect(
			answerProblems(
				'As of today (Wed, Nov 18), 2 jobs have been quiet 14 days or more:\n- **Northwind Labs**: 19 days, last contact Fri, Oct 30\n- **Lumen Freight**: 15 days, last contact Tue, Nov 3',
				evidence,
			),
		).toEqual([]);
	});

	it("what to prep for Thursday's round", () => {
		const evidence = [
			today,
			"What do I need to prep for Thursday's round?",
			JSON.stringify({
				found: true,
				round: {
					id: 4,
					job: 'Copperleaf · Staff Engineer',
					round: 2,
					day: 'Thu, Nov 19',
					time: '1:00 PM',
					length: '1 hour',
				},
				brief: {
					roleNeeds: ['Preferred: Go', 'Leads a migration of 3 services'],
					questions: [{ question: 'Tell us about a migration.', story: 'The billing migration' }],
				},
			}),
		].join('\n');
		expect(
			answerProblems(
				'Round 2 is Thu, Nov 19 at 1:00 PM for 1 hour. You should prepare the billing migration story; it covers the 3 services. Pick a second story too. The role lists "Preferred: Go".',
				evidence,
			),
		).toEqual([]);
	});

	it('compare my two offers, one with a blank equity grant', () => {
		const evidence = [
			today,
			'Compare my two offers.',
			JSON.stringify({
				count: 2,
				items: [
					{
						id: 1,
						name: 'Copperleaf',
						baseSalary: '$190,000',
						equityGrant: null,
						totals: { firstYear: '$215,000', equityPerYear: null },
					},
					{
						id: 2,
						name: 'Northwind Labs',
						baseSalary: '$180,000',
						equityGrant: '$120,000',
						totals: { firstYear: '$236,000', equityPerYear: '$30,000' },
					},
				],
				differences: [
					{
						a: 'Copperleaf',
						b: 'Northwind Labs',
						line: 'firstYear',
						difference: '$21,000',
						higher: 'Northwind Labs',
					},
				],
			}),
		].join('\n');
		expect(
			answerProblems(
				'- **Copperleaf**: base $190,000, first year $215,000, no equity grant entered\n- **Northwind Labs**: base $180,000, first year $236,000, equity $30,000 a year\nNorthwind Labs is $21,000 higher in the first year.',
				evidence,
			),
		).toEqual([]);
		expect(answerProblems('Copperleaf has $0 equity, $30,000 less.', evidence)).toEqual(['$0']);
	});
});

describe('keepSources', () => {
	const seen = [
		{ kind: 'job' as const, id: 1, label: 'Acme' },
		{ kind: 'offer' as const, id: 1, label: 'Offer' },
	];
	it('keeps only sources that were seen, with labels', () => {
		expect(
			keepSources(
				[
					{ kind: 'job', id: 1 },
					{ kind: 'job', id: 9 },
				],
				seen,
			),
		).toEqual([{ kind: 'job', id: 1, label: 'Acme' }]);
	});
	it('tells two DOL weeks apart by their week', () => {
		const weeks = [
			{ kind: 'dol_week' as const, id: 0, week: '2026-11-08', label: 'Sun, Nov 8 – Sat, Nov 14' },
			{ kind: 'dol_week' as const, id: 0, week: '2026-11-15', label: 'Sun, Nov 15 – Sat, Nov 21' },
		];
		expect(
			keepSources(
				[
					{ kind: 'dol_week', id: 0, week: '2026-11-15' },
					{ kind: 'dol_week', id: 0, week: '2026-11-08' },
				],
				weeks,
			).map((s) => s.label),
		).toEqual(['Sun, Nov 15 – Sat, Nov 21', 'Sun, Nov 8 – Sat, Nov 14']);
	});
	it('keeps the claimed order and drops repeats', () => {
		expect(
			keepSources(
				[
					{ kind: 'offer', id: 1 },
					{ kind: 'job', id: 1 },
					{ kind: 'offer', id: 1 },
				],
				seen,
			).map((s) => s.label),
		).toEqual(['Offer', 'Acme']);
	});
});
