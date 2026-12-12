import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { InterviewRow, JobDetail, StatusRow } from '../../../shared/api';
import { MAX_CALENDAR_PUSH_FAILS } from '../../../shared/api-values';
import { todayIn, zonedIso } from '../../../shared/dates';
import { type Call, json, mockRoutes } from '../../test-api';
import { emailCard, mailRef, proposal } from '../mail/fixtures';
import { ACME_RESPONSE } from '../tailor/acme-review';
import { NORTHWIND_REVIEW } from '../threads/northwind-review';
import { JobPanel } from './JobPanel';

const TZ = 'America/New_York';
const applied: StatusRow = {
	id: 2,
	label: 'Applied',
	role: 'applied',
	position: 2,
	isEnd: false,
	hidden: false,
};
const offerStatus: StatusRow = { ...applied, id: 6, label: 'Offer', role: 'offer' };
const interviewing: StatusRow = { ...applied, id: 4, label: 'Interviewing', role: 'interviewing' };

function detail(status: StatusRow = applied): JobDetail {
	return {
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
		statusId: status.id,
		createdAt: 0,
		updatedAt: 0,
		lastActivityAt: 0,
		status,
		company: { id: 1, name: 'Acme', logoUrl: null },
		nextStep: null,
		people: [],
		lastContact: '2026-01-01',
		daysQuiet: 0,
		closedOn: null,
		history: [],
		contacts: [],
		interactions: [],
		tasks: [],
		application: null,
		offerId: null,
	};
}

const noVersions = {
	headlineOptions: [],
	baseSummary: null,
	generating: false,
	error: null,
	noBase: false,
	latest: null,
	versions: [],
};

const interactionOk = (extra: object = {}) =>
	json(201, {
		interaction: { id: 9 },
		dol: { id: 3, state: 'logged' },
		...extra,
	});

function setup(routes: Record<string, (body: unknown) => unknown> = {}) {
	const calls: Call[] = mockRoutes({
		// Check on open runs whenever a panel opens; left out of `calls` unless a test asks for it.
		'POST /api/mail/sync-sent': () => {
			calls.splice(
				calls.findIndex((c) => c.url === '/api/mail/sync-sent'),
				1,
			);
			return { skipped: 'recent' };
		},
		'GET /api/jobs/1': () => detail(),
		'GET /api/jobs/1/interviews': () => ({ interviews: [] }),
		'GET /api/contacts': () => ({ contacts: [] }),
		'POST /api/interactions': () => interactionOk(),
		'POST /api/tasks': () => json(201, { id: 1 }),
		...routes,
	});
	render(
		<MemoryRouter>
			<JobPanel jobId={1} timeZone={TZ} onClose={() => {}} onChanged={() => {}} />
		</MemoryRouter>,
	);
	return calls;
}

async function openTab(name: string) {
	await userEvent.click(await screen.findByRole('tab', { name }));
}

/** Presses the Tailor button in Tailor & more, which starts open. */
async function tailor() {
	await userEvent.click(await screen.findByRole('button', { name: 'Tailor' }));
}

/** Runs `run` with the page split in two, as on a screen 1280px or wider. */
async function wide(run: () => Promise<void>) {
	const real = window.matchMedia;
	window.matchMedia = (q: string) => ({ ...real(q), matches: q === '(min-width: 80rem)' });
	try {
		await run();
	} finally {
		window.matchMedia = real;
	}
}

describe('JobPanel', () => {
	it('split, Tailor & more folds too, open to start: Tailor, both ways in from a message, Delete', async () => {
		await wide(async () => {
			setup();
			const card = await screen.findByRole('region', { name: 'Tailor & more' });
			expect(screen.getByRole('complementary', { name: 'Actions' }).contains(card)).toBe(true);
			const [toggle, ...actions] = within(card).getAllByRole('button');
			expect(toggle).toHaveAttribute('aria-expanded', 'true');
			expect(actions.map((b) => b.textContent?.trim())).toEqual([
				'Tailor',
				'Update from text or PDF',
				'Paste a thread',
				'Delete job',
			]);
			// The only folding section split: the rest stay as they are.
			expect(screen.getAllByRole('button', { expanded: true })).toEqual([toggle]);
			await userEvent.click(toggle as HTMLElement);
			expect(toggle).toHaveAttribute('aria-expanded', 'false');
			expect(screen.queryByRole('button', { name: 'Delete job' })).toBeNull();
			await userEvent.click(toggle as HTMLElement);
			await userEvent.click(within(card).getByRole('button', { name: 'Update from text or PDF' }));
			expect(await screen.findByRole('dialog', { name: 'Update Staff Engineer' })).toBeTruthy();
		});
	});

	it('the Application card shows where it stands, not the standard answers Apply showed', async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				application: {
					date: '2026-12-08',
					method: 'Web site',
					resume: { versionId: 11, n: 1, hasPdf: true },
					cover: null,
					answers: null,
					standardAnswers: [{ label: 'Salary expectations', text: '$220K+' }],
				},
			}),
		});
		const card = await screen.findByRole('region', { name: 'Application' });
		expect(within(card).getByText('Applied Dec 8 · Web site')).toBeInTheDocument();
		expect(within(card).getByRole('link', { name: 'Resume v1 PDF' })).toBeInTheDocument();
		expect(screen.queryByText('Standard answers shown')).toBeNull();
		expect(screen.queryByText('$220K+')).toBeNull();
	});

	it('stacked, the Summary tab comes first: fit, notes and Tailor & more all open', async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				salaryMin: 215200,
				salaryMax: 245600,
				applyTarget: 'https://acme.test/apply',
			}),
		});
		const tabs = (await screen.findAllByRole('tab')).map((t) => t.textContent);
		expect(tabs).toEqual(['Summary', 'Job', 'People', 'Activity', 'Interviews', 'Tasks']);
		expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
		// Pay and where to apply stay in the header, above every tab.
		const header = screen.getByRole('heading', { level: 1 }).closest('header') as HTMLElement;
		expect(within(header).getByText('$215,200–$245,600')).toBeInTheDocument();
		expect(within(header).getByRole('link', { name: 'Apply ↗' })).toBeInTheDocument();
		const summary = screen.getByRole('tabpanel', { name: 'Summary' });
		// A section's first button is its heading.
		const toggle = (name: string) =>
			within(within(summary).getByRole('region', { name })).getAllByRole(
				'button',
			)[0] as HTMLElement;
		expect(toggle('Fit')).toHaveAttribute('aria-expanded', 'true');
		expect(toggle('Notes & prep')).toHaveAttribute('aria-expanded', 'true');
		expect(within(summary).getByRole('textbox', { name: 'Notes' })).toBeInTheDocument();
		const more = toggle('Tailor & more');
		expect(more).toHaveAttribute('aria-expanded', 'true');
		const opened = within(summary).getByRole('region', { name: 'Tailor & more' });
		expect(
			within(opened)
				.getAllByRole('button')
				.map((b) => b.textContent?.trim()),
		).toEqual([
			'Tailor & more',
			'Tailor',
			'Update from text or PDF',
			'Paste a thread',
			'Delete job',
		]);
		// Closed, it says what's inside, and its buttons are out of reach until it opens.
		await userEvent.click(more);
		expect(more).toHaveAttribute('aria-expanded', 'false');
		expect(more).toHaveTextContent('Tailor, update from text or PDF, paste a thread, delete');
		expect(screen.queryByRole('button', { name: 'Delete job' })).toBeNull();
		// No Actions column stacked: everything in it is on Summary.
		expect(screen.queryByRole('complementary', { name: 'Actions' })).toBeNull();
	});

	it("stacked, the Job tab's sections: the role and requirements fold open; the company is always shown", async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				mustHaves: ['TypeScript', 'Kafka'],
				fitScore: 50,
				fitBreakdown: {
					requirements: [
						{
							text: 'TypeScript',
							kind: 'must',
							result: 'met',
							factIds: [],
							note: '',
							downgraded: false,
						},
						{
							text: 'Kafka',
							kind: 'must',
							result: 'missing',
							factIds: [],
							note: '',
							downgraded: false,
						},
					],
				},
			}),
			'GET /api/companies/1': () => ({ id: 1, name: 'Acme', logoUrl: null }),
		});
		// The fit links to its full list on the Job tab.
		await userEvent.click(await screen.findByRole('button', { name: 'See all requirements' }));
		expect(screen.getByRole('tab', { name: 'Job' })).toHaveAttribute('aria-selected', 'true');
		const job = screen.getByRole('tabpanel', { name: 'Job' });
		const region = (name: string) => within(job).getByRole('region', { name });
		expect(within(region('About the role')).getByRole('button', { expanded: true })).toBeTruthy();
		const reqs = region('Requirements · 2');
		const reqToggle = within(reqs).getByRole('button', { expanded: true });
		// The company never folds: its size and industry are always in view.
		const company = region('Acme');
		expect(within(company).getByRole('heading', { name: 'Acme' }).closest('button')).toBeNull();
		expect(within(company).getByText('Size')).toBeVisible();
		// Closed, Requirements says how the lines fit.
		await userEvent.click(reqToggle);
		expect(reqToggle).toHaveTextContent('1 missing · 0 partly · 1 met');
	});

	it('after an update from text is saved, the page shows the saved title', async () => {
		let saved = false;
		setup({
			'GET /api/jobs/1': () => (saved ? { ...detail(), title: 'Principal Engineer' } : detail()),
			'POST /api/jobs/1/update/read': () => ({
				needText: false,
				mismatch: null,
				changes: [{ field: 'title', old: 'Staff Engineer', next: 'Principal Engineer' }],
			}),
			'POST /api/jobs/1/update/apply': () => {
				saved = true;
				return { ...detail(), title: 'Principal Engineer' };
			},
		});
		expect(await screen.findByRole('heading', { level: 1, name: 'Staff Engineer' })).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Update from text or PDF' }));
		await userEvent.type(
			await screen.findByRole('textbox', { name: "Paste the recruiter's message" }),
			'They retitled the role.',
		);
		await userEvent.click(screen.getByRole('button', { name: 'Read it' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Save 1 change' }));
		expect(
			await screen.findByRole('heading', { level: 1, name: 'Principal Engineer' }),
		).toBeTruthy();
	});

	it('stacked, the status sits under the title; split, it leads the Actions column', async () => {
		setup();
		const stacked = await screen.findByRole('region', { name: 'Status' });
		expect(stacked.closest('header')).not.toBeNull();
		cleanup();
		const real = window.matchMedia;
		window.matchMedia = (q: string) => ({ ...real(q), matches: q === '(min-width: 80rem)' });
		try {
			setup();
			const split = await screen.findByRole('region', { name: 'Status' });
			const actions = screen.getByRole('complementary', { name: 'Actions' });
			expect(actions.firstElementChild).toBe(split);
		} finally {
			window.matchMedia = real;
		}
	});

	it('split, the Job tab is the job at a glance: pay, mode, links and the description, then Edit details', async () => {
		await wide(glance);
	});

	async function glance() {
		const long = `Build the platform. ${'More detail. '.repeat(40)}`;
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				salaryMin: 215200,
				salaryMax: 245600,
				applyTarget: 'https://acme.test/apply',
				sourceUrl: 'https://acme.test/post',
				description: long,
			}),
			'PATCH /api/jobs/1': () => ({}),
		});
		const details = await screen.findByRole('region', { name: 'Job details' });
		expect(within(details).getByText('$215,200–$245,600')).toBeInTheDocument();
		expect(within(details).getByText('Hybrid')).toBeInTheDocument();
		expect(within(details).getByRole('link', { name: 'Apply ↗' })).toHaveAttribute(
			'href',
			'https://acme.test/apply',
		);
		expect(within(details).getByRole('link', { name: 'Job post ↗' })).toHaveAttribute(
			'href',
			'https://acme.test/post',
		);
		// The description shows its first lines; jsdom lays nothing out, so here nothing is hidden.
		expect(within(details).getByText(/^Build the platform\./)).toHaveClass('line-clamp-5');
		// No form until Edit details; Cancel goes back, Save goes back and says Saved.
		expect(screen.queryByLabelText('Title')).toBeNull();
		await userEvent.click(within(details).getByRole('button', { name: 'Edit details' }));
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(screen.queryByLabelText('Title')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Edit details' }));
		await userEvent.type(screen.getByLabelText('Location'), ', remote');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(await screen.findByText('Saved')).toBeInTheDocument();
		expect(screen.queryByLabelText('Title')).toBeNull();
	}

	it('Show more only when the description is clipped, whatever its length', async () => {
		const long = `Build the platform. ${'More detail. '.repeat(40)}`;
		const job = () => ({ ...detail(), description: long });
		// Wide enough that all of it fits in five lines: nothing to show more of.
		setup({ 'GET /api/jobs/1': job });
		await openTab('Job');
		const fits = await screen.findByRole('region', { name: 'Job details' });
		expect(within(fits).queryByRole('button', { name: 'Show more' })).toBeNull();
		cleanup();
		// Clipped: the clamped text is taller than its box.
		const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
		const box = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
		try {
			setup({ 'GET /api/jobs/1': job });
			await openTab('Job');
			const details = await screen.findByRole('region', { name: 'Job details' });
			const text = within(details).getByText(/^Build the platform\./);
			const more = within(details).getByRole('button', { name: 'Show more' });
			expect(more).toHaveAttribute('aria-expanded', 'false');
			await userEvent.click(more);
			expect(text).not.toHaveClass('line-clamp-5');
			const less = within(details).getByRole('button', { name: 'Show less' });
			expect(less).toHaveAttribute('aria-expanded', 'true');
			await userEvent.click(less);
			expect(text).toHaveClass('line-clamp-5');
			expect(within(details).getByRole('button', { name: 'Show more' })).toBeInTheDocument();
		} finally {
			tall.mockRestore();
			box.mockRestore();
		}
	});

	it('stacked, Edit details sits under the description, on the line with Show more', async () => {
		const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
		const box = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
		try {
			setup({
				'GET /api/jobs/1': () => ({ ...detail(), description: 'Build the platform.' }),
			});
			await openTab('Job');
			const details = await screen.findByRole('region', { name: 'Job details' });
			const text = within(details).getByText('Build the platform.');
			const edit = within(details).getByRole('button', { name: 'Edit details' });
			const more = within(details).getByRole('button', { name: 'Show more' });
			expect(text.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
			expect(edit.closest('div')?.parentElement).toBe(more.parentElement);
		} finally {
			tall.mockRestore();
			box.mockRestore();
		}
	});

	it('stacked, with no description, Edit details follows "No description yet."', async () => {
		setup({ 'GET /api/jobs/1': () => ({ ...detail(), description: null }) });
		await openTab('Job');
		const details = await screen.findByRole('region', { name: 'Job details' });
		const none = within(details).getByText('No description yet.');
		const edit = within(details).getByRole('button', { name: 'Edit details' });
		expect(none.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('split, Edit details stays on the facts line above the description', async () => {
		await wide(async () => {
			setup({ 'GET /api/jobs/1': () => ({ ...detail(), description: 'Build the platform.' }) });
			const details = await screen.findByRole('region', { name: 'Job details' });
			const text = within(details).getByText('Build the platform.');
			const edit = within(details).getByRole('button', { name: 'Edit details' });
			expect(text.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
		});
	});

	it('a short description is never clipped, and has no Show more', async () => {
		const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(40);
		const box = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
		try {
			setup({ 'GET /api/jobs/1': () => ({ ...detail(), description: 'Short role.' }) });
			await openTab('Job');
			const details = await screen.findByRole('region', { name: 'Job details' });
			expect(within(details).getByText('Short role.')).toBeInTheDocument();
			expect(within(details).queryByRole('button', { name: /Show (more|less)/ })).toBeNull();
		} finally {
			tall.mockRestore();
			box.mockRestore();
		}
	});

	it('splits the page: the job on the left, you and the application on the right', async () => {
		const real = window.matchMedia;
		window.matchMedia = (q: string) => ({ ...real(q), matches: q === '(min-width: 80rem)' });
		try {
			setup({
				'GET /api/jobs/1': () => ({
					...detail(),
					mustHaves: ['TypeScript'],
					fitScore: 100,
					fitBreakdown: {
						requirements: [
							{
								text: 'TypeScript',
								kind: 'must',
								result: 'met',
								factIds: [],
								note: '',
								downgraded: false,
							},
						],
					},
				}),
			});
			const overview = await screen.findByRole('tabpanel', { name: 'Job' });
			const actions = screen.getByRole('complementary', { name: 'Actions' });
			// Left: the job's details, its requirements (marked) and the company.
			expect(within(overview).getByRole('region', { name: 'Job details' })).toBeInTheDocument();
			const reqs = within(overview).getByRole('region', { name: 'Requirements' });
			expect(within(reqs).getByText('Met:')).toBeInTheDocument();
			// Right: the fit in brief, and your notes, which no longer sit among the job's details.
			expect(within(actions).getByRole('region', { name: 'Fit 100' })).toBeInTheDocument();
			expect(within(actions).getByRole('textbox', { name: 'Notes' })).toBeInTheDocument();
			expect(within(overview).queryByRole('textbox', { name: 'Notes' })).toBeNull();
			expect(within(overview).queryByRole('region', { name: /^Fit/ })).toBeNull();
		} finally {
			window.matchMedia = real;
		}
	});

	it('stacked, the fit summary leads the Summary tab, once', async () => {
		setup();
		const summary = await screen.findByRole('tabpanel', { name: 'Summary' });
		const fit = within(summary).getByRole('region', { name: 'Fit' });
		expect(summary.firstElementChild?.firstElementChild).toBe(fit);
		expect(screen.getAllByRole('region', { name: 'Fit' })).toHaveLength(1);
	});

	it('shows Offer details when the job has an offer', async () => {
		setup({ 'GET /api/jobs/1': () => ({ ...detail(offerStatus), offerId: 5 }) });
		expect(await screen.findByRole('link', { name: 'Offer details' })).toHaveAttribute(
			'href',
			'/offers',
		);
		expect(screen.queryByRole('button', { name: 'Add offer details' })).not.toBeInTheDocument();
	});

	it('Offer details for a past job opens the offers with past shown', async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail({ ...offerStatus, isEnd: true, role: null }),
				offerId: 5,
			}),
		});
		expect(await screen.findByRole('link', { name: 'Offer details' })).toHaveAttribute(
			'href',
			'/offers?past=1',
		);
	});

	it('offers Add offer details in the Offer status', async () => {
		const calls = setup({
			'GET /api/jobs/1': () => detail(offerStatus),
			'POST /api/offers': () => json(201, { id: 5 }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Add offer details' }));
		await userEvent.type(screen.getByLabelText('Base salary, per year'), '210k');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await vi.waitFor(() =>
			expect(calls).toContainEqual({
				method: 'POST',
				url: '/api/offers',
				body: { kind: 'offer', jobId: 1, baseSalary: 210000, vestYears: 4, cliffMonths: 12 },
			}),
		);
	});

	it("shows the application's pinned versions on the Overview", async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				application: {
					date: '2026-11-01',
					method: 'Web site',
					resume: { versionId: 11, n: 2, hasPdf: true },
					cover: null,
					answers: null,
					standardAnswers: null,
				},
			}),
		});
		const card = await screen.findByRole('region', { name: 'Application' });
		expect(within(card).getByText('Applied Nov 1 · Web site')).toBeInTheDocument();
		expect(
			within(card).getByRole('link', { name: 'Resume v2 (opens in a new tab)' }),
		).toHaveAttribute('href', '/api/versions/11/print');
		expect(within(card).getByRole('link', { name: 'Resume v2 PDF' })).toHaveAttribute(
			'href',
			'/api/versions/11/pdf',
		);
	});

	it('shows no Application card before they apply', async () => {
		setup();
		await screen.findByLabelText('Notes');
		expect(screen.queryByRole('region', { name: 'Application' })).toBeNull();
	});

	it('shows neither offer link outside the Offer status', async () => {
		setup();
		await screen.findByLabelText('Notes');
		expect(screen.queryByText(/offer details/i)).not.toBeInTheDocument();
	});

	it('Save says Saving… while it saves, and Saved flashes once it lands', async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		setup({
			'PATCH /api/jobs/1': async () => {
				await gate;
				return {};
			},
		});
		await openTab('Job');
		await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
		await userEvent.type(screen.getByLabelText('Location'), ', remote');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
		release();
		expect(await screen.findByText('Saved')).toHaveAttribute('data-pulse', 'ok');
	});

	it('Notes saved flashes once it lands', async () => {
		setup({ 'PATCH /api/jobs/1': () => ({}) });
		await userEvent.type(await screen.findByLabelText('Notes'), 'Call back Friday');
		await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
		expect(await screen.findByText('Notes saved')).toHaveAttribute('data-pulse', 'ok');
	});

	it('saves job notes from the Overview via PATCH', async () => {
		const calls = setup({ 'PATCH /api/jobs/1': () => ({}) });
		await userEvent.type(await screen.findByLabelText('Notes'), 'Call back Friday');
		await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
		expect(await screen.findByText('Notes saved')).toBeInTheDocument();
		expect(calls).toEqual([
			{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'Call back Friday' } },
		]);
	});

	it('clicking Save after editing notes sends exactly one PATCH', async () => {
		const calls = setup({ 'PATCH /api/jobs/1': () => ({}) });
		await userEvent.type(await screen.findByLabelText('Notes'), 'Once');
		await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
		expect(await screen.findByText('Notes saved')).toBeInTheDocument();
		expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
	});

	it('an edit made while a save is in flight is sent next and kept in the field', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let n = 0;
		const calls = setup({
			'PATCH /api/jobs/1': async () => {
				n += 1;
				if (n === 1) await held;
				return {};
			},
		});
		const box = await screen.findByLabelText('Notes');
		await userEvent.type(box, 'A');
		await userEvent.tab(); // blur starts the first save, held
		await userEvent.type(box, 'B');
		await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
		release();
		expect(await screen.findByText('Notes saved')).toBeInTheDocument();
		expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
			{ notes: 'A' },
			{ notes: 'AB' },
		]);
		expect(box).toHaveValue('AB');
	});

	it("switching jobs mid-save never writes one job's notes to the other", async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const two = { ...detail(), id: 2, title: 'Other job', notes: 'Job two notes' };
		const calls = mockRoutes({
			'GET /api/jobs/1': () => detail(),
			'GET /api/jobs/1/interviews': () => ({ interviews: [] }),
			'GET /api/jobs/2': () => two,
			'GET /api/jobs/2/interviews': () => ({ interviews: [] }),
			'PATCH /api/jobs/1': async () => {
				await held;
				return {};
			},
			'PATCH /api/jobs/2': () => ({}),
		});
		const ui = (id: number) => (
			<MemoryRouter>
				<JobPanel jobId={id} timeZone={TZ} onClose={() => {}} onChanged={() => {}} />
			</MemoryRouter>
		);
		const { rerender } = render(ui(1));
		await userEvent.type(await screen.findByLabelText('Notes'), 'One');
		await userEvent.tab(); // save for job 1, held
		rerender(ui(2));
		await vi.waitFor(() => expect(screen.getByLabelText('Notes')).toHaveValue('Job two notes'));
		release();
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.getByLabelText('Notes')).toHaveValue('Job two notes');
		expect(calls.filter((c) => c.method === 'PATCH')).toEqual([
			{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'One' } },
		]);
	});

	it('typing during the reload after a save shows no "Notes saved"', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let gets = 0;
		setup({
			'GET /api/jobs/1': async () => {
				gets += 1;
				if (gets === 1) return detail();
				await held;
				return { ...detail(), notes: 'A' };
			},
			'PATCH /api/jobs/1': () => ({}),
		});
		const box = await screen.findByLabelText('Notes');
		await userEvent.type(box, 'A');
		await userEvent.tab(); // saves 'A', then reloads the job (held)
		await vi.waitFor(() => expect(gets).toBe(2));
		await userEvent.type(box, 'B');
		release();
		await vi.waitFor(() => expect(gets).toBe(2));
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.queryByText('Notes saved')).toBeNull();
		expect(box).toHaveValue('AB');
	});

	it('saves notes on blur', async () => {
		const calls = setup({ 'PATCH /api/jobs/1': () => ({}) });
		await userEvent.type(await screen.findByLabelText('Notes'), 'On blur');
		await userEvent.tab();
		expect(await screen.findByText('Notes saved')).toBeInTheDocument();
		expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'On blur' } }]);
	});

	it('tabbing through notes without a change sends nothing and shows no "Notes saved"', async () => {
		const calls = setup();
		await userEvent.click(await screen.findByLabelText('Notes'));
		await userEvent.tab();
		expect(calls).toEqual([]);
		expect(screen.queryByText('Notes saved')).toBeNull();
	});

	it('shows the channel and direction on an interaction in Activity', async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				interactions: [
					{
						id: 5,
						contactId: null,
						jobId: 1,
						kind: 'message',
						channel: 'linkedin',
						direction: 'inbound',
						date: '2027-01-10',
						summary: 'Reached out',
						nextSteps: null,
						createdAt: 1,
					},
				],
			}),
		});
		await openTab('Activity');
		expect(await screen.findByText('LinkedIn · inbound')).toBeInTheDocument();
	});

	it('Delete on an Activity entry asks first, deletes it and reloads; a DOL-logged one says why not', async () => {
		const entry = {
			contactId: null,
			jobId: 1,
			kind: 'note',
			channel: null,
			direction: null,
			date: '2027-01-10',
			nextSteps: null,
			createdAt: 1,
		};
		let interactions = [
			{ ...entry, id: 5, summary: 'Sent resume v4' },
			{ ...entry, id: 6, summary: 'Logged for DOL' },
		];
		const calls = setup({
			'GET /api/jobs/1': () => ({ ...detail(), interactions }),
			'DELETE /api/interactions/5': () => {
				interactions = interactions.filter((i) => i.id !== 5);
				return new Response(null, { status: 204 });
			},
			'DELETE /api/interactions/6': () => json(409, { error: 'dol_logged' }),
		});
		const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
		await openTab('Activity');
		const first = (await screen.findByText('Sent resume v4')).closest('li') as HTMLElement;
		const del = within(first).getByRole('button', { name: /^Delete: Note, / });
		await userEvent.click(del);
		expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
		await userEvent.click(del);
		expect(ask).toHaveBeenLastCalledWith(
			expect.stringMatching(/^Delete “Note, .*” from Activity\? This can't be undone\.$/),
		);
		await waitFor(() => expect(screen.queryByText('Sent resume v4')).toBeNull());
		const logged = screen.getByText('Logged for DOL').closest('li') as HTMLElement;
		await userEvent.click(within(logged).getByRole('button', { name: /^Delete: / }));
		expect(
			await within(logged).findByText(
				'This is logged for DOL. Delete that row on the DOL page first.',
			),
		).toBeInTheDocument();
		ask.mockRestore();
	});

	it('lists email interactions in Activity with Open in Gmail', async () => {
		const email = {
			contactId: null,
			jobId: 1,
			kind: 'email',
			channel: 'email',
			nextSteps: null,
			createdAt: 1,
		};
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				interactions: [
					{
						...email,
						id: 6,
						direction: 'inbound',
						date: '2026-11-08',
						summary: 'Re: Staff Engineer: next steps',
						mail: {
							threadId: '18c2f0a1b2',
							fromName: 'Recruiting',
							fromEmail: 'r@acme.example',
							summary: 'Asks for a phone screen.',
							attachments: null,
						},
					},
					{
						...email,
						id: 7,
						direction: 'outbound',
						date: '2026-10-13',
						summary: 'Staff Engineer application',
						mail: {
							threadId: '18c2f0a1b3',
							fromName: 'Renée',
							fromEmail: 'me@example.com',
							summary: null,
							attachments: [],
						},
					},
				],
			}),
		});
		await openTab('Activity');
		const inbound = (await screen.findByText('Email from Recruiting')).closest('li') as HTMLElement;
		expect(within(inbound).getByText('Re: Staff Engineer: next steps')).toBeInTheDocument();
		expect(within(inbound).getByText('Asks for a phone screen.')).toBeInTheDocument();
		const link = within(inbound).getByRole('link', { name: /Open in Gmail/ });
		expect(link).toHaveAttribute('href', 'https://mail.google.com/mail/u/0/#all/18c2f0a1b2');
		expect(link).toHaveAttribute('target', '_blank');
		const outbound = screen.getByText('You emailed').closest('li') as HTMLElement;
		expect(within(outbound).getByRole('link', { name: /Open in Gmail/ })).toHaveAttribute(
			'href',
			'https://mail.google.com/mail/u/0/#all/18c2f0a1b3',
		); // Checked and empty says so; not yet checked says nothing.
		expect(within(outbound).getByText('No attachments')).toBeInTheDocument();
		expect(within(inbound).queryByText('No attachments')).toBeNull();
		expect(within(inbound).queryByRole('list', { name: 'Attachments' })).toBeNull();
	});

	it('an email deleted from Gmail says so, never "No attachments", and has no Gmail link', async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				interactions: [
					{
						id: 9,
						contactId: null,
						jobId: 1,
						kind: 'email',
						channel: 'email',
						direction: 'outbound',
						date: '2026-11-17',
						summary: 'Thank you for the phone screen',
						nextSteps: null,
						createdAt: 1,
						mail: {
							threadId: 't9',
							fromName: 'Renée',
							fromEmail: 'me@example.com',
							summary: null,
							attachments: null,
							deletedFromGmail: true,
						},
					},
				],
			}),
		});
		await openTab('Activity');
		const sent = (await screen.findByText('You emailed')).closest('li') as HTMLElement;
		expect(within(sent).getByText('Deleted from Gmail')).toBeInTheDocument();
		expect(within(sent).queryByText('No attachments')).toBeNull();
		expect(within(sent).queryByRole('link', { name: /Open in Gmail/ })).toBeNull();
	});

	it('lists the files that went with an email, so a sent resume shows', async () => {
		setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				interactions: [
					{
						id: 8,
						contactId: null,
						jobId: 1,
						kind: 'email',
						channel: 'email',
						direction: 'outbound',
						date: '2026-11-17',
						summary: 'Thank you for the phone screen',
						nextSteps: null,
						createdAt: 1,
						mail: {
							threadId: 't9',
							fromName: 'Renée',
							fromEmail: 'me@example.com',
							summary: null,
							attachments: ['Renee Ellis resume v4.pdf', 'Portfolio.pdf'],
						},
					},
				],
			}),
		});
		await openTab('Activity');
		const sent = (await screen.findByText('You emailed')).closest('li') as HTMLElement;
		const files = within(sent).getByRole('list', { name: 'Attachments' });
		expect(
			within(files)
				.getAllByRole('listitem')
				.map((li) => li.textContent),
		).toEqual(['Renee Ellis resume v4.pdf', 'Portfolio.pdf']);
		expect(within(sent).queryByText('No attachments')).toBeNull();
	});

	it("shows this job's email cards (Today's From your email card), and confirming one reloads the job", async () => {
		let loads = 0;
		const mine = emailCard({
			mail: { ...mailRef({ id: 1, subject: 'Scheduling your panel' }), interviewId: null },
			job: { id: 1, title: 'Staff Engineer', company: 'Acme', logoUrl: null },
			done: [proposal({ id: 2, kind: 'link_round', state: 'applied', jobId: 1 })],
			ask: [
				proposal({
					id: 3,
					kind: 'task',
					payload: { title: 'Send availability' },
					jobId: 1,
				}),
			],
		});
		// Another job's email, and one with nothing waiting: neither shows on this job.
		const other = emailCard({
			mail: { ...mailRef({ id: 5, subject: 'Another job' }), interviewId: null },
			ask: [proposal({ id: 6 })],
		});
		const quiet = emailCard({
			mail: { ...mailRef({ id: 7, subject: 'Nothing to confirm' }), interviewId: null },
			job: mine.job,
		});
		const calls = setup({
			'GET /api/jobs/1': () => {
				loads++;
				return detail();
			},
			'GET /api/mail/cards': () => ({ cards: loads > 1 ? [] : [mine, other, quiet] }),
			'POST /api/mail/1/confirm': () => ({ ...mine, ask: [] }),
		});
		const block = await screen.findByRole('region', { name: 'From your email' });
		expect(within(block).getByText('Scheduling your panel')).toBeInTheDocument();
		// In the main column, above the tabs: never in the narrow Actions column.
		expect(block.closest('aside')).toBeNull();
		expect(
			block.compareDocumentPosition(screen.getByRole('tablist')) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(within(block).queryByText('Another job')).not.toBeInTheDocument();
		expect(within(block).queryByText('Nothing to confirm')).not.toBeInTheDocument();
		// The current card: Done for you with Undo, and Your OK with the task editable in place.
		expect(within(block).getByText('Done for you')).toBeInTheDocument();
		expect(within(block).getByRole('textbox', { name: 'Task title' })).toHaveValue(
			'Send availability',
		);
		await userEvent.click(within(block).getByRole('button', { name: 'Confirm 1' }));
		expect(calls).toContainEqual({
			method: 'POST',
			url: '/api/mail/1/confirm',
			body: { items: [{ id: 3 }] },
		});
		await vi.waitFor(() => expect(loads).toBe(2));
		await vi.waitFor(() =>
			expect(screen.queryByRole('region', { name: 'From your email' })).not.toBeInTheDocument(),
		);
	});

	it('confirming an offer reloads the job while the card plays and keeps its follow-up; Escape only skips', async () => {
		let loads = 0;
		const card = emailCard({
			mail: { ...mailRef({ id: 1, subject: 'Your offer' }), interviewId: null },
			job: { id: 1, title: 'Staff Engineer', company: 'Acme', logoUrl: null },
			ask: [proposal({ id: 4, kind: 'status', payload: { statusRole: 'offer' }, jobId: 1 })],
		});
		setup({
			'GET /api/jobs/1': () => {
				loads++;
				return detail(loads > 1 ? offerStatus : interviewing);
			},
			'GET /api/mail/cards': () => ({ cards: loads > 1 ? [] : [card] }),
			'POST /api/mail/1/confirm': () => ({ ...card, ask: [] }),
		});
		const block = await screen.findByRole('region', { name: 'From your email' });
		await userEvent.click(within(block).getByRole('button', { name: 'Confirm 1' }));
		// Spoken from inside the job page: no ancestor is hidden (spec §5).
		// The region comes first, empty; its text follows in an effect.
		await waitFor(() =>
			expect(screen.getByTestId('offer-announce')).toHaveTextContent(
				'Offer: Staff Engineer at Acme',
			),
		);
		const said = screen.getByTestId('offer-announce');
		expect(said).toHaveAttribute('role', 'status');
		for (let el: Element | null = said; el; el = el.parentElement) {
			expect(el.getAttribute('aria-hidden')).not.toBe('true');
		}
		// The job reloads at once: its status reads Offer while the card still plays.
		const header = screen.getByRole('region', { name: 'Status' });
		await vi.waitFor(() => expect(within(header).getByText('Offer')).toBeInTheDocument());
		expect(screen.getByRole('region', { name: 'From your email' })).toBeInTheDocument();
		// Mid-moment, the first Escape skips to the end; the job stays open.
		await userEvent.keyboard('{Escape}');
		expect(screen.getByRole('article', { name: 'Staff Engineer' })).toBeInTheDocument();
		expect(
			await screen.findByText('Offer from Acme. Add the numbers to compare it.'),
		).toBeInTheDocument();
		// One Add offer details while the follow-up is open: the follow-up's, not the Overview's too.
		expect(screen.getAllByRole('button', { name: 'Add offer details' })).toHaveLength(1);
		await userEvent.click(screen.getByRole('button', { name: 'Later' }));
		await vi.waitFor(() =>
			expect(screen.queryByRole('region', { name: 'From your email' })).not.toBeInTheDocument(),
		);
		// Later: the Overview's own button is back for a job in Offer without one.
		expect(screen.getAllByRole('button', { name: 'Add offer details' })).toHaveLength(1);
	});

	it('Activity shows applied mail items from the last 7 days with Undo', async () => {
		let loads = 0;
		const now = Date.now();
		const item = (
			id: number,
			kind: string,
			payload: object,
			createdAt: number,
			state = 'applied',
			decidedAt = createdAt,
		) => ({
			id,
			kind,
			payload,
			state,
			jobId: 1,
			job: { title: 'Staff Engineer', company: 'Acme' },
			mail: {
				id: 1,
				gmailId: 'g',
				threadId: 't',
				fromName: 'Pat',
				fromEmail: 'pat@acme.example',
				subject: 'Prep for your panel',
				date: createdAt,
				summary: null,
			},
			createdAt,
			decidedAt,
		});
		const calls = setup({
			'GET /api/jobs/1': () => {
				loads++;
				return detail();
			},
			'GET /api/proposals?state=applied&jobId=1': () => ({
				proposals: [
					item(
						4,
						'fill_contact',
						{ contactId: 2, name: 'Theo Marchetti', fields: { email: 'j@acme.example' } },
						now - 3600_000,
					),
					item(5, 'link_round', { interviewId: 9, round: 3, startsAt: null }, now - 9 * 86_400_000),
				],
			}),
			'GET /api/proposals?state=confirmed&jobId=1': () => ({
				proposals: [
					// Suggested 9 days ago, confirmed 2 days ago: it is shown, and can still be undone.
					item(
						6,
						'task',
						{ title: 'Send availability' },
						now - 9 * 86_400_000,
						'confirmed',
						now - 2 * 86_400_000,
					),
				],
			}),
			'POST /api/proposals/4/undo': () => ({}),
			'POST /api/proposals/6/undo': () => json(409, { error: 'no_undo' }),
		});
		await openTab('Activity');
		expect(await screen.findByText("Filled in Theo Marchetti's email")).toBeInTheDocument();
		expect(screen.getByText('Added task: Send availability')).toBeInTheDocument();
		// Older than 7 days: not shown.
		expect(screen.queryByText(/Linked to round 3/)).not.toBeInTheDocument();
		expect(screen.getAllByText('From the email: Prep for your panel')).toHaveLength(2);

		await userEvent.click(screen.getByRole('button', { name: /^Undo: Added task/ }));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'This was confirmed before the app could undo it; change it by hand.',
		);
		await userEvent.click(screen.getByRole('button', { name: /^Undo: Filled in/ }));
		expect(calls).toContainEqual({ method: 'POST', url: '/api/proposals/4/undo', body: undefined });
		await vi.waitFor(() => expect(loads).toBe(2));
	});

	it('edits must-haves from the Job tab and PATCHes the list', async () => {
		const calls = setup({
			'GET /api/jobs/1': () => ({ ...detail(), mustHaves: ['TypeScript'] }),
			'PATCH /api/jobs/1': () => ({}),
		});
		await openTab('Job');
		expect(await screen.findByText('TypeScript')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Edit requirements' }));
		await userEvent.type(screen.getByLabelText('Add a must-have'), 'Postgres{Enter}');
		expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
			mustHaves: ['TypeScript', 'Postgres'],
		});
	});

	it('two quick must-have adds before the first save lands keep both', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let n = 0;
		const calls = setup({
			'PATCH /api/jobs/1': async () => {
				n += 1;
				if (n === 1) await held;
				return {};
			},
		});
		await openTab('Job');
		await userEvent.click(await screen.findByRole('button', { name: 'Edit requirements' }));
		const box = screen.getByLabelText('Add a must-have');
		await userEvent.type(box, 'A{Enter}');
		await userEvent.type(box, 'B{Enter}');
		release();
		await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2));
		expect(calls[1]?.body).toEqual({ mustHaves: ['A', 'B'] });
		expect(screen.getByRole('button', { name: 'Remove A' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Remove B' })).toBeInTheDocument();
	});

	it('a notes save that reloads the job keeps unsaved Job tab edits', async () => {
		let stamp = 0;
		setup({
			'GET /api/jobs/1': () => ({ ...detail(), updatedAt: stamp }),
			'PATCH /api/jobs/1': () => {
				stamp += 1;
				return {};
			},
		});
		await openTab('Job');
		await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
		const title = screen.getByLabelText('Title');
		await userEvent.clear(title);
		await userEvent.type(title, 'Principal Engineer');
		await openTab('Summary');
		await userEvent.type(screen.getByLabelText('Notes'), 'Call back');
		await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
		expect(await screen.findByText('Notes saved')).toBeInTheDocument();
		await openTab('Job');
		expect(screen.getByLabelText('Title')).toHaveValue('Principal Engineer');
	});

	it('Counts for DOL defaults on for call and is disabled for note', async () => {
		setup();
		await openTab('Activity');
		const dol = await screen.findByRole('checkbox', { name: 'Counts for DOL' });
		expect(screen.getByLabelText('Kind')).toHaveValue('call');
		expect(dol).toBeChecked();
		expect(dol).toBeEnabled();

		await userEvent.selectOptions(screen.getByLabelText('Kind'), 'note');
		expect(dol).not.toBeChecked();
		expect(dol).toBeDisabled();

		await userEvent.selectOptions(screen.getByLabelText('Kind'), 'message');
		expect(dol).not.toBeChecked();
		expect(dol).toBeEnabled();

		await userEvent.selectOptions(screen.getByLabelText('Kind'), 'meeting');
		expect(dol).toBeChecked();
	});

	it('logging a call posts countsForDol true and shows "Logged for DOL"', async () => {
		const calls = setup();
		await openTab('Activity');
		await userEvent.type(
			await screen.findByRole('textbox', { name: 'Summary' }),
			'Talked to the recruiter',
		);
		await userEvent.type(screen.getByLabelText('Result'), 'Moving to screen');
		await userEvent.click(screen.getByRole('button', { name: 'Log activity' }));
		expect(await screen.findByText('Logged for DOL')).toBeInTheDocument();
		expect(calls).toEqual([
			{
				method: 'POST',
				url: '/api/interactions',
				body: {
					jobId: 1,
					kind: 'call',
					date: todayIn(TZ),
					summary: 'Talked to the recruiter',
					countsForDol: true,
					result: 'Moving to screen',
				},
			},
		]);
	});

	it('"With" picks a linked person so the DOL row gets their name', async () => {
		const calls = setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				contacts: [
					{
						id: 5,
						name: 'Pat Lee',
						title: 'Recruiter',
						company: 'Acme',
						email: 'pat@acme.test',
						phone: null,
						linkedinUrl: null,
						notes: null,
						createdAt: 0,
						role: 'recruiter',
					},
				],
			}),
		});
		await openTab('Activity');
		const withSelect = await screen.findByLabelText('With');
		expect(withSelect).toHaveValue('');
		await userEvent.selectOptions(withSelect, 'Pat Lee');
		await userEvent.type(screen.getByRole('textbox', { name: 'Summary' }), 'Call');
		await userEvent.click(screen.getByRole('button', { name: 'Log activity' }));
		await screen.findByText('Logged for DOL');
		expect(calls[0]?.body).toMatchObject({ jobId: 1, contactId: 5, kind: 'call' });
	});

	it('"With" is hidden when no one is linked', async () => {
		setup();
		await openTab('Activity');
		await screen.findByRole('textbox', { name: 'Summary' });
		expect(screen.queryByLabelText('With')).toBeNull();
	});

	it('suggestedTask prompt adds a task only on Add', async () => {
		const calls = setup({
			'POST /api/interactions': () => interactionOk({ suggestedTask: { title: 'Send portfolio' } }),
		});
		await openTab('Activity');

		const log = async () => {
			await userEvent.type(await screen.findByRole('textbox', { name: 'Summary' }), 'Call');
			await userEvent.type(screen.getByLabelText('Next steps'), 'Send portfolio');
			await userEvent.click(screen.getByRole('button', { name: 'Log activity' }));
			return screen.findByText('Add task: Send portfolio?');
		};

		await log();
		await userEvent.click(screen.getByRole('button', { name: 'Skip' }));
		expect(screen.queryByText('Add task: Send portfolio?')).toBeNull();
		expect(calls.filter((c) => c.url === '/api/tasks')).toEqual([]);

		await log();
		await userEvent.click(screen.getByRole('button', { name: 'Add' }));
		await vi.waitFor(() =>
			expect(calls.filter((c) => c.url === '/api/tasks')).toEqual([
				{ method: 'POST', url: '/api/tasks', body: { title: 'Send portfolio', jobId: 1 } },
			]),
		);
		expect(screen.queryByText('Add task: Send portfolio?')).toBeNull();
	});

	it('adding an interview round shows round number and Interviewing status', async () => {
		let rounds: InterviewRow[] = [];
		let status = applied;
		const calls = setup({
			'GET /api/jobs/1': () => detail(status),
			'GET /api/jobs/1/interviews': () => ({ interviews: rounds }),
			'POST /api/jobs/1/interviews': (body) => {
				const b = body as { kind: InterviewRow['kind']; startsAt: string };
				rounds = [
					{
						id: 7,
						jobId: 1,
						round: 1,
						kind: b.kind,
						startsAt: b.startsAt,
						durationMin: 60,
						location: null,
						people: null,
						prepNotes: null,
						outcome: 'pending',
						createdAt: 0,
					},
				];
				status = interviewing;
				return json(201, rounds[0]);
			},
		});
		const header = await screen.findByRole('region', { name: 'Status' });
		expect(within(header).getByText('Applied')).toBeInTheDocument();

		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Add round' }));
		await userEvent.selectOptions(screen.getByLabelText('Type'), 'technical');
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-10T14:00');
		await userEvent.click(screen.getByRole('button', { name: 'Save round' }));

		expect(await screen.findByText(/Round 1/)).toBeInTheDocument();
		expect(await within(header).findByText('Interviewing')).toBeInTheDocument();
		const post = calls.find((c) => c.url === '/api/jobs/1/interviews');
		expect(post?.body).toEqual({
			kind: 'technical',
			durationMin: 60,
			startsAt: zonedIso('2026-11-10', '14:00', TZ),
		});
	});
});

describe('JobPanel: interviews in Google Calendar', () => {
	const round = (o: Partial<InterviewRow>): InterviewRow => ({
		id: 1,
		jobId: 1,
		round: 1,
		kind: 'phone_screen',
		startsAt: '2026-11-12T19:00:00Z',
		durationMin: 30,
		location: null,
		people: null,
		prepNotes: null,
		outcome: 'pending',
		createdAt: 0,
		...o,
	});

	const connected = (on: boolean) => ({ 'GET /api/google/status': () => ({ connected: on }) });

	it('badges each round Added, Linked or Not in calendar', async () => {
		setup({
			...connected(true),
			'GET /api/jobs/1': () => detail(applied),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					round({ id: 1, round: 1, calendarEventId: 'ev1', calendarOwned: true }),
					round({
						id: 2,
						round: 2,
						kind: 'technical',
						calendarEventId: 'rec',
						calendarOwned: false,
					}),
					round({ id: 3, round: 3, kind: 'onsite', calendarEventId: null, calendarOwned: false }),
				],
			}),
		});
		await openTab('Interviews');
		const item = async (name: RegExp) =>
			(await screen.findByText(name)).closest('li') as HTMLElement;
		expect(within(await item(/Round 1/)).getByText('Added')).toBeInTheDocument();
		const linked = await item(/Round 2/);
		expect(within(linked).getByText('Linked')).toBeInTheDocument();
		expect(
			within(linked).getByText(
				"Linked to the recruiter's invite in your calendar. It follows that event and never edits it.",
			),
		).toBeInTheDocument();
		expect(within(await item(/Round 3/)).getByText('Not in calendar')).toBeInTheDocument();
	});

	it('shows no calendar badge on a round without an event while Google is not connected', async () => {
		setup({
			...connected(false),
			'GET /api/jobs/1': () => detail(applied),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					round({ id: 1, calendarDirty: true }),
					round({ id: 2, round: 2, calendarFailCount: MAX_CALENDAR_PUSH_FAILS }),
					round({ id: 3, round: 3, calendarEventId: 'ev1', calendarOwned: true }),
				],
			}),
		});
		await openTab('Interviews');
		expect(await screen.findByText('Added')).toBeInTheDocument();
		expect(screen.queryByText('Adding to calendar…')).not.toBeInTheDocument();
		expect(screen.queryByText('Not in calendar')).not.toBeInTheDocument();
		expect(screen.queryByText("Couldn't add to calendar")).not.toBeInTheDocument();
	});

	it('says a round is being added, or could not be added, to the calendar', async () => {
		setup({
			...connected(true),
			'GET /api/jobs/1': () => detail(applied),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					round({ id: 1, round: 1, calendarDirty: true, calendarFailCount: 1 }),
					round({
						id: 2,
						round: 2,
						calendarDirty: true,
						calendarFailCount: MAX_CALENDAR_PUSH_FAILS,
					}),
				],
			}),
		});
		await openTab('Interviews');
		const item = async (name: RegExp) =>
			(await screen.findByText(name)).closest('li') as HTMLElement;
		expect(within(await item(/Round 1/)).getByText('Adding to calendar…')).toBeInTheDocument();
		const failed = within(await item(/Round 2/)).getByText("Couldn't add to calendar");
		expect(failed.closest('[data-slot="badge"]')).toHaveClass('text-warn');
	});

	it('says under a round when it was removed from Google Calendar, in the time zone', async () => {
		setup({
			...connected(true),
			'GET /api/jobs/1': () => detail(applied),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					// 03:00 UTC on the 6th is still the 5th in New York.
					round({
						id: 1,
						outcome: 'cancelled',
						calendarRemovedAt: Date.parse('2026-11-06T03:00:00Z'),
					}),
					round({ id: 2, round: 2, outcome: 'cancelled' }),
				],
			}),
		});
		await openTab('Interviews');
		const item = async (name: RegExp) =>
			(await screen.findByText(name)).closest('li') as HTMLElement;
		const line = within(await item(/Round 1/)).getByText(
			'Removed from Google Calendar on 2026-11-05',
		);
		expect(line).toHaveClass('text-small', 'text-muted-foreground');
		expect(within(await item(/Round 2/)).queryByText(/Removed from Google Calendar/)).toBeNull();
	});
});

describe('JobPanel: round cards', () => {
	const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
	const round = (o: Partial<InterviewRow>): InterviewRow => ({
		id: 1,
		jobId: 1,
		round: 1,
		kind: 'phone_screen',
		startsAt: at(-48),
		durationMin: 45,
		location: null,
		people: null,
		prepNotes: null,
		outcome: 'passed',
		createdAt: 0,
		...o,
	});

	it('tags the next round, and shows its time and people on their own lines', async () => {
		setup({
			'GET /api/jobs/1': () => detail(applied),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					round({ id: 1, round: 1 }),
					round({
						id: 2,
						round: 2,
						kind: 'technical',
						startsAt: at(24),
						outcome: 'pending',
						people: 'Sam Lee, Staff Engineer',
					}),
					round({ id: 3, round: 3, kind: 'onsite', startsAt: at(72), outcome: 'pending' }),
				],
			}),
		});
		await openTab('Interviews');
		const card = (name: string) => screen.findByRole('listitem', { name });
		const second = await card('Round 2 · Technical');
		expect(within(second).getByText('Next')).toBeInTheDocument();
		expect(within(second).getByText(/ · .+ – .+ \(45 min\)$/)).toBeInTheDocument();
		expect(within(second).getByText('Sam Lee, Staff Engineer')).toBeInTheDocument();
		expect(within(await card('Round 1 · Phone screen')).queryByText('Next')).toBeNull();
		expect(within(await card('Round 3 · Onsite')).queryByText('Next')).toBeNull();
		expect(within(second).getByRole('button', { name: 'Edit round 2' })).toBeInTheDocument();
		expect(within(second).getByRole('button', { name: 'Delete round 2' })).toBeInTheDocument();
	});

	it('rejecting the last pending round asks to mark the job Rejected too', async () => {
		const calls = setup({
			'GET /api/jobs/1': () => detail(interviewing),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [round({ id: 1, round: 1, outcome: 'pending' })],
			}),
			'PATCH /api/interviews/1': () => ({ askReject: 7 }),
			'POST /api/jobs/1/status': () => detail(interviewing),
		});
		await openTab('Interviews');
		await userEvent.selectOptions(await screen.findByLabelText('Outcome of round 1'), 'rejected');
		expect(await screen.findByText('Mark the job as Rejected too?')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Mark as Rejected' }));
		await waitFor(() =>
			expect(calls).toContainEqual(
				expect.objectContaining({
					method: 'POST',
					url: '/api/jobs/1/status',
					body: { statusId: 7 },
				}),
			),
		);
		await waitFor(() => expect(screen.queryByText('Mark the job as Rejected too?')).toBeNull());
	});

	it('shows what they asked for on the round', async () => {
		setup({
			'GET /api/jobs/1': () => detail(applied),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [round({ id: 1, round: 1, askedFor: 'Send updated resume' })],
			}),
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		expect(within(card).getByText('They asked for: Send updated resume')).toBeInTheDocument();
	});

	const NO_RESUME = {
		ok: false as const,
		reason: 'Approve your resume and make its PDF in Tailor first.',
	};

	it('a started round offers Draft thank-you with Attach my resume, then says the thank-you is in Gmail', async () => {
		let thankYou: InterviewRow['thankYou'] = null;
		const calls = setup({
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					round({ id: 1, round: 1, thankYou }),
					round({ id: 2, round: 2, kind: 'technical', startsAt: at(24), outcome: 'pending' }),
				],
				canAttachResume: { ok: true, n: 6 },
			}),
			'POST /api/interviews/1/thank-you': () => {
				thankYou = {
					draftId: 5,
					state: 'in_gmail',
					gmailUrl: 'https://mail.google.com/mail/u/0/#drafts?compose=dm5',
					gone: false,
					confirmOwn: null,
				};
				return { id: 5 };
			},
		});
		await openTab('Interviews');
		const later = await screen.findByRole('listitem', { name: 'Round 2 · Technical' });
		expect(within(later).queryByRole('button', { name: 'Draft thank-you' })).toBeNull();
		const first = screen.getByRole('listitem', { name: 'Round 1 · Phone screen' });
		await userEvent.click(within(first).getByRole('checkbox', { name: 'Attach my resume' }));
		await userEvent.dblClick(within(first).getByRole('button', { name: 'Draft thank-you' }));
		expect(calls).toEqual([
			{ method: 'POST', url: '/api/interviews/1/thank-you', body: { attachResume: true } },
		]);
		expect(await within(first).findByText(/Thank-you in Gmail/)).toBeInTheDocument();
		expect(within(first).getByRole('link', { name: 'Open' })).toHaveAttribute(
			'href',
			'https://mail.google.com/mail/u/0/#drafts?compose=dm5',
		);
		expect(within(first).queryByRole('button', { name: 'Draft thank-you' })).toBeNull();
	});

	it("Attach my resume is off, with the reason, when there's no resume to attach", async () => {
		const calls = setup({
			'GET /api/jobs/1/interviews': () => ({
				interviews: [round({ id: 1 })],
				canAttachResume: NO_RESUME,
			}),
			'POST /api/interviews/1/thank-you': () => json(409, { error: 'google_not_connected' }),
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		expect(within(card).getByRole('checkbox', { name: 'Attach my resume' })).toBeDisabled();
		expect(within(card).getByText(NO_RESUME.reason)).toBeInTheDocument();
		await userEvent.click(within(card).getByRole('button', { name: 'Draft thank-you' }));
		expect(calls[0]?.body).toEqual({ attachResume: false });
		expect(await within(card).findByRole('alert')).toHaveTextContent(
			'Google is not connected. Reconnect Google in Settings, then try again.',
		);
	});

	it('a thank-you with nobody to send to asks who, inline, offering the hiring manager', async () => {
		let state: 'needs_contact' | 'in_gmail' = 'needs_contact';
		const calls = setup({
			'GET /api/jobs/1': () => ({
				...detail(applied),
				contacts: [
					{
						id: 3,
						name: 'Dana Wu',
						title: null,
						company: null,
						email: 'dana@acme.example',
						phone: null,
						linkedinUrl: null,
						bookingUrl: null,
						notes: null,
						companyId: 1,
						createdAt: 0,
						role: 'hiring_manager',
					},
				],
			}),
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					round({
						id: 1,
						thankYou: {
							draftId: 5,
							state,
							gmailUrl: state === 'in_gmail' ? 'https://mail.google.com/x' : null,
							gone: false,
							confirmOwn: null,
						},
					}),
				],
				canAttachResume: NO_RESUME,
			}),
			'PATCH /api/drafts/5': () => {
				state = 'in_gmail';
				return { id: 5 };
			},
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		expect(within(card).getByText('Thank-you needs someone to send to')).toBeInTheDocument();
		expect(within(card).getByText('Who should get the thank-you?')).toBeInTheDocument();
		expect(within(card).getByRole('button', { name: 'Add someone' })).toBeInTheDocument();
		await userEvent.selectOptions(within(card).getByRole('combobox', { name: 'Contact' }), '3');
		expect(calls).toEqual([{ method: 'PATCH', url: '/api/drafts/5', body: { contactId: 3 } }]);
		expect(await within(card).findByText(/Thank-you in Gmail/)).toBeInTheDocument();
		expect(within(card).queryByText('Who should get the thank-you?')).toBeNull();
	});

	it('a thank-you drafted meanwhile shows where it is instead of an error', async () => {
		let thankYou: InterviewRow['thankYou'] = null;
		setup({
			'GET /api/jobs/1/interviews': () => ({
				interviews: [round({ id: 1, thankYou })],
				canAttachResume: NO_RESUME,
			}),
			'POST /api/interviews/1/thank-you': () => {
				thankYou = { draftId: 5, state: 'blocked', gmailUrl: null, gone: false, confirmOwn: null };
				return json(409, { error: 'already_drafted', draftId: 5 });
			},
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		await userEvent.click(within(card).getByRole('button', { name: 'Draft thank-you' }));
		await waitFor(() => expect(card).toHaveTextContent('Thank-you blocked: fix it on Today'));
		expect(within(card).queryByRole('alert')).toBeNull();
	});

	it('a blocked thank-you says to fix it on Today', async () => {
		setup({
			'GET /api/jobs/1/interviews': () => ({
				interviews: [
					round({
						id: 1,
						thankYou: {
							draftId: 5,
							state: 'blocked',
							gmailUrl: null,
							gone: false,
							confirmOwn: null,
						},
					}),
				],
				canAttachResume: NO_RESUME,
			}),
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		expect(card).toHaveTextContent('Thank-you blocked: fix it on Today');
		expect(within(card).getByRole('link', { name: 'Today' })).toHaveAttribute('href', '/');
		expect(within(card).queryByRole('button', { name: 'Draft thank-you' })).toBeNull();
	});
});

describe('JobPanel: what you sent', () => {
	const round = (thankYou: InterviewRow['thankYou']) => ({
		interviews: [
			{
				id: 1,
				jobId: 1,
				round: 1,
				kind: 'phone_screen',
				startsAt: new Date(Date.now() - 48 * 3_600_000).toISOString(),
				durationMin: 45,
				location: null,
				people: null,
				prepNotes: null,
				outcome: 'passed',
				createdAt: 0,
				thankYou,
			} satisfies InterviewRow,
		],
		canAttachResume: { ok: false, reason: 'x' },
	});

	it('opening the panel checks what you sent, and reads the job again when that changed something', async () => {
		let reads = 0;
		let synced = 0;
		setup({
			'POST /api/mail/sync-sent': () => {
				synced++;
				return { changed: 1 };
			},
			'GET /api/jobs/1': () => {
				reads++;
				return detail();
			},
		});
		await waitFor(() => expect(reads).toBe(2));
		expect(synced).toBe(1);
	});

	it('a thank-you gone from Gmail asks on Today and is not offered again', async () => {
		setup({
			'GET /api/jobs/1/interviews': () =>
				round({ draftId: 5, state: 'in_gmail', gmailUrl: null, gone: true, confirmOwn: null }),
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		expect(card).toHaveTextContent(
			'Thank-you not in Gmail anymore. Sent or deleted? Answer on Today',
		);
		expect(within(card).getByRole('link', { name: 'Today' })).toHaveAttribute('href', '/');
		expect(within(card).queryByRole('button', { name: 'Draft thank-you' })).toBeNull();
	});

	it('a round whose thank-you may be their own email asks in Drafts to send, offering no new draft', async () => {
		setup({
			'GET /api/jobs/1/interviews': () =>
				round({ draftId: 5, state: 'sent', gmailUrl: null, gone: false, confirmOwn: '2026-11-16' }),
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		expect(card).toHaveTextContent('Did your email on Nov 16 thank them? Answer in Drafts to send');
		expect(within(card).getByRole('link', { name: 'Drafts to send' })).toHaveAttribute('href', '/');
		expect(within(card).queryByRole('button', { name: 'Draft thank-you' })).toBeNull();
		expect(card).not.toHaveTextContent('Thank-you sent');
	});

	it('Open on the round tells the app it was opened', async () => {
		const calls = setup({
			'GET /api/jobs/1/interviews': () =>
				round({
					draftId: 5,
					state: 'in_gmail',
					gmailUrl: 'https://mail.google.com/x',
					gone: false,
					confirmOwn: null,
				}),
			'POST /api/drafts/5/opened': () => json(204, null),
		});
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		const open = within(card).getByRole('link', { name: 'Open' });
		open.addEventListener('click', (e) => e.preventDefault());
		await userEvent.click(open);
		expect(calls).toEqual([{ method: 'POST', url: '/api/drafts/5/opened', body: undefined }]);
	});
});

describe('JobPanel: paste a thread', () => {
	it('opens the thread flow, and its read carries the job', async () => {
		const calls = setup({ 'POST /api/paste/thread': () => NORTHWIND_REVIEW });
		await userEvent.click(await screen.findByRole('button', { name: 'Paste a thread' }));
		const dialog = await screen.findByRole('dialog', { name: 'Paste a thread' });
		await userEvent.type(within(dialog).getByLabelText('Thread text'), 'Hi, thanks!');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Read' }));
		await screen.findByDisplayValue('Jordan Lee');
		expect(calls[0]).toMatchObject({
			url: '/api/paste/thread',
			body: { text: 'Hi, thanks!', jobId: 1 },
		});
	});
});

describe('JobPanel: prep brief', () => {
	it('each round has a Prep brief button that opens the brief for that interview', async () => {
		const round = (id: number, n: number, kind: InterviewRow['kind']): InterviewRow => ({
			id,
			jobId: 1,
			round: n,
			kind,
			startsAt: '2026-11-10T14:00:00Z',
			durationMin: 60,
			location: null,
			people: null,
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
		});
		setup({
			'GET /api/jobs/1/interviews': () => ({
				interviews: [round(7, 1, 'phone_screen'), round(8, 2, 'technical')],
			}),
			'GET /api/interviews/8/brief': () => ({
				header: {
					company: 'Acme',
					logoUrl: null,
					jobTitle: 'Staff Engineer',
					round: 2,
					kind: 'technical',
					startsAt: '2026-11-10T14:00:00Z',
					location: null,
					timeZone: TZ,
				},
				brief: {
					summary: 'Round two summary.',
					people: [],
					roleNeeds: [],
					matches: [],
					questions: [],
					askThem: [],
					createdAt: 0,
					model: 'claude-opus-5-5',
				},
				stale: false,
				generating: false,
				noProfile: false,
				facts: {},
			}),
		});
		await openTab('Interviews');
		const row = async (name: RegExp) =>
			(await screen.findByText(name)).closest('li') as HTMLElement;
		const first = await row(/Round 1 · Phone screen/);
		expect(within(first).getByRole('button', { name: 'Prep brief' })).toBeInTheDocument();
		const second = await row(/Round 2 · Technical/);
		await userEvent.click(within(second).getByRole('button', { name: 'Prep brief' }));
		expect(await screen.findByText('Round two summary.')).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Round 2 · Technical' })).toBeInTheDocument();
	});

	it('edits a round: the form opens filled in and saves the changes', async () => {
		const round: InterviewRow = {
			id: 7,
			jobId: 1,
			round: 1,
			kind: 'phone_screen',
			startsAt: '2026-11-10T14:00:00Z',
			durationMin: 30,
			location: 'Zoom',
			people: null,
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
		};
		const calls = setup({
			'GET /api/jobs/1/interviews': () => ({ interviews: [round] }),
			'PATCH /api/interviews/7': () => ({ ...round, kind: 'technical' }),
		});
		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Edit round 1' }));
		expect(screen.getByLabelText('Type')).toHaveValue('phone_screen');
		expect(screen.getByLabelText('Minutes')).toHaveValue(30);
		expect(screen.getByLabelText('Where')).toHaveValue('Zoom');
		const starts = screen.getByLabelText('Starts') as HTMLInputElement;
		expect(starts).toHaveValue('2026-11-10T09:00'); // 14:00Z in New York
		await userEvent.selectOptions(screen.getByLabelText('Type'), 'technical');
		await userEvent.clear(screen.getByLabelText('Where'));
		await userEvent.click(screen.getByRole('button', { name: 'Save round' }));
		expect(calls).toContainEqual({
			method: 'PATCH',
			url: '/api/interviews/7',
			body: {
				kind: 'technical',
				startsAt: '2026-11-10T14:00:00.000Z',
				durationMin: 30,
				location: null,
				people: null,
				prepNotes: null,
				askedFor: null,
			},
		});
		expect(await screen.findByRole('button', { name: 'Edit round 1' })).toBeInTheDocument();
	});

	it('deletes a round after confirming, and reloads the rounds', async () => {
		const round: InterviewRow = {
			id: 7,
			jobId: 1,
			round: 1,
			kind: 'phone_screen',
			startsAt: '2026-11-10T14:00:00Z',
			durationMin: 30,
			location: null,
			people: null,
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
		};
		let rounds = [round];
		const calls = setup({
			'GET /api/jobs/1/interviews': () => ({ interviews: rounds }),
			'DELETE /api/interviews/7': () => {
				rounds = [];
				return new Response(null, { status: 204 });
			},
		});
		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Delete round 1' }));
		expect(
			screen.getByRole('heading', { name: 'Delete round 1 · Phone screen?' }),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Delete round' }));
		expect(calls).toContainEqual({ method: 'DELETE', url: '/api/interviews/7', body: undefined });
		expect(await screen.findByText('No rounds yet.')).toBeInTheDocument();
	});

	it('Who picks contacts as you type or adds someone new; both join the job as Interviewer', async () => {
		const contacts = [
			{ id: 5, name: 'Dana Whitfield', title: 'Engineering Manager' },
			{ id: 6, name: 'Kim Lee', title: null },
		];
		const job = {
			...detail(),
			// Kim is already on the job as Recruiter: she keeps that role.
			contacts: [{ id: 6, name: 'Kim Lee', title: null, role: 'recruiter' }],
		} as unknown as JobDetail;
		const ids: Record<string, number> = { 'Pat Roe': 9, 'Lee Ray': 10 };
		const calls = setup({
			'GET /api/jobs/1': () => job,
			'GET /api/contacts': () => ({ contacts }),
			'POST /api/contacts': (b) => json(201, { id: ids[(b as { name: string }).name] }),
			'POST /api/jobs/1/interviews': () => json(201, { id: 7 }),
			'PUT /api/jobs/1/contacts/5': () => ({}),
			'PUT /api/jobs/1/contacts/9': () => ({}),
			'PUT /api/jobs/1/contacts/10': () => ({}),
		});
		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Add round' }));
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-20T10:00');
		const who = screen.getByLabelText('Who');
		await userEvent.type(who, 'dana whitfield, engineering manager');
		await userEvent.click(screen.getByRole('button', { name: 'Add' }));
		await userEvent.type(who, 'Kim Lee{Enter}');
		await userEvent.type(who, 'Pat Roe, Staff Engineer');
		expect(screen.getByRole('button', { name: 'Add new' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Add new' }));
		const chips = screen.getByRole('list', { name: 'Who: people' });
		expect(
			within(chips)
				.getAllByRole('listitem')
				.map((li) => li.textContent),
		).toEqual([
			'Dana Whitfield, Engineering Manager',
			'Kim Lee',
			'Pat Roe, Staff Engineer· New contact',
		]);
		// The same person twice is ignored.
		await userEvent.type(who, 'Kim Lee{Enter}');
		expect(within(chips).getAllByRole('listitem')).toHaveLength(3);
		// Typed but not added: Save still takes it.
		await userEvent.type(who, 'Lee Ray');

		await userEvent.click(screen.getByRole('button', { name: 'Save round' }));
		await vi.waitFor(() =>
			expect(calls.filter((c) => c.method === 'PUT').map((c) => c.url)).toEqual([
				'/api/jobs/1/contacts/5',
				'/api/jobs/1/contacts/9',
				'/api/jobs/1/contacts/10',
			]),
		);
		const writes = calls.filter((c) => c.method !== 'GET');
		// The round first, so a refused save leaves no contacts behind.
		expect(writes[0]).toMatchObject({
			url: '/api/jobs/1/interviews',
			body: {
				people: 'Dana Whitfield, Engineering Manager; Kim Lee; Pat Roe, Staff Engineer; Lee Ray',
			},
		});
		// New people get the job's company; a link never changes the role of someone on the job.
		expect(writes.filter((c) => c.url === '/api/contacts').map((c) => c.body)).toEqual([
			{ name: 'Pat Roe', title: 'Staff Engineer', company: 'Acme' },
			{ name: 'Lee Ray', company: 'Acme' },
		]);
		expect(writes.find((c) => c.url === '/api/jobs/1/contacts/5')?.body).toEqual({
			role: 'interviewer',
			keepRole: true,
		});
	});

	it('a refused save makes no contacts', async () => {
		const calls = setup({
			'GET /api/contacts': () => ({ contacts: [] }),
			'POST /api/jobs/1/interviews': () => json(400, { error: 'bad_request' }),
		});
		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Add round' }));
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-20T10:00');
		await userEvent.type(screen.getByLabelText('Who'), 'Pat Roe{Enter}');
		await userEvent.click(screen.getByRole('button', { name: 'Save round' }));
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save that round.");
		expect(calls.some((c) => c.url === '/api/contacts')).toBe(false);
	});

	it('names already on an older round are kept as they are: none made a contact, none linked', async () => {
		const round = {
			id: 7,
			jobId: 1,
			round: 1,
			kind: 'phone_screen',
			startsAt: '2026-11-10T14:00:00Z',
			durationMin: 30,
			location: null,
			people: 'Dana Whitfield; Sam from HR',
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
		} as InterviewRow;
		const calls = setup({
			'GET /api/jobs/1/interviews': () => ({ interviews: [round] }),
			'GET /api/contacts': () => ({ contacts: [{ id: 5, name: 'Dana Whitfield', title: null }] }),
			'PATCH /api/interviews/7': () => round,
		});
		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Edit round 1' }));
		const chips = await screen.findByRole('list', { name: 'Who: people' });
		expect(await within(chips).findByText('· Not a contact')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save round' }));
		await vi.waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
		expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({
			people: 'Dana Whitfield; Sam from HR',
		});
		expect(calls.filter((c) => c.method === 'PUT' || c.url === '/api/contacts')).toEqual([]);
	});

	it("a round linked to a recruiter's invite keeps its time from the invite", async () => {
		const round = {
			id: 7,
			jobId: 1,
			round: 1,
			kind: 'phone_screen',
			startsAt: '2026-11-10T14:00:00Z',
			durationMin: 30,
			location: null,
			people: null,
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
			calendarEventId: 'ev1',
			calendarOwned: false,
		} as InterviewRow;
		const calls = setup({
			'GET /api/jobs/1/interviews': () => ({ interviews: [round] }),
			'PATCH /api/interviews/7': () => round,
		});
		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Edit round 1' }));
		expect(screen.getByLabelText('Starts')).toBeDisabled();
		expect(screen.getByLabelText('Minutes')).toBeDisabled();
		expect(screen.getByText(/time comes from the recruiter's invite/)).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save round' }));
		const sent = calls.find((c) => c.method === 'PATCH')?.body as Record<string, unknown>;
		expect(sent).not.toHaveProperty('startsAt');
		expect(sent).not.toHaveProperty('durationMin');
	});

	it("changes a linked person's role in place", async () => {
		const dana = { id: 5, name: 'Dana Whitfield', title: null, role: 'recruiter' };
		const calls = setup({
			'GET /api/jobs/1': () => ({
				...detail(),
				contacts: [dana as unknown as JobDetail['contacts'][number]],
			}),
			'GET /api/contacts': () => ({ contacts: [] }),
			'PUT /api/jobs/1/contacts/5': () => ({ jobId: 1, contactId: 5, role: 'interviewer' }),
		});
		await openTab('People');
		const role = await screen.findByRole('combobox', { name: 'Role for Dana Whitfield' });
		expect(role).toHaveValue('recruiter');
		await userEvent.selectOptions(role, 'interviewer');
		expect(calls).toContainEqual({
			method: 'PUT',
			url: '/api/jobs/1/contacts/5',
			body: { role: 'interviewer' },
		});
	});

	it('refetches the job after a bio is added from the brief, so People is current', async () => {
		const round: InterviewRow = {
			id: 7,
			jobId: 1,
			round: 1,
			kind: 'phone_screen',
			startsAt: '2026-11-10T14:00:00Z',
			durationMin: 60,
			location: null,
			people: null,
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
		};
		let jobGets = 0;
		setup({
			'GET /api/jobs/1': () => {
				jobGets += 1;
				return detail();
			},
			'GET /api/jobs/1/interviews': () => ({ interviews: [round] }),
			'GET /api/interviews/7/brief': () => ({
				header: {
					company: 'Acme',
					logoUrl: null,
					jobTitle: 'Staff Engineer',
					round: 1,
					kind: 'phone_screen',
					startsAt: '2026-11-10T14:00:00Z',
					location: null,
					timeZone: TZ,
				},
				brief: {
					summary: 'Round one summary.',
					people: [{ name: 'Priya Shah', contactId: null, known: false, summary: '' }],
					roleNeeds: [],
					matches: [],
					questions: [],
					askThem: [],
					createdAt: 0,
					model: 'claude-opus-5-5',
				},
				stale: false,
				generating: false,
				noProfile: false,
				facts: {},
			}),
			'POST /api/interviews/7/bio': () => ({ id: 20, name: 'Priya Shah' }),
		});
		await openTab('Interviews');
		await userEvent.click(await screen.findByRole('button', { name: 'Prep brief' }));
		await screen.findByText('Round one summary.');
		await userEvent.click(screen.getByText("Who you're meeting"));
		await userEvent.type(await screen.findByLabelText('Bio for Priya Shah'), 'VP Eng');
		const before = jobGets;
		await userEvent.click(screen.getByRole('button', { name: 'Add as a contact' }));
		await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
		await vi.waitFor(() => expect(jobGets).toBe(before + 1));
	});

	it('Tailor opens the sheet for this job', async () => {
		setup({ 'GET /api/jobs/1/resume': () => noVersions });
		await tailor();
		const sheet = await screen.findByRole('dialog', { name: 'Tailor · Acme, Staff Engineer' });
		expect(await within(sheet).findByRole('button', { name: 'Draft resume' })).toBeInTheDocument();
		expect(vi.mocked(fetch).mock.calls.map(([u]) => u)).toContain('/api/jobs/1/resume');
	});

	it('Delete job asks first, then closes the panel and refreshes the list', async () => {
		const onClose = vi.fn();
		const onChanged = vi.fn();
		const calls = mockRoutes({
			'GET /api/jobs/1': () => detail(),
			'GET /api/jobs/1/interviews': () => ({ interviews: [] }),
			'GET /api/jobs/1/deletion': () => ({
				interviews: 0,
				calendarEvents: 0,
				applications: 0,
				documents: 0,
				pdfs: 0,
				gmailDrafts: 0,
				dolKept: 0,
				offer: false,
			}),
			'DELETE /api/jobs/1': () => json(204, null),
		});
		render(
			<MemoryRouter>
				<JobPanel jobId={1} timeZone={TZ} onClose={onClose} onChanged={onChanged} />
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Delete job' }));
		const dialog = await screen.findByRole('dialog', { name: 'Delete Staff Engineer at Acme?' });
		expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete job' }));
		expect(calls).toContainEqual({ method: 'DELETE', url: '/api/jobs/1', body: undefined });
		expect(onChanged).toHaveBeenCalled();
		expect(onClose).toHaveBeenCalled();
	});
});

/** The router's query string, to check what the panel keeps in the URL. */
function Search() {
	return <output data-testid="search">{useLocation().search}</output>;
}
const search = () => screen.getByTestId('search').textContent ?? '';

describe('JobPanel: real-user fixes', () => {
	const base = {
		'GET /api/jobs/1/interviews': () => ({ interviews: [] }),
		'GET /api/contacts': () => ({ contacts: [] }),
		'GET /api/jobs/1/resume': () => noVersions,
	};
	function mountAt(path: string, routes: Record<string, (body: unknown) => unknown> = {}, tz = TZ) {
		const onClose = vi.fn();
		const calls = mockRoutes({ 'GET /api/jobs/1': () => detail(), ...base, ...routes });
		render(
			<MemoryRouter initialEntries={[path]}>
				<JobPanel jobId={1} timeZone={tz} onClose={onClose} onChanged={() => {}} />
				<Search />
			</MemoryRouter>,
		);
		return Object.assign(calls, { onClose });
	}

	it('shows Loading… until the job arrives, and a failed load offers Try again', async () => {
		let fail = true;
		mountAt('/', { 'GET /api/jobs/1': () => (fail ? json(500, { error: 'x' }) : detail()) });
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		const retry = await screen.findByRole('button', { name: 'Try again' });
		expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load this job.");
		fail = false;
		await userEvent.click(retry);
		expect(await screen.findByRole('tab', { name: 'Summary' })).toBeInTheDocument();
		expect(screen.queryByText("Couldn't load this job.")).toBeNull();
	});

	it('typed text survives a switch to another tab and back', async () => {
		mountAt('/');
		await openTab('Job');
		await userEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
		const title = screen.getByLabelText('Title');
		await userEvent.type(title, ' II');
		await openTab('Activity');
		await userEvent.type(await screen.findByRole('textbox', { name: 'Summary' }), 'Called Sam');
		await openTab('Job');
		expect(screen.getByLabelText('Title')).toHaveValue('Staff Engineer II');
		await openTab('Activity');
		expect(screen.getByRole('textbox', { name: 'Summary' })).toHaveValue('Called Sam');
	});

	it('keeps the open tab in ?tab=, so a reload opens it again', async () => {
		mountAt('/?job=1&tab=activity');
		expect(await screen.findByRole('tab', { name: 'Activity' })).toHaveAttribute(
			'aria-selected',
			'true',
		);
		await openTab('Interviews');
		expect(search()).toBe('?job=1&tab=interviews');
		// Stacked, the page opens on Summary: the Job tab is kept in the URL, Summary isn't.
		await openTab('Job');
		expect(search()).toBe('?job=1&tab=overview');
		await openTab('Summary');
		expect(search()).toBe('?job=1');
	});

	it('Tailor keeps ?tailor=1 while its sheet is open, so a reload reopens it; closing drops it', async () => {
		mountAt('/?job=1');
		await tailor();
		const sheet = await screen.findByRole('dialog', { name: 'Tailor · Acme, Staff Engineer' });
		expect(search()).toBe('?job=1&tailor=1');
		await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
		await waitFor(() => expect(search()).toBe('?job=1'));
		expect(screen.queryByRole('dialog', { name: /^Tailor/ })).toBeNull();
	});

	it('?tailor=1 opens the sheet straight away', async () => {
		mountAt('/?job=1&tailor=1');
		expect(
			await screen.findByRole('dialog', { name: 'Tailor · Acme, Staff Engineer' }),
		).toBeInTheDocument();
	});

	it('unsaved tailoring edits ask before Escape closes the sheet', async () => {
		mountAt('/?job=1&tailor=1', { 'GET /api/jobs/1/resume': () => ACME_RESPONSE });
		const sheet = await screen.findByRole('dialog', { name: 'Tailor · Acme, Staff Engineer' });
		const reworded = await within(sheet).findByText(
			(_, el) =>
				el instanceof HTMLLIElement &&
				!!el.dataset.bullet &&
				!!el.textContent?.includes('cutting drop-off 18%'),
		);
		await userEvent.click(within(reworded).getByRole('button', { name: 'Remove' }));
		const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
		await userEvent.keyboard('{Escape}');
		expect(ask).toHaveBeenCalledWith('Discard unsaved edits?');
		expect(
			screen.getByRole('dialog', { name: 'Tailor · Acme, Staff Engineer' }),
		).toBeInTheDocument();
		ask.mockReturnValue(true);
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(search()).toBe('?job=1'));
		ask.mockRestore();
	});

	it("shows a round's time, and edits it, in the settings' zone, not the browser's", async () => {
		// Nov 10, 14:00 UTC is 7:30 PM in Kolkata, whatever zone the test machine is in.
		const tz = 'Asia/Kolkata';
		const round: InterviewRow = {
			id: 7,
			jobId: 1,
			round: 1,
			kind: 'phone_screen',
			startsAt: '2026-11-10T14:00:00Z',
			durationMin: 30,
			location: null,
			people: null,
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
		};
		const calls = mountAt(
			'/',
			{
				'GET /api/jobs/1/interviews': () => ({ interviews: [round] }),
				'PATCH /api/interviews/7': () => round,
			},
			tz,
		);
		await openTab('Interviews');
		const card = await screen.findByRole('listitem', { name: 'Round 1 · Phone screen' });
		expect(within(card).getByText(/7:30 – 8:00 PM/)).toBeInTheDocument();
		await userEvent.click(within(card).getByRole('button', { name: 'Edit round 1' }));
		const starts = screen.getByLabelText('Starts');
		expect(starts).toHaveValue('2026-11-10T19:30');
		await userEvent.clear(starts);
		await userEvent.type(starts, '2026-11-10T20:00');
		await userEvent.click(screen.getByRole('button', { name: 'Save round' }));
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({
				startsAt: '2026-11-10T14:30:00.000Z',
			}),
		);
	});

	it('a long link in Activity wraps instead of widening the list', async () => {
		mountAt('/', {
			'GET /api/jobs/1': () => ({
				...detail(),
				interactions: [
					{
						id: 1,
						date: '2026-11-01',
						kind: 'note',
						channel: null,
						direction: null,
						summary: `See https://example.com/${'a'.repeat(200)}`,
						nextSteps: null,
						contactId: null,
						jobId: 1,
						createdAt: 1,
						mail: null,
					},
				],
			}),
		});
		await openTab('Activity');
		expect(await screen.findByText(/^See https/)).toHaveClass('[overflow-wrap:anywhere]');
	});
});
