import { describe, expect, it } from 'vitest';
import type { DolRow } from '../../shared/api.js';
import { summarizeWeek } from './week.js';

const week = { start: '2027-01-11', end: '2027-01-17' };
let nextId = 1;
const row = (over: Partial<DolRow>): DolRow => ({
	id: nextId++,
	type: 'employer_contact',
	state: 'logged',
	date: '2027-01-12',
	position: '',
	employer: 'Acme',
	employerAddress: '',
	personNameTitle: '',
	method: 'Email',
	contactInfo: '',
	result: '',
	activity: '',
	choice: '',
	testActivity: '',
	section: null,
	origin: 'manual',
	sourceMessageId: null,
	originId: null,
	jobId: null,
	loggedAt: 1,
	createdAt: 1,
	updatedAt: 1,
	...over,
});
const other = (date: string, activity: string) =>
	row({ type: 'other', date, activity, employer: '', method: '' });

describe('summarizeWeek', () => {
	it('counts only logged rows in the week', () => {
		const s = summarizeWeek(
			[
				row({ date: '2027-01-10', employer: 'Before' }),
				row({ date: '2027-01-11', employer: 'A' }),
				row({ date: '2027-01-17', employer: 'B' }),
				row({ date: '2027-01-18', employer: 'After' }),
				other('2027-01-13', 'Workshop'),
			],
			week,
			3,
			{ collapse: false, worked: false },
		);
		expect(s.ws5Rows.map((r) => [r.date, r.section, r.employer || r.activity])).toEqual([
			['2027-01-11', 'other', 'A'],
			['2027-01-13', 'job_search', 'Workshop'],
			['2027-01-17', 'other', 'B'],
		]);
		expect(s.count).toBe(3);
		expect(s.met).toBe(true);
	});

	it('suggested rows never count', () => {
		const suggestion = row({ state: 'suggested', loggedAt: null, employer: 'Interview Co' });
		const s = summarizeWeek([row({ employer: 'A' }), row({ employer: 'B' }), suggestion], week, 3, {
			collapse: false,
			worked: false,
		});
		expect(s.count).toBe(2);
		expect(s.met).toBe(false);
		expect(s.ws5Rows.map((r) => r.employer)).toEqual(['A', 'B']);
		expect(s.suggested).toEqual([suggestion]);
	});

	it('repeats detected case-insensitively', () => {
		const s = summarizeWeek(
			[
				row({ employer: 'Datadog' }),
				row({ employer: ' datadog ' }),
				row({ employer: 'DATADOG' }),
				row({ employer: 'Stripe' }),
			],
			week,
			3,
			{ collapse: false, worked: false },
		);
		expect(s.repeats).toEqual([{ employer: 'Datadog', count: 3 }]);
		expect(s.ws5Rows).toHaveLength(4);
		expect(s.count).toBe(4);
	});

	it('collapse merges same-employer rows with earliest date, joined distinct values, latest result', () => {
		const s = summarizeWeek(
			[
				row({
					date: '2027-01-14',
					employer: 'datadog',
					position: 'SRE',
					personNameTitle: '',
					method: 'Phone',
					contactInfo: '555-0100',
					result: 'Interview scheduled',
				}),
				row({ date: '2027-01-13', employer: 'Stripe', result: 'Applied' }),
				row({
					date: '2027-01-12',
					employer: 'Datadog',
					position: 'Engineer',
					personNameTitle: 'Sam Lee, Recruiter',
					method: 'Email',
					contactInfo: 'sam@datadog.com',
					result: 'Applied',
				}),
				row({
					date: '2027-01-12',
					employer: 'Datadog ',
					position: 'Engineer',
					method: 'Email',
					result: 'Followed up',
				}),
			],
			week,
			3,
			{ collapse: true, worked: false },
		);
		expect(s.ws5Rows).toEqual([
			{
				section: 'other',
				date: '2027-01-12',
				employer: 'Datadog',
				employerAddress: '',
				position: 'Engineer; SRE',
				personNameTitle: 'Sam Lee, Recruiter',
				method: 'Email; Phone',
				contactInfo: 'sam@datadog.com; 555-0100',
				result: 'Interview scheduled',
				activity: '',
				choice: '',
				testActivity: '',
			},
			{
				section: 'other',
				date: '2027-01-13',
				employer: 'Stripe',
				employerAddress: '',
				position: '',
				personNameTitle: '',
				method: 'Email',
				contactInfo: '',
				result: 'Applied',
				activity: '',
				choice: '',
				testActivity: '',
			},
		]);
		expect(s.repeats).toEqual([{ employer: 'Datadog', count: 3 }]);
	});

	it('count and met use the collapsed rows when collapse is on', () => {
		const rows = [
			row({ employer: 'Acme' }),
			row({ employer: 'acme', date: '2027-01-13' }),
			row({ employer: 'Beta' }),
		];
		const off = summarizeWeek(rows, week, 3, { collapse: false, worked: false });
		expect(off).toMatchObject({ count: 3, met: true });
		const on = summarizeWeek(rows, week, 3, { collapse: true, worked: false });
		expect(on).toMatchObject({ count: 2, met: false });
		expect(on.ws5Rows).toHaveLength(2);
		const withOther = summarizeWeek([...rows, other('2027-01-15', 'Job fair')], week, 3, {
			collapse: true,
			worked: false,
		});
		expect(withOther).toMatchObject({ count: 3, met: true });
	});

	it('a merged row takes its strongest section: an interview outranks an application', () => {
		const s = summarizeWeek(
			[
				row({ employer: 'Acme', origin: 'application', method: 'Web site' }),
				row({ employer: 'acme', date: '2027-01-14', origin: 'interview', method: 'Zoom' }),
			],
			week,
			3,
			{ collapse: true, worked: false },
		);
		expect(s.ws5Rows.map((r) => r.section)).toEqual(['interview']);
	});

	it('a chosen section wins over the default, and a section of the other kind is ignored', () => {
		const s = summarizeWeek(
			[
				row({ employer: 'Acme', section: 'application' }),
				other('2027-01-13', 'Resume workshop'),
				row({ ...other('2027-01-14', 'Signed up'), section: 'agency' }),
				row({ employer: 'Beta', section: 'agency' }),
			],
			week,
			3,
			{ collapse: false, worked: false },
		);
		expect(s.ws5Rows.map((r) => r.section)).toEqual([
			'application',
			'other',
			'job_search',
			'agency',
		]);
	});

	it('enough activities all on one day is not met (WS 5 11/26), and says why', () => {
		const sameDay = [
			row({ employer: 'A' }),
			row({ employer: 'B' }),
			other('2027-01-12', 'Job fair'),
		];
		expect(summarizeWeek(sameDay, week, 3, { collapse: false, worked: false })).toMatchObject({
			count: 3,
			met: false,
			sameDay: true,
		});
		// One more on another day meets it.
		expect(
			summarizeWeek([...sameDay, row({ employer: 'C', date: '2027-01-13' })], week, 3, {
				collapse: false,
				worked: false,
			}),
		).toMatchObject({ count: 4, met: true, sameDay: false });
		// Short of the count, it's just short.
		expect(
			summarizeWeek(sameDay.slice(0, 2), week, 3, { collapse: false, worked: false }),
		).toMatchObject({
			met: false,
			sameDay: false,
		});
		// A plan that asks for one activity has no second day to ask for.
		expect(
			summarizeWeek(sameDay.slice(0, 1), week, 1, { collapse: false, worked: false }),
		).toMatchObject({
			met: true,
			sameDay: false,
		});
	});

	it('reported work counts as one activity, with no row, but needs two days of activities', () => {
		const two = [row({ employer: 'A' }), row({ employer: 'B', date: '2027-01-13' })];
		const worked = summarizeWeek(two, week, 3, { collapse: false, worked: true });
		expect(worked).toMatchObject({ count: 3, reportedWork: true, met: true, sameDay: false });
		expect(worked.ws5Rows).toHaveLength(2);
		// Both job search activities on one day: work doesn't make up the second day.
		const oneDay = [row({ employer: 'A' }), row({ employer: 'B' })];
		expect(summarizeWeek(oneDay, week, 3, { collapse: false, worked: true })).toMatchObject({
			count: 3,
			met: false,
			sameDay: true,
		});
		expect(summarizeWeek(two, week, 3, { collapse: false, worked: false })).toMatchObject({
			count: 2,
			reportedWork: false,
			met: false,
		});
		// Work alone is one of the three.
		expect(summarizeWeek([], week, 3, { collapse: false, worked: true })).toMatchObject({
			count: 1,
			met: false,
		});
	});
});
