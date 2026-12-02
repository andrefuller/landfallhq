import { describe, expect, it } from 'vitest';
import type { AnalyticsResponse } from '../../shared/analytics.js';
import { contact, jobContact } from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { analyticsFor } from './index.js';
import { keepParagraph, summaryInputs, summaryKey } from './summary.js';

const NOW = Date.parse('2026-11-12T17:00:00Z');

const sample = (): AnalyticsResponse => ({
	range: '4w',
	today: '2026-11-12',
	required: 3,
	dolOn: true,
	layoffSet: true,
	weeks: [
		{
			start: '2026-09-07',
			end: '2026-09-13',
			current: false,
			activities: 5,
			met: true,
			applications: 2,
			replies: 1,
		},
		{
			start: '2026-09-14',
			end: '2026-09-20',
			current: true,
			activities: 4,
			met: true,
			applications: 3,
			replies: 0,
		},
	],
	tiles: {
		activitiesThisWeek: 4,
		activitiesLastWeek: 5,
		applications: 5,
		replies: 1,
		rate: 20,
		medianDays: 6,
		medianFrom: 1,
		weeksMet: 2,
		weeks: 2,
	},
	funnel: [],
	bySource: [{ key: 'pasted', label: 'Pasted by you', n: 5, replied: 1, rate: 20, few: false }],
	byFit: [],
	recruiter: { jobs: 0, screened: 0 },
	summary: null,
});

describe('summaryInputs', () => {
	const db = tempDb();
	enableDol(db);
	const real = analyticsFor(db, '4w', NOW);
	real.tiles.activitiesThisWeek = 4;
	real.tiles.activitiesLastWeek = 5;
	const { counts, plain } = summaryInputs(real);
	const keep = (t: string) => keepParagraph(t, counts, plain);

	it('a paragraph with a number not in the input is dropped', () => {
		expect(keep('You logged 4 DOL activities, one fewer than 5.')).toBe(true);
		expect(keep('You logged 12 activities.')).toBe(false);
		expect(keep('You logged 7 activities.')).toBe(false);
	});

	it('a count one off the real one is dropped, an exact one kept', () => {
		expect(keep('You logged 5 DOL activities.')).toBe(true); // last week's
		expect(keep('You logged 8 DOL activities.')).toBe(false);
		expect(keep('You logged 17 DOL activities.')).toBe(false);
	});

	it('an advising paragraph is dropped', () => {
		expect(keep('You should apply to more boards.')).toBe(false);
		expect(keep('Keep it up.')).toBe(false);
		expect(keep("You're likely to hear back.")).toBe(false);
		expect(keep('Try more boards.')).toBe(false);
	});

	it('week dates are bare numbers only', () => {
		expect(keep('the week of Nov 9')).toBe(true);
		expect(keep('the week of Nov 8')).toBe(false);
		expect(keep('$9 more')).toBe(false);
	});

	it('the prompt holds no company, title or person', () => {
		const d = tempDb();
		const j = createJob(d, { company: 'Acme', title: 'Wrangler' }, NOW);
		const c = d.insert(contact).values({ name: 'Pat', createdAt: NOW }).returning().get();
		d.insert(jobContact).values({ jobId: j.id, contactId: c.id }).run();
		const { prompt } = summaryInputs(analyticsFor(d, '4w', NOW));
		for (const word of ['Acme', 'Wrangler', 'Pat']) expect(prompt).not.toContain(word);
	});

	it('names few groups, keys by range and week, and hashes the prompt', () => {
		const a = sample();
		a.bySource[0] = { ...(a.bySource[0] as never), few: true };
		expect(summaryInputs(a).prompt).toContain('few to compare');
		expect(summaryKey('4w', '2026-11-09')).toBe('4w:2026-11-09');
		expect(summaryInputs(a).hash).not.toBe(summaryInputs(sample()).hash);
	});

	it('a paragraph naming a fit-score band present is kept', () => {
		const a = sample();
		a.byFit = [
			{ key: 'high', label: '80–100', n: 5, replied: 2, rate: 40, few: false },
			{ key: 'low', label: 'Under 60', n: 3, replied: 1, rate: 33, few: true },
		];
		const { counts, plain } = summaryInputs(a);
		const keepA = (t: string) => keepParagraph(t, counts, plain);
		expect(
			keepA(
				'Jobs with a fit score of 80–100 had 2 replies from 5 applications, a 40% response rate.',
			),
		).toBe(true);
		expect(keepA('Jobs under 60 had 1 reply from 3 applications, too few to compare.')).toBe(true);
		// 60–79 isn't on the page, so its bounds aren't either.
		expect(keepA('Jobs with a fit score of 60–79 had 1 reply.')).toBe(false);
	});

	it('the median says how many replies it is from', () => {
		const { prompt, counts } = summaryInputs(sample());
		expect(prompt).toContain('Median days to first reply: 6 (from 1 replies)');
		expect(counts).toContain(1);
	});

	it('leaves the DOL lines and numbers out while DOL is off', () => {
		const { prompt, counts } = summaryInputs({ ...sample(), dolOn: false });
		expect(prompt).not.toMatch(/DOL/);
		expect(counts).not.toContain(4);
	});

	it('the hash does not depend on the day', () => {
		const a = sample();
		expect(summaryInputs({ ...a, today: '2026-11-13' }).hash).toBe(summaryInputs(a).hash);
	});
});
