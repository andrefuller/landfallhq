import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { InterviewRow, JobDetail, StatusRow } from '../../shared/api';
import {
	controlCount,
	filledPrimaries,
	interactive,
	isTouchSized,
	loadedRoutes,
	renderPage,
} from '../test-pages';

/**
 * The open job's page keeps to the same laws as the main pages' title rows: one loud thing in
 * view (Hick), every control 44px on a phone (Fitts), and a short list of what to do next.
 */

const applied: StatusRow = {
	id: 2,
	label: 'Applied',
	role: 'applied',
	position: 2,
	isEnd: false,
	hidden: false,
};

/** A job with something on every tab, so each tab's rows and their controls are drawn. */
const job: JobDetail = {
	id: 1,
	companyId: 1,
	title: 'Staff Engineer',
	location: 'NYC',
	workMode: 'hybrid',
	salaryMin: null,
	salaryMax: null,
	description: null,
	notes: null,
	applyMethod: 'web',
	applyTarget: null,
	source: null,
	sourceUrl: null,
	mustHaves: [],
	niceToHaves: [],
	fitScore: null,
	fitBreakdown: null,
	fitScoredAt: null,
	useCompanyColor: false,
	statusId: applied.id,
	createdAt: 0,
	updatedAt: 0,
	lastActivityAt: 0,
	status: applied,
	company: { id: 1, name: 'Acme', logoUrl: null },
	nextStep: null,
	people: [],
	lastContact: '2026-01-01',
	daysQuiet: 0,
	closedOn: null,
	history: [],
	contacts: [
		{
			id: 5,
			name: 'Pat Lee',
			title: 'Recruiter',
			company: 'Acme',
			email: 'pat@acme.test',
			otherEmails: [],
			phone: null,
			linkedinUrl: null,
			bookingUrl: null,
			notes: null,
			companyId: 1,
			createdAt: 0,
			role: 'recruiter',
		},
	],
	interactions: [
		{
			id: 6,
			summary: 'Called Pat',
			contactId: 5,
			jobId: 1,
			kind: 'call',
			channel: null,
			direction: null,
			date: '2026-11-10',
			nextSteps: null,
			createdAt: 1,
		},
	] as JobDetail['interactions'],
	tasks: [
		{
			id: 7,
			jobId: 1,
			contactId: null,
			title: 'Send portfolio',
			dueDate: '2026-12-09',
			doneAt: null,
			createdAt: 0,
		},
	],
	application: null,
	offerId: null,
};

const round: InterviewRow = {
	id: 1,
	jobId: 1,
	round: 1,
	kind: 'phone_screen',
	startsAt: '2027-11-12T19:00:00Z',
	durationMin: 30,
	location: null,
	people: null,
	prepNotes: null,
	outcome: 'pending',
	createdAt: 0,
} as InterviewRow;

const TABS = ['Summary', 'Job', 'People', 'Activity', 'Interviews', 'Tasks'];

/** The job's page as Pipeline shows it, on the given tab, with its rows drawn. */
async function openJob(tab: string) {
	const main = renderPage(
		'Pipeline',
		{
			...loadedRoutes('Pipeline'),
			'GET /api/jobs/1': () => job,
			'GET /api/jobs/1/interviews': () => ({ interviews: [round] }),
			'GET /api/contacts': () => ({ contacts: [] }),
			'GET /api/google/status': () => ({ connected: true }),
		},
		'/pipeline?job=1',
	);
	await userEvent.click(await screen.findByRole('tab', { name: tab }));
	const panel = screen.getByRole('tabpanel');
	// Each tab's rows: something it holds, drawn.
	const row = {
		Summary: 'Save notes',
		Job: 'Edit details',
		People: 'Pat Lee',
		Activity: 'Called Pat',
		Interviews: 'Round 1',
		Tasks: 'Send portfolio',
	}[tab];
	await within(panel).findAllByText(new RegExp(row as string));
	return { main, article: screen.getByRole('article') };
}

describe('the job page', () => {
	it.each(TABS)('on %s, has at most one filled primary button in view', async (tab) => {
		const { main } = await openJob(tab);
		expect(filledPrimaries(main).length).toBeLessThanOrEqual(1);
	});

	it.each(TABS)('on %s, every control is at least 44px tall on a phone', async (tab) => {
		const { article } = await openJob(tab);
		const small = interactive(article)
			.filter((el) => !isTouchSized(el))
			.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim());
		expect(small).toEqual([]);
	});

	it('split, beside your notes, lists four things to do next: Tailor, two ways in from a message, and Delete', async () => {
		const real = window.matchMedia;
		window.matchMedia = (q: string) => ({ ...real(q), matches: q === '(min-width: 80rem)' });
		onTestFinished(() => {
			window.matchMedia = real;
		});
		const { article } = await openJob('Job');
		const actions = within(article).getByRole('complementary', { name: 'Actions' });
		// The right-hand column is about you and this application: your notes are kept there too.
		const notes = within(actions).getByRole('region', { name: 'Notes & prep' });
		expect(within(notes).getByRole('textbox', { name: 'Notes' })).toBeInTheDocument();
		// The status and the fit lead the column; after them, your notes and what to do next.
		const lead = ['Status', 'Fit'].map((name) => within(actions).getByRole('region', { name }));
		const kept = [notes, ...lead];
		const next = interactive(actions).filter((el) => !kept.some((k) => k.contains(el)));
		expect(next).toHaveLength(
			controlCount(actions) - kept.reduce((n, k) => n + interactive(k).length, 0),
		);
		// One section holds them, open to start; its heading folds it.
		const [heading, ...todo] = next;
		expect(heading).toHaveAttribute('aria-expanded', 'true');
		expect(heading?.textContent?.trim()).toBe('Tailor & more');
		expect(todo.map((el) => el.textContent?.trim())).toEqual([
			'Tailor',
			'Update from text or PDF',
			'Paste a thread',
			'Delete job',
		]);
		// Logging a call is the Activity tab's own form, not a second button that opens it.
		expect(within(actions).queryByRole('button', { name: /Log a call/ })).toBeNull();
	});

	it('stacked, Summary shows the fit, your notes and Tailor & more, all open', async () => {
		const { article } = await openJob('Summary');
		const summary = within(article).getByRole('tabpanel', { name: 'Summary' });
		const notes = within(summary).getByRole('region', { name: 'Notes & prep' });
		// Outside your notes: the fit's heading and Score fit, then Tailor & more and what's in it.
		const rest = interactive(summary)
			.filter((el) => !notes.contains(el))
			.map((el) => el.textContent?.trim());
		expect(rest).toEqual([
			'Fit',
			'Score fit',
			'Tailor & more',
			'Tailor',
			'Update from text or PDF',
			'Paste a thread',
			'Delete job',
		]);
	});
});
