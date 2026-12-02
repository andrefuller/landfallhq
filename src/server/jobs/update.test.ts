import { describe, expect, it } from 'vitest';
import type { JobChange, JobRow } from '../../shared/api.js';
import type { JobExtract } from './paste.js';
import { jobChanges } from './update.js';

const saved = {
	title: 'Staff Web Engineer',
	company: 'Pinecrest Media',
	location: 'Remote (US)',
	workMode: 'remote',
	salaryMin: 190000,
	salaryMax: 220000,
	applyMethod: null,
	applyTarget: null,
	description: 'Build the web app.',
	mustHaves: ['React'],
	niceToHaves: [],
} as unknown as JobRow & { company: string };

const ex = (o: Partial<JobExtract> = {}): JobExtract => ({
	title: 'Staff Web Engineer',
	company: 'Pinecrest Media',
	mustHaves: [],
	niceToHaves: [],
	...o,
});
const run = (e: Partial<JobExtract>, s = saved) => jobChanges(s, ex(e), '2026-11-23');

describe('jobChanges', () => {
	it('proposes a changed location and leaves unchanged fields out', () => {
		expect(run({ location: 'New York, NY' }).changes).toEqual([
			{ field: 'location', old: 'Remote (US)', next: 'New York, NY' },
		]);
	});

	it('ignores case and spacing differences', () => {
		expect(run({ location: ' remote (us) ' }).changes).toEqual([]);
	});

	it('never clears a field the extract leaves out', () => {
		expect(run({}).changes.find((c) => c.field === 'location')).toBeUndefined();
	});

	it('does not propose a salary whose min is above its max', () => {
		expect(run({ salaryMin: 235000 }).changes.find((c) => c.field === 'salary')).toBeUndefined();
	});

	it('one salary change keeps an end the extract omits', () => {
		expect(run({ salaryMin: 200000 }).changes).toEqual([
			{
				field: 'salary',
				old: { min: 190000, max: 220000 },
				next: { min: 200000, max: 220000 },
			},
		]);
	});

	it('how to apply is one change', () => {
		expect(run({ applyMethod: 'email', applyTarget: 'jobs@example.com' }).changes).toEqual([
			{
				field: 'apply',
				old: { method: null, target: null },
				next: { method: 'email', target: 'jobs@example.com' },
			},
		]);
	});

	const savedWeb = {
		...saved,
		applyMethod: 'web',
		applyTarget: 'https://example.com/jobs/1',
	} as typeof saved;

	it('an email target alone never rides on the saved web method', () => {
		expect(run({ applyTarget: 'jobs@example.com' }, savedWeb).changes).toEqual([
			{
				field: 'apply',
				old: { method: 'web', target: 'https://example.com/jobs/1' },
				next: { method: 'email', target: 'jobs@example.com' },
			},
		]);
	});

	it('a link with an @ in it is still read as the web method', () => {
		expect(
			run({ applyTarget: 'https://jobs.example.com/apply?ref=alex@pinecrest.co' }).changes,
		).toEqual([
			{
				field: 'apply',
				old: { method: null, target: null },
				next: { method: 'web', target: 'https://jobs.example.com/apply?ref=alex@pinecrest.co' },
			},
		]);
	});

	it('a method alone proposes no apply change', () => {
		expect(
			run({ applyMethod: 'email' }, savedWeb).changes.find((c) => c.field === 'apply'),
		).toBeUndefined();
	});

	it('a target with an explicit method keeps that method', () => {
		expect(
			run({ applyMethod: 'other', applyTarget: 'Reply to the recruiter' }, savedWeb).changes,
		).toEqual([
			{
				field: 'apply',
				old: { method: 'web', target: 'https://example.com/jobs/1' },
				next: { method: 'other', target: 'Reply to the recruiter' },
			},
		]);
	});

	it('adds only new must-haves', () => {
		expect(run({ mustHaves: ['react', '5+ years of React'] }).changes).toEqual([
			{ field: 'mustHaves', old: ['React'], added: ['5+ years of React'] },
		]);
	});

	it('drops list items over 300 characters and stops at 40 in all', () => {
		const full = { ...saved, mustHaves: Array.from({ length: 39 }, (_, i) => `Skill ${i}`) };
		const { changes } = run({ mustHaves: ['x'.repeat(301), 'New A', 'New B', 'New C'] }, full);
		const c = changes.find((x) => x.field === 'mustHaves') as Extract<
			JobChange,
			{ added: string[] }
		>;
		expect(c.added).toEqual(['New A']);
	});

	it('fills an empty description', () => {
		expect(
			run({ description: 'Lead the web team.' }, { ...saved, description: null }).changes,
		).toEqual([{ field: 'description', old: null, next: 'Lead the web team.', mode: 'fill' }]);
	});

	it("adds the recruiter's details under a dated heading", () => {
		expect(run({ description: 'Lead the web team.' }).changes).toEqual([
			{
				field: 'description',
				old: 'Build the web app.',
				next: 'From the recruiter (Nov 23):\nLead the web team.',
				mode: 'append',
			},
		]);
	});

	it('does not add a similar recruiter section twice', () => {
		const withSection = {
			...saved,
			description:
				'Build the web app.\n\nFrom the recruiter (Nov 20):\nSmall platform team of six, three rounds.',
		};
		const { changes } = run(
			{ description: 'Three rounds, small platform team of six.' },
			withSection,
		);
		expect(changes).toEqual([]);
	});

	it('leaves the description out when it would pass 50,000 characters', () => {
		const big = { ...saved, description: 'a'.repeat(49_990) };
		expect(run({ description: 'Lead the web team.' }, big).changes).toEqual([]);
	});

	it('leaves out a value over its limit', () => {
		expect(run({ title: 'T'.repeat(201) }).changes).toEqual([]);
	});

	it('flags a different job', () => {
		expect(run({ company: 'Harborline' }).mismatch).toEqual({
			title: 'Staff Web Engineer',
			company: 'Harborline',
		});
		expect(run({ title: 'Staff Web Engineer (Remote)' }).mismatch).toBeNull();
	});

	it('finds nothing new after the changes are saved', () => {
		const e = ex({
			title: 'Staff Web Platform Engineer',
			location: 'New York, NY',
			workMode: 'hybrid',
			salaryMin: 200000,
			salaryMax: 235000,
			applyMethod: 'email',
			applyTarget: 'jobs@example.com',
			mustHaves: ['5+ years of React'],
			niceToHaves: ['Design systems'],
			description: 'Lead the web team.',
		});
		const first = jobChanges(saved, e, '2026-11-23');
		expect(first.changes).toHaveLength(8);
		const after: Record<string, unknown> = { ...saved };
		for (const c of first.changes) {
			if (c.field === 'apply') {
				after.applyMethod = c.next.method;
				after.applyTarget = c.next.target;
			} else if (c.field === 'salary') {
				after.salaryMin = c.next.min;
				after.salaryMax = c.next.max;
			} else if (c.field === 'mustHaves' || c.field === 'niceToHaves') {
				after[c.field] = [...c.old, ...c.added];
			} else if (c.field === 'description') {
				after.description = c.old ? `${c.old}\n\n${c.next}` : c.next;
			} else after[c.field] = c.next;
		}
		expect(jobChanges(after as typeof saved, e, '2026-11-23').changes).toEqual([]);
	});
});
