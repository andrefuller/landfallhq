import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DolLoggedRow, DolRow, DolWeekResponse, Ws5Row } from '../../shared/api';
import { todayIn } from '../../shared/dates';
import { Announcer } from '../features/moments/announce';
import { RING_END_MS } from '../features/moments/useRingMoment';
import { json, mockRoutes } from '../test-api';
import { Dol } from './Dol';

const TZ = 'America/New_York';
const WEEK = { start: '2026-11-02', end: '2026-11-08' };
// The page asks for the week of "today" in the DOL zone; the fixture week answers it.
const FIRST = `GET /api/dol/weeks/${todayIn(TZ)}`;

function row(id: number, extra: Partial<DolRow> = {}): DolRow {
	return {
		id,
		type: 'employer_contact',
		state: 'logged',
		date: '2026-11-03',
		position: 'Staff Engineer',
		employer: 'Acme',
		employerAddress: '',
		personNameTitle: 'Pat Lee, Recruiter',
		method: 'Phone',
		contactInfo: 'pat@acme.test',
		result: 'Screen set',
		activity: '',
		choice: '',
		testActivity: '',
		section: null,
		origin: 'interaction',
		originId: 1,
		sourceMessageId: null,
		jobId: 1,
		loggedAt: 0,
		createdAt: 0,
		updatedAt: 0,
		...extra,
	};
}
const logged = (r: DolRow): DolLoggedRow => ({ ...r, attachments: [] });

function week(
	extra: Partial<DolWeekResponse> = {},
	summary: Partial<DolWeekResponse['summary']> = {},
) {
	const rows = extra.rows ?? [
		logged(row(1)),
		logged(row(2, { date: '2026-11-04', origin: 'application' })),
	];
	return {
		week: WEEK,
		deadline: 'due_soon',
		today: '2026-11-06',
		collapseRepeats: false,
		refusedOffers: [],
		rows,
		suggested: [],
		earlier: { count: 0, latest: null },
		run: { weeks: [], inARow: 0 },
		...extra,
		summary: {
			ws5Rows: [],
			count: rows.length,
			reportedWork: false,
			met: false,
			sameDay: false,
			repeats: [],
			suggested: [],
			...summary,
		},
	} satisfies DolWeekResponse;
}

function setup(routes: Record<string, (body: unknown) => unknown>, url = '/dol') {
	const calls = mockRoutes({
		'GET /api/settings': () => ({ dol: { timeZone: TZ, required: 3 } }),
		...routes,
	});
	render(
		<MemoryRouter initialEntries={[url]}>
			<Dol />
		</MemoryRouter>,
	);
	return calls;
}

/** Where the page's URL is now (Dol keeps the week in ?date). */
let search = '';
function Probe() {
	search = useLocation().search;
	return null;
}

describe('Dol', () => {
	it('switches between the week view and the audit view', async () => {
		setup({
			[FIRST]: () => week(),
			'GET /api/audit/weeks': () => [],
			'GET /api/audit/scan': () => ({
				running: false,
				start: '2026-09-01',
				total: 0,
				scanned: 0,
				skipped: 0,
				read: 0,
				found: 0,
				current: null,
			}),
		});
		const view = await screen.findByRole('radiogroup', { name: 'View' });
		expect(within(view).getByRole('radio', { name: 'Week' })).toBeChecked();
		await userEvent.click(within(view).getByRole('radio', { name: 'Audit' }));
		expect(await screen.findByRole('region', { name: 'Gmail scan' })).toBeInTheDocument();
		expect(screen.queryByText('2/3')).toBeNull();
		await userEvent.click(within(view).getByRole('radio', { name: 'Week' }));
		expect(await screen.findByText('2/3')).toBeInTheDocument();
	});

	it('shows 2/3 and amber due_soon text', async () => {
		setup({ [FIRST]: () => week() });
		expect(await screen.findByText('2/3')).toBeInTheDocument();
		expect(screen.getByText('2 days left')).toHaveAttribute('data-tone', 'warn');
		expect(screen.getByText(/Nov 2 – Nov 8/)).toBeInTheDocument();
	});

	it('a week named in ?date loads without waiting for settings', async () => {
		setup(
			{
				// Settings never answer: the week still shows.
				'GET /api/settings': () => new Promise(() => {}),
				'GET /api/dol/weeks/2026-11-02': () => week(),
			},
			'/dol?date=2026-11-02',
		);
		expect(await screen.findByText(/Nov 2 – Nov 8/)).toBeInTheDocument();
	});

	it('shows "Last day" and "Missed" for those deadline states', async () => {
		setup({ [FIRST]: () => week({ deadline: 'last_day', today: '2026-11-08' }) });
		expect(await screen.findByText('Last day')).toHaveAttribute('data-tone', 'bad');
	});

	it('suggestion confirm posts and moves the row into the employer list', async () => {
		const suggestion = row(7, {
			state: 'suggested',
			date: '2026-11-05',
			origin: 'interview',
			method: 'Other',
			result: 'Interview',
			employer: 'Datadog',
			personNameTitle: 'Sam Lee',
		});
		let confirmed = false;
		const calls = setup({
			[FIRST]: () =>
				confirmed
					? week({ rows: [logged({ ...suggestion, state: 'logged', method: 'Phone' })] })
					: week({ rows: [], suggested: [suggestion] }),
			'POST /api/dol/7/confirm': () => {
				confirmed = true;
				return { ...suggestion, state: 'logged' };
			},
		});
		const card = (await screen.findByText(/Interview · Datadog · Sam Lee/)).closest(
			'[data-slot="suggestion"]',
		) as HTMLElement;
		expect(screen.queryByRole('list', { name: 'Employer contacts' })).toBeNull();
		await userEvent.click(within(card).getByRole('button', { name: 'Log it' }));
		await userEvent.selectOptions(within(card).getByLabelText('Method'), 'Phone');
		await userEvent.click(within(card).getByRole('button', { name: 'Log it' }));

		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		expect(within(table).getByText('Datadog')).toBeInTheDocument();
		expect(within(table).getByText('from: interview')).toBeInTheDocument();
		expect(screen.queryByText(/Interview · Datadog · Sam Lee/)).toBeNull();
		expect(calls).toEqual([
			{ method: 'POST', url: '/api/dol/7/confirm', body: { method: 'Phone' } },
		]);
	});

	it('a day of match reviews is suggested as "Searched for jobs" and logs in one tap', async () => {
		const review = row(8, {
			type: 'other',
			state: 'suggested',
			origin: 'review',
			employer: '',
			personNameTitle: '',
			method: '',
			section: 'job_search',
			activity: 'Reviewed 4 job matches in LandfallHQ (job alerts and company job boards)',
		});
		const calls = setup({
			[FIRST]: () => week({ rows: [], suggested: [review] }),
			'POST /api/dol/8/confirm': () => json(200, { ...review, state: 'logged' }),
		});
		const card = (
			await screen.findByText(/Searched for jobs · Reviewed 4 job matches in LandfallHQ/)
		).closest('[data-slot="suggestion"]') as HTMLElement;
		await userEvent.click(within(card).getByRole('button', { name: 'Log it' }));
		// No method to pick for a search: it logs as it is.
		expect(within(card).queryByLabelText('Method')).toBeNull();
		await vi.waitFor(() =>
			expect(calls).toEqual([{ method: 'POST', url: '/api/dol/8/confirm', body: undefined }]),
		);
	});

	it('below the weekly count, new employers come first under "{n} more needed this week"', async () => {
		const sug = (id: number, employer: string, origin: DolRow['origin'] = 'email') =>
			row(id, { state: 'suggested', employer, origin, personNameTitle: '' });
		setup({
			[FIRST]: () =>
				week(
					{
						rows: [logged(row(1, { employer: 'Acme' }))],
						suggested: [sug(7, ' acme '), sug(8, 'Datadog'), sug(9, 'Fernway', 'interview')],
					},
					{ count: 1 },
				),
		});
		expect(await screen.findByText('2 more needed this week')).toBeInTheDocument();
		const titles = [...document.querySelectorAll('[data-slot="suggestion"] b')].map(
			(b) => b.textContent,
		);
		expect(titles).toEqual(['Email · Datadog', 'Interview · Fernway', 'Email ·  acme ']);
	});

	it('a met week keeps suggestions in date order and says nothing more is needed', async () => {
		setup({
			[FIRST]: () =>
				week(
					{
						rows: [logged(row(1, { employer: 'Acme' }))],
						suggested: [
							row(7, { state: 'suggested', origin: 'email', personNameTitle: '' }),
							row(8, {
								state: 'suggested',
								origin: 'email',
								employer: 'Datadog',
								personNameTitle: '',
							}),
						],
					},
					{ count: 3, met: true },
				),
		});
		await screen.findByText('Email · Datadog');
		expect(screen.queryByText(/more needed this week/)).toBeNull();
		const titles = [...document.querySelectorAll('[data-slot="suggestion"] b')].map(
			(b) => b.textContent,
		);
		expect(titles).toEqual(['Email · Acme', 'Email · Datadog']);
	});

	it('an email suggestion folded from several emails says how many went this week', async () => {
		setup({
			[FIRST]: () =>
				week({
					rows: [],
					suggested: [
						{ ...row(7, { state: 'suggested', origin: 'email', employer: 'Datadog' }), emails: 3 },
						{ ...row(8, { state: 'suggested', origin: 'email', employer: 'Fernway' }), emails: 1 },
					],
				}),
		});
		expect(await screen.findByText('3 emails this week')).toBeInTheDocument();
		expect(screen.queryByText(/1 emails? this week/)).toBeNull();
	});

	it("didn't happen dismisses the suggestion", async () => {
		const suggestion = row(7, { state: 'suggested', origin: 'interview', employer: 'Datadog' });
		let dismissed = false;
		const calls = setup({
			[FIRST]: () => week({ rows: [], suggested: dismissed ? [] : [suggestion] }),
			'POST /api/dol/7/dismiss': () => {
				dismissed = true;
				return json(204, null);
			},
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Not applicable' }));
		await vi.waitFor(() => expect(screen.queryByText(/Interview · Datadog/)).toBeNull());
		expect(calls).toEqual([{ method: 'POST', url: '/api/dol/7/dismiss', body: undefined }]);
	});

	it('repeats banner toggles collapse', async () => {
		let collapse = false;
		const calls = setup({
			[FIRST]: () =>
				week({ collapseRepeats: collapse }, { repeats: [{ employer: 'Datadog', count: 2 }] }),
			[`PUT /api/dol/weeks/${WEEK.start}/collapse`]: (body) => {
				collapse = (body as { collapse: boolean }).collapse;
				return { weekStart: WEEK.start, collapseRepeats: collapse };
			},
		});
		expect(
			await screen.findByText('2 of your activities this week are with Datadog.'),
		).toBeInTheDocument();
		expect(screen.getByText(/records are untouched/)).toBeInTheDocument();
		const toggle = screen.getByRole('switch', { name: 'Collapse repeats for this week' });
		expect(toggle).not.toBeChecked();
		await userEvent.click(toggle);
		await vi.waitFor(() => expect(toggle).toBeChecked());
		expect(calls).toEqual([
			{ method: 'PUT', url: `/api/dol/weeks/${WEEK.start}/collapse`, body: { collapse: true } },
		]);
	});

	it('unknown values say which field is not known, never blank or "undefined"', async () => {
		setup({
			[FIRST]: () =>
				week({
					rows: [
						logged(
							row(1, {
								origin: 'application',
								position: '',
								personNameTitle: '',
								contactInfo: '',
								result: '',
							}),
						),
					],
				}),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		const unknown = [
			within(table).getByText('Position not known'),
			within(table).getByText('Person not known'),
			within(table).getByText('Contact info not known'),
			within(table).getByText('not known'),
		];
		for (const u of unknown) expect(u).toHaveAttribute('data-tone', 'warn');
		expect(table.textContent).not.toMatch(/undefined|null/);
		expect(within(table).getByText('from: application')).toBeInTheDocument();
	});

	it('both sections share one entry: day and source, title, then attach, Edit and Delete in order', async () => {
		setup({
			[FIRST]: () =>
				week({
					rows: [
						logged(row(1, { origin: 'interview' })),
						logged(
							row(2, {
								type: 'other',
								origin: 'manual',
								date: '2026-11-04',
								employer: '',
								activity: 'Attended a virtual career fair',
							}),
						),
					],
				}),
		});
		const employers = await screen.findByRole('list', { name: 'Employer contacts' });
		const [contact] = within(employers).getAllByRole('listitem');
		// The day and where it came from share one line.
		expect(
			within(contact as HTMLElement).getByText('from: interview').parentElement,
		).toHaveTextContent(/Tue, Nov 3 ·\s*from: interview/);
		// The result is labelled, in a pill.
		expect(
			within(contact as HTMLElement).getByText('Result:').nextElementSibling,
		).toHaveTextContent('Screen set');
		expect(
			within(contact as HTMLElement)
				.getAllByRole('button')
				.map((b) => b.getAttribute('aria-label')),
		).toEqual(['Attach proof to Acme', 'Edit entry for Acme', 'Delete entry for Acme']);

		const others = screen.getByRole('list', { name: 'Other activities' });
		const [activity] = within(others).getAllByRole('listitem');
		expect(within(activity as HTMLElement).getByText('manual')).toBeInTheDocument();
		expect(
			within(activity as HTMLElement).getByText('Attended a virtual career fair'),
		).toBeTruthy();
		expect(
			within(activity as HTMLElement)
				.getAllByRole('button')
				.map((b) => b.getAttribute('aria-label')),
		).toEqual([
			'Attach proof to Attended a virtual career fair',
			'Edit entry for Attended a virtual career fair',
			'Delete entry for Attended a virtual career fair',
		]);
	});

	it('flags employer contacts logged without an employer', async () => {
		setup({
			[FIRST]: () =>
				week({
					rows: [
						logged(row(1, { employer: '', personNameTitle: 'Priya Shah' })),
						logged(row(2, { date: '2026-11-04' })),
					],
				}),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		const [blank, named] = within(table).getAllByRole('listitem');
		const missing = within(blank as HTMLElement).getByText('Employer missing');
		expect(missing).toHaveAttribute('data-tone', 'warn');
		expect(within(named as HTMLElement).queryByText('Employer missing')).toBeNull();
		expect(screen.getByRole('status', { name: 'Missing employers' })).toHaveTextContent(
			'1 employer contact has no employer. Edit it to add one before you file this week.',
		);
	});

	it('editing a row with no employer fills it in and clears the flag', async () => {
		let current = row(1, { employer: '', origin: 'interaction' });
		const calls = setup({
			[FIRST]: () => week({ rows: [logged(current)] }),
			'PATCH /api/dol/1': (body) => {
				current = { ...current, ...(body as Partial<DolRow>) };
				return current;
			},
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		await userEvent.click(
			within(table).getByRole('button', {
				name: 'Edit entry for the 11/03 contact with no employer',
			}),
		);
		const dialog = await screen.findByRole('dialog');
		const employer = within(dialog).getByLabelText('Employer');
		expect(employer).toHaveValue('');
		await userEvent.type(employer, 'Acme');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		await vi.waitFor(() =>
			expect(calls).toEqual([{ method: 'PATCH', url: '/api/dol/1', body: { employer: 'Acme' } }]),
		);
		expect(await within(table).findByText('Acme')).toBeInTheDocument();
		expect(screen.queryByText('Employer missing')).toBeNull();
		expect(screen.queryByRole('status', { name: 'Missing employers' })).toBeNull();
	});

	it('says nothing about missing employers when every row has one', async () => {
		setup({ [FIRST]: () => week() });
		await screen.findByText('2/3');
		expect(screen.queryByRole('status', { name: 'Missing employers' })).toBeNull();
		expect(screen.queryByText('Employer missing')).toBeNull();
	});

	it('employer fields offer their jobs, companies and contacts, and fill from a pick', async () => {
		const job = (id: number, title: string, company: string) => ({
			id,
			title,
			company: { id, name: company, logoUrl: null },
		});
		setup({
			[FIRST]: () => week(),
			'GET /api/jobs': () => ({
				jobs: [
					job(1, 'Senior Software Engineer', 'Globex'),
					job(2, 'Staff Engineer', 'Brightplate'),
				],
			}),
			'GET /api/contacts': () => ({
				contacts: [
					{
						id: 6,
						name: 'Kim Lee',
						title: null,
						company: 'Initech',
						email: null,
						phone: '555-0100',
						linkedinUrl: null,
						jobs: [],
					},
					{
						id: 5,
						name: 'Dana Whitfield',
						title: 'Engineering Manager',
						company: null,
						email: 'dana@brightplate.example',
						phone: null,
						linkedinUrl: null,
						jobs: [{ id: 2, title: 'Staff Engineer', company: 'Brightplate', role: 'interviewer' }],
					},
				],
			}),
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Employer contact' }));
		const dialog = await screen.findByRole('dialog');
		const options = (label: string) => {
			const input = within(dialog).getByLabelText(label);
			const list = document.getElementById(input.getAttribute('list') ?? '');
			return [...(list?.querySelectorAll('option') ?? [])].map((o) => o.value);
		};
		await vi.waitFor(() =>
			expect(options('Employer')).toEqual(['Brightplate', 'Globex', 'Initech']),
		);
		expect(options('Person contacted (name, title)')).toEqual([
			'Kim Lee',
			'Dana Whitfield, Engineering Manager',
		]);

		await userEvent.selectOptions(within(dialog).getByLabelText('From a job'), '2');
		expect(within(dialog).getByLabelText('Employer')).toHaveValue('Brightplate');
		expect(within(dialog).getByLabelText('Position applied for')).toHaveValue('Staff Engineer');
		// That employer's people and titles come first.
		expect(options('Person contacted (name, title)')[0]).toBe(
			'Dana Whitfield, Engineering Manager',
		);
		expect(options('Position applied for')).toEqual(['Staff Engineer', 'Senior Software Engineer']);

		await userEvent.type(
			within(dialog).getByLabelText('Person contacted (name, title)'),
			'Dana Whitfield, Engineering Manager',
		);
		expect(within(dialog).getByLabelText('Contact info')).toHaveValue('dana@brightplate.example');
		expect(options('Contact info')).toEqual(['dana@brightplate.example']);
	});

	it('picking another contact replaces the details the first pick filled in', async () => {
		setup({
			[FIRST]: () => week(),
			'GET /api/contacts': () => ({
				contacts: [
					{ id: 6, name: 'Kim Lee', title: null, company: null, email: 'k@x.example', jobs: [] },
					{ id: 7, name: 'Pat Roe', title: null, company: null, phone: '555-0101', jobs: [] },
				],
			}),
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Employer contact' }));
		const dialog = await screen.findByRole('dialog');
		const person = within(dialog).getByLabelText('Person contacted (name, title)');
		await userEvent.type(person, 'Kim Lee');
		expect(within(dialog).getByLabelText('Contact info')).toHaveValue('k@x.example');
		await userEvent.clear(person);
		await userEvent.type(person, 'Pat Roe');
		expect(within(dialog).getByLabelText('Contact info')).toHaveValue('555-0101');
	});

	it('switching to a person with no details clears what the last pick filled', async () => {
		setup({
			[FIRST]: () => week(),
			'GET /api/contacts': () => ({
				contacts: [
					{ id: 6, name: 'Kim Lee', title: null, company: null, email: 'k@x.example', jobs: [] },
					{ id: 7, name: 'Bo Diaz', title: null, company: null, jobs: [] },
				],
			}),
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Employer contact' }));
		const dialog = await screen.findByRole('dialog');
		const person = within(dialog).getByLabelText('Person contacted (name, title)');
		const info = within(dialog).getByLabelText('Contact info');
		await userEvent.type(person, 'Kim Lee');
		expect(info).toHaveValue('k@x.example');
		await userEvent.clear(person);
		expect(info).toHaveValue('');
		await userEvent.type(person, 'Kim Lee');
		await userEvent.clear(person);
		await userEvent.type(person, 'Bo Diaz');
		expect(info).toHaveValue('');
	});

	it('picking a contact leaves Contact info alone when they already typed one', async () => {
		setup({
			[FIRST]: () => week(),
			'GET /api/contacts': () => ({
				contacts: [
					{ id: 6, name: 'Kim Lee', title: null, company: null, email: 'k@x.example', jobs: [] },
				],
			}),
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Employer contact' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.type(within(dialog).getByLabelText('Contact info'), 'careers page');
		await userEvent.type(
			within(dialog).getByLabelText('Person contacted (name, title)'),
			'Kim Lee',
		);
		expect(within(dialog).getByLabelText('Contact info')).toHaveValue('careers page');
	});

	const onTuesday = (employer: string): Ws5Row => ({
		section: 'application',
		date: '2026-11-03',
		position: '',
		employer,
		employerAddress: '',
		personNameTitle: '',
		method: '',
		contactInfo: '',
		result: '',
		activity: '',
		choice: '',
		testActivity: '',
	});

	it('3 activities all on one day: the week warns, and the ring stays short of met', async () => {
		const ws5Rows = ['A', 'B', 'C'].map(onTuesday);
		setup({ [FIRST]: () => week({}, { ws5Rows, count: 3, met: false, sameDay: true }) });
		expect(await screen.findByRole('status', { name: 'All on one day' })).toHaveTextContent(
			'All 3 activities this week are on one day. The DOL',
		);
	});

	it('with reported work, 2 activities on one day still warn: work is not a day', async () => {
		const ws5Rows = ['A', 'B'].map(onTuesday);
		setup({
			[FIRST]: () => week({}, { ws5Rows, count: 3, reportedWork: true, met: false, sameDay: true }),
		});
		expect(await screen.findByRole('status', { name: 'All on one day' })).toHaveTextContent(
			"All 2 activities this week are on one day (the work you reported doesn't count as a day).",
		);
	});

	it('Certify lists each counted activity as plain text, field by field, with Copy', async () => {
		const ws5 = (extra: Partial<Ws5Row>): Ws5Row => ({
			section: 'application',
			date: '2026-11-03',
			position: '',
			employer: '',
			employerAddress: '',
			personNameTitle: '',
			method: '',
			contactInfo: '',
			result: '',
			activity: '',
			choice: '',
			testActivity: '',
			...extra,
		});
		setup({
			// The week is over: it's the one to certify.
			[FIRST]: () =>
				week(
					{ today: '2026-11-10' },
					{
						count: 2,
						ws5Rows: [
							ws5({
								position: 'Sr. Engineer',
								employer: 'M&T Bank',
								employerAddress: "1 St. Paul's Pl",
								result: 'Waiting for response',
							}),
							ws5({
								section: 'interview',
								date: '2026-11-05',
								employer: 'Globex',
								method: 'Zoom',
								result: 'Interview; thank-you sent',
							}),
						],
					},
				),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'What to enter (2)' }));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByRole('heading', { name: /Certify the week of/ })).toHaveTextContent(
			'Certify the week of Monday, November 2, 2026',
		);
		expect(dialog).toHaveTextContent('Monday, November 2, 2026 - Sunday, November 8, 2026');
		expect(within(dialog).getByRole('status', { name: 'Not met yet' })).toHaveTextContent(
			'1 more needed this week.',
		);
		expect(dialog).toHaveTextContent('Number of work search activities made during the week2');
		expect(
			within(dialog).getByRole('button', { name: 'Copy number of work search activities' }),
		).toBeInTheDocument();
		expect(dialog).not.toHaveTextContent('Did you work');
		const [first, second] = within(dialog).getAllByRole('listitem');
		expect(first).toHaveTextContent('1. Applied or sent a resume · Tue Nov 3');
		expect(first).toHaveTextContent('Type of ActivityEMPLOYER CONTACT');
		expect(first).toHaveTextContent(
			'Activity DescriptionSubmitted a job or application and/or resume to employer',
		);
		expect(second).toHaveTextContent('Type of ActivityEMPLOYER CONTACT');
		expect(second).toHaveTextContent('Activity DescriptionInterviewed with employer');
		expect(first).toHaveTextContent('Date of Activity11/03/2026');
		expect(first).toHaveTextContent('Position Applied forSr Engineer');
		expect(first).toHaveTextContent('Business/Employer name and addressM and T Bank 1 St Pauls Pl');
		expect(first).toHaveTextContent(
			'Choose the Result of your contact (choose)Waiting for a response',
		);
		expect(second).toHaveTextContent('Choose a Method of contact (choose)Virtual Meeting');
		expect(second).toHaveTextContent(
			'Choose the Result of your contact (choose)Waiting for a response',
		);
		expect(
			within(dialog).getByRole('button', {
				name: 'Copy business/employer name and address of activity 1',
			}),
		).toBeInTheDocument();
		// Dropdowns are picked, not pasted.
		expect(within(dialog).queryByRole('button', { name: /Copy choose the result/ })).toBeNull();
		expect(within(dialog).queryByRole('note', { name: 'Refused job offer' })).toBeNull();
	});

	it('on its Sunday a week is the one to certify, as the site files it', async () => {
		setup({ [FIRST]: () => week({ today: '2026-11-08' }) });
		expect(await screen.findByRole('button', { name: 'What to enter (2)' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /Certify last week/ })).toBeNull();
		expect(screen.queryByText(/You certify a week from its Sunday on/)).toBeNull();
	});

	it('the week still running points to last week, and opens its Certify there', async () => {
		const LAST = 'GET /api/dol/weeks/2026-10-26';
		setup({
			[FIRST]: () => week(),
			[LAST]: () =>
				week(
					{
						week: { start: '2026-10-26', end: '2026-11-01' },
						today: '2026-11-06',
						refusedOffers: [
							{ jobId: 4, title: 'Designer', company: 'Initech', date: '2026-10-28' },
						],
					},
					{ count: 3, met: true },
				),
		});
		expect(await screen.findByText(/You certify a week from its Sunday on/)).toHaveTextContent(
			'This one ends Sunday, November 8, 2026.',
		);
		expect(screen.getByRole('button', { name: 'What to enter so far (2)' })).toBeInTheDocument();
		await userEvent.click(
			screen.getByRole('button', { name: 'Certify last week (ended Sun Nov 1)' }),
		);
		const dialog = await screen.findByRole('dialog');
		expect(dialog).toHaveTextContent('Certify the week of Monday, October 26, 2026');
		expect(within(dialog).getByRole('note', { name: 'Refused job offer' })).toHaveTextContent(
			'answer "I refused a job offer"',
		);
		expect(within(dialog).getByRole('note', { name: 'Refused job offer' })).toHaveTextContent(
			'Designer at Initech, Wed Oct 28',
		);
		await userEvent.keyboard('{Escape}');
		await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(document.body.style.pointerEvents).toBe('');
	});

	it('the reported work switch saves the week and Certify says the count includes it', async () => {
		const calls = setup({
			[FIRST]: () => week({}, { count: 1, reportedWork: true }),
			'PUT /api/dol/weeks/2026-11-02/work': () => ({
				weekStart: '2026-11-02',
				reportedWork: false,
			}),
		});
		const toggle = await screen.findByRole('switch', { name: 'I reported work this week' });
		expect(toggle).toBeChecked();
		await userEvent.click(await screen.findByRole('button', { name: 'What to enter so far (1)' }));
		const dialog = await screen.findByRole('dialog');
		expect(dialog).toHaveTextContent('Number of work search activities made during the week1');
		expect(dialog).toHaveTextContent('Includes the work you reported');
		expect(within(dialog).queryAllByRole('listitem')).toHaveLength(0);
		await userEvent.keyboard('{Escape}');
		await userEvent.click(toggle);
		await vi.waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PUT',
				url: '/api/dol/weeks/2026-11-02/work',
				body: { worked: false },
			}),
		);
	});

	it('an interview suggestion with no method waits for a real one before it logs', async () => {
		const suggestion = row(7, {
			state: 'suggested',
			origin: 'interview',
			section: 'interview',
			method: '',
			employer: 'Datadog',
		});
		const calls = setup({
			[FIRST]: () => week({ rows: [], suggested: [suggestion] }),
			'POST /api/dol/7/confirm': () => row(7, { method: 'Zoom' }),
		});
		const card = (await screen.findByText(/Datadog/)).closest(
			'[data-slot="suggestion"]',
		) as HTMLElement;
		await userEvent.click(within(card).getByRole('button', { name: 'Log it' }));
		const logIt = within(card).getByRole('button', { name: 'Log it' });
		expect(logIt).toBeDisabled();
		await userEvent.selectOptions(within(card).getByLabelText('Method'), 'Zoom');
		await userEvent.click(logIt);
		await vi.waitFor(() =>
			expect(calls).toContainEqual({
				method: 'POST',
				url: '/api/dol/7/confirm',
				body: { method: 'Zoom' },
			}),
		);
	});

	it('manual entry requires employer for employer contacts', async () => {
		const calls = setup({
			[FIRST]: () => week(),
			'POST /api/dol': () => json(201, row(9, { origin: 'manual' })),
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Employer contact' }));
		const dialog = await screen.findByRole('dialog');
		const employer = within(dialog).getByLabelText('Employer');
		expect(employer).toBeRequired();
		expect(within(dialog).getByLabelText('Date')).toHaveValue('2026-11-06');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		expect(employer).toBeInvalid();
		expect(calls).toEqual([]);

		// A new employer contact starts as an application; the kind follows the WS 5 (11/26) sections.
		const kind = within(dialog).getByLabelText('Kind of activity');
		expect(kind).toHaveValue('application');
		expect(
			within(kind)
				.getAllByRole('option')
				.map((o) => o.textContent),
		).toEqual(['Applied or sent a resume', 'Interviewed', 'Other employer contact']);
		await userEvent.selectOptions(kind, 'interview');
		await userEvent.type(employer, 'Globex');
		await userEvent.type(within(dialog).getByLabelText('Employer address (optional)'), '1 Main St');
		// An interview only really happens in person, by phone or on a video call, and has no default.
		const method = within(dialog).getByLabelText('Method');
		expect(method).toHaveValue('');
		expect(
			within(method)
				.getAllByRole('option')
				.map((o) => o.textContent),
		).toEqual(['Choose…', 'In person', 'Phone', 'Zoom', 'Google Meet', 'Microsoft Teams']);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		expect(calls).toEqual([]);
		await userEvent.selectOptions(method, 'Phone');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		await vi.waitFor(() =>
			expect(calls).toEqual([
				{
					method: 'POST',
					url: '/api/dol',
					body: {
						type: 'employer_contact',
						date: '2026-11-06',
						employer: 'Globex',
						employerAddress: '1 Main St',
						method: 'Phone',
						position: '',
						personNameTitle: '',
						contactInfo: '',
						result: '',
						section: 'interview',
					},
				},
			]),
		);
	});

	it('other activity entry posts the activity text', async () => {
		const calls = setup({
			[FIRST]: () => week(),
			'POST /api/dol': () => json(201, row(9, { type: 'other', origin: 'manual' })),
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Other activity' }));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByLabelText('Kind of activity')).toHaveValue('job_search');
		// Searching for jobs names no place; a job fair has a location.
		expect(within(dialog).queryByLabelText(/Location/)).toBeNull();
		await userEvent.selectOptions(within(dialog).getByLabelText('Kind of activity'), 'job_fair');
		await userEvent.type(
			within(dialog).getByLabelText('Activity name or description'),
			'Career fair',
		);
		await userEvent.type(
			within(dialog).getByLabelText('Activity location (optional)'),
			'Javits Center',
		);
		// The site's own Yes / No, required before saving.
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		expect(calls).toEqual([]);
		await userEvent.selectOptions(
			within(dialog).getByLabelText('Did you apply for or submit your resume for any jobs?'),
			'Yes',
		);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		await vi.waitFor(() =>
			expect(calls).toEqual([
				{
					method: 'POST',
					url: '/api/dol',
					body: {
						type: 'other',
						date: '2026-11-06',
						activity: 'Career fair',
						employer: 'Javits Center',
						choice: 'Yes',
						testActivity: '',
						section: 'job_fair',
					},
				},
			]),
		);
	});

	it('each other activity asks what the site asks: a career center its resource, Other explained', async () => {
		setup({ [FIRST]: () => week() });
		await userEvent.click(await screen.findByRole('button', { name: '+ Other activity' }));
		const dialog = await screen.findByRole('dialog');
		const kind = within(dialog).getByLabelText('Kind of activity');
		await userEvent.selectOptions(kind, 'career_center');
		expect(within(dialog).getByLabelText('Local career center name')).toBeRequired();
		expect(within(dialog).queryByLabelText('Other, please explain')).toBeNull();
		await userEvent.selectOptions(
			within(dialog).getByLabelText('Resources used'),
			'Other, Please explain',
		);
		expect(within(dialog).getByLabelText('Other, please explain')).toBeRequired();
		await userEvent.selectOptions(kind, 'agency');
		expect(
			within(dialog).getByLabelText(
				'Name of agency, placement service, union, school or professional organization',
			),
		).toBeRequired();
		expect(within(dialog).queryByLabelText(/Describe your activity/)).toBeNull();
		await userEvent.selectOptions(kind, 'test');
		expect(within(dialog).getByLabelText('Type of test or exam')).toBeRequired();
		expect(within(dialog).getByLabelText('Test or exam activity')).toBeRequired();
		expect(within(dialog).getByLabelText('Name or description of test or exam')).toBeRequired();
	});

	it('editing a row patches only the changed fields', async () => {
		const calls = setup({
			[FIRST]: () => week({ rows: [logged(row(1))] }),
			'PATCH /api/dol/1': () => row(1, { result: 'Offer call' }),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		await userEvent.click(within(table).getByRole('button', { name: 'Edit entry for Acme' }));
		const dialog = await screen.findByRole('dialog');
		const result = within(dialog).getByLabelText('Result');
		await userEvent.clear(result);
		await userEvent.type(result, 'Offer call');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		await vi.waitFor(() =>
			expect(calls).toEqual([
				{ method: 'PATCH', url: '/api/dol/1', body: { result: 'Offer call' } },
			]),
		);
	});

	it('deleting asks first, and explains a 409 from attached proof', async () => {
		const calls = setup({
			[FIRST]: () => week({ rows: [logged(row(1))] }),
			'DELETE /api/dol/1': () => json(409, { error: 'conflict' }),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		await userEvent.click(within(table).getByRole('button', { name: 'Delete entry for Acme' }));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByText('Delete this DOL entry?')).toBeInTheDocument();
		expect(calls).toEqual([]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
		expect(await screen.findByText(/Remove its proof files first/)).toBeInTheDocument();
		expect(calls).toEqual([{ method: 'DELETE', url: '/api/dol/1', body: undefined }]);
	});

	it("a deleted entry folds away at once, and comes back with the reason if it can't go", async () => {
		let answer: (r: Response) => void = () => {};
		setup({
			[FIRST]: () => week({ rows: [logged(row(1))] }),
			'DELETE /api/dol/1': () => new Promise<Response>((r) => (answer = r)),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		const entry = within(table).getByText('Acme').closest('li') as HTMLElement;
		await userEvent.click(within(table).getByRole('button', { name: 'Delete entry for Acme' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
		);
		await vi.waitFor(() => expect(entry).toHaveAttribute('aria-hidden', 'true'));
		expect(
			within(entry).getByRole('button', { name: 'Edit entry for Acme', hidden: true }),
		).toBeDisabled();
		await act(async () => answer(json(500, { error: 'boom' })));
		expect(await screen.findByText("Couldn't delete that entry.")).toBeInTheDocument();
		await vi.waitFor(() => expect(entry).not.toHaveAttribute('aria-hidden'));
	});

	it('logging a suggestion folds its card at once, and the logged entry flashes', async () => {
		const suggestion = row(8, {
			state: 'suggested',
			type: 'other',
			origin: 'review',
			employer: '',
			activity: 'Searched for jobs',
			method: '',
		});
		let answer: (r: Response) => void = () => {};
		let confirmed = false;
		setup({
			[FIRST]: () =>
				confirmed
					? week({ rows: [logged({ ...suggestion, state: 'logged' })] })
					: week({ rows: [], suggested: [suggestion] }),
			'POST /api/dol/8/confirm': () => new Promise<Response>((r) => (answer = r)),
		});
		const card = (await screen.findByText(/Searched for jobs/)).closest(
			'[data-slot="suggestion"]',
		) as HTMLElement;
		await userEvent.click(within(card).getByRole('button', { name: 'Log it' }));
		await vi.waitFor(() => expect(card.parentElement).toHaveAttribute('aria-hidden', 'true'));
		confirmed = true;
		await act(async () => answer(json(200, { ...suggestion, state: 'logged' })));
		const list = await screen.findByRole('list', { name: 'Other activities' });
		const entry = within(list).getByText('Searched for jobs').closest('li') as HTMLElement;
		await vi.waitFor(() => expect(entry).toHaveAttribute('data-pulse', 'ok'));
	});

	it("a suggestion that can't be dismissed comes back with a note", async () => {
		const suggestion = row(7, { state: 'suggested', origin: 'interview', employer: 'Datadog' });
		setup({
			[FIRST]: () => week({ rows: [], suggested: [suggestion] }),
			'POST /api/dol/7/dismiss': () => json(500, { error: 'boom' }),
		});
		const card = (await screen.findByText(/Datadog/)).closest(
			'[data-slot="suggestion"]',
		) as HTMLElement;
		await userEvent.click(within(card).getByRole('button', { name: 'Not applicable' }));
		expect(await screen.findByText("Couldn't dismiss that suggestion.")).toBeInTheDocument();
		await vi.waitFor(() => expect(card.parentElement).not.toHaveAttribute('aria-hidden'));
		expect(within(card).getByRole('button', { name: 'Not applicable' })).toBeEnabled();
	});

	it('an edit says Saving… while it saves, and the entry flashes once it lands', async () => {
		let answer: (r: Response) => void = () => {};
		setup({
			[FIRST]: () => week({ rows: [logged(row(1))] }),
			'PATCH /api/dol/1': () => new Promise<Response>((r) => (answer = r)),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		await userEvent.click(within(table).getByRole('button', { name: 'Edit entry for Acme' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.type(within(dialog).getByLabelText('Result'), '!');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		expect(within(dialog).getByRole('button', { name: 'Saving…' })).toBeDisabled();
		await act(async () => answer(json(200, row(1))));
		await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		const entry = within(screen.getByRole('list', { name: 'Employer contacts' }))
			.getByText('Acme')
			.closest('li') as HTMLElement;
		await vi.waitFor(() => expect(entry).toHaveAttribute('data-pulse', 'ok'));
	});

	it('a new entry flashes once it appears', async () => {
		const added = logged(
			row(9, { type: 'other', employer: '', activity: 'Searched Indeed', origin: 'manual' }),
		);
		let saved = false;
		setup({
			[FIRST]: () => week({ rows: saved ? [logged(row(1)), added] : [logged(row(1))] }),
			'POST /api/dol': () => {
				saved = true;
				return json(201, added);
			},
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Other activity' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.selectOptions(within(dialog).getByLabelText('Kind of activity'), 'job_fair');
		await userEvent.type(
			within(dialog).getByLabelText('Activity name or description'),
			'Searched Indeed',
		);
		await userEvent.selectOptions(
			within(dialog).getByLabelText('Did you apply for or submit your resume for any jobs?'),
			'Yes',
		);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		const list = await screen.findByRole('list', { name: 'Other activities' });
		const entry = within(list).getByText('Searched Indeed').closest('li') as HTMLElement;
		await vi.waitFor(() => expect(entry).toHaveAttribute('data-pulse', 'ok'));
	});

	it('export links point at week ws5.pdf', async () => {
		setup({ [FIRST]: () => week() });
		expect(await screen.findByRole('link', { name: 'WS5 for this week (PDF)' })).toHaveAttribute(
			'href',
			`/api/dol/weeks/${WEEK.start}/ws5.pdf`,
		);
		expect(screen.getByRole('link', { name: 'CSV (date range)' })).toHaveAttribute(
			'href',
			`/api/dol/export.csv?from=${WEEK.start}&to=${WEEK.end}`,
		);
		await userEvent.clear(screen.getByLabelText('From'));
		await userEvent.type(screen.getByLabelText('From'), '2026-10-01');
		expect(screen.getByRole('link', { name: 'Audit packet (date range)' })).toHaveAttribute(
			'href',
			`/api/dol/packet.zip?from=2026-10-01&to=${WEEK.end}`,
		);
	});

	it('changing weeks keeps one Certify section, for the week shown', async () => {
		setup({
			[FIRST]: () => week(),
			'GET /api/dol/weeks/2026-11-01': () => ({
				...week({ rows: [] }, { count: 0 }),
				week: { start: '2026-10-26', end: '2026-11-01' },
			}),
			'GET /api/dol/weeks/2026-10-25': () => ({
				...week({ rows: [] }, { count: 1 }),
				week: { start: '2026-10-19', end: '2026-10-25' },
			}),
		});
		await screen.findByText('2/3');
		await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		await screen.findByText(/Oct 26 – Nov 1/);
		await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		await screen.findByText(/Oct 19 – Oct 25/);
		expect(screen.getAllByRole('heading', { name: /^Certify/ })).toHaveLength(1);
	});

	it('week arrows load the neighbouring week', async () => {
		setup({
			[FIRST]: () => week(),
			'GET /api/dol/weeks/2026-11-01': () => ({
				...week({ rows: [], deadline: 'missed' }),
				week: { start: '2026-10-26', end: '2026-11-01' },
			}),
		});
		await screen.findByText('2/3');
		await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		expect(await screen.findByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
		expect(screen.getByText('Missed')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Next week' })).toBeEnabled();
	});

	it('week arrows and Review put the week in ?date, so reopening the page stays on it', async () => {
		mockRoutes({
			'GET /api/settings': () => ({ dol: { timeZone: TZ, required: 3 } }),
			[FIRST]: () => week(),
			'GET /api/dol/weeks/2026-11-01': () => ({
				...week({ rows: [], deadline: 'missed', earlier: { count: 1, latest: '2026-10-20' } }),
				week: { start: '2026-10-26', end: '2026-11-01' },
			}),
			'GET /api/dol/weeks/2026-10-20': () => ({
				...week({ rows: [] }),
				week: { start: '2026-10-19', end: '2026-10-25' },
			}),
		});
		render(
			<MemoryRouter initialEntries={['/dol']}>
				<Dol />
				<Probe />
			</MemoryRouter>,
		);
		await screen.findByText('2/3');
		await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		expect(await screen.findByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
		expect(search).toBe('?date=2026-11-01');
		const note = await screen.findByRole('status', { name: 'Earlier suggestions' });
		await userEvent.click(within(note).getByRole('button', { name: 'Review' }));
		expect(await screen.findByText(/Oct 19 – Oct 25/)).toBeInTheDocument();
		expect(search).toBe('?date=2026-10-20');
	});

	it('shows Loading… until the week arrives', async () => {
		setup({ [FIRST]: () => week() });
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await screen.findByText('2/3');
		expect(screen.queryByText('Loading…')).toBeNull();
	});

	it('a failed load offers Try again, which loads the week', async () => {
		let fail = true;
		setup({ [FIRST]: () => (fail ? json(500, { error: 'internal' }) : week()) });
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this week.");
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('2/3')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('when settings fail to load, Try again loads them and the week', async () => {
		let fail = true;
		mockRoutes({
			'GET /api/settings': () =>
				fail ? json(500, { error: 'internal' }) : { dol: { timeZone: TZ, required: 3 } },
			[FIRST]: () => week(),
		});
		render(
			<MemoryRouter initialEntries={['/dol']}>
				<Dol />
			</MemoryRouter>,
		);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this week.");
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('2/3')).toBeInTheDocument();
	});

	it('points to unconfirmed suggestions from earlier weeks and opens the newest', async () => {
		setup({
			[FIRST]: () => week({ earlier: { count: 2, latest: '2026-10-30' } }),
			'GET /api/dol/weeks/2026-10-30': () => ({
				...week({ rows: [] }),
				week: { start: '2026-10-26', end: '2026-11-01' },
			}),
		});
		const note = await screen.findByRole('status', { name: 'Earlier suggestions' });
		expect(note).toHaveTextContent('2 unconfirmed from earlier weeks');
		await userEvent.click(within(note).getByRole('button', { name: 'Review' }));
		expect(await screen.findByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
	});

	it('says nothing about earlier weeks when there are none', async () => {
		setup({ [FIRST]: () => week() });
		await screen.findByText('2/3');
		expect(screen.queryByRole('status', { name: 'Earlier suggestions' })).toBeNull();
	});

	it('opens the week named in ?date=', async () => {
		setup(
			{
				'GET /api/dol/weeks/2026-10-30': () => ({
					...week({ rows: [] }),
					week: { start: '2026-10-26', end: '2026-11-01' },
				}),
			},
			'/dol?date=2026-10-30',
		);
		expect(await screen.findByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
	});

	it.each([
		[400, "Couldn't save that. The date can't be in the future."],
		[500, "Couldn't save that. Try again."],
	])('a %i from saving an entry says why', async (status, message) => {
		setup({
			[FIRST]: () => week(),
			'POST /api/dol': () => json(status, { error: 'x' }),
		});
		await userEvent.click(await screen.findByRole('button', { name: '+ Other activity' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.type(within(dialog).getByLabelText('Describe your activity'), 'Career fair');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save entry' }));
		expect(await within(dialog).findByText(message)).toBeInTheDocument();
	});

	it('a 409 from logging a suggestion says it was already logged or cancelled', async () => {
		const suggestion = row(7, { state: 'suggested', origin: 'interview', employer: 'Datadog' });
		setup({
			[FIRST]: () => week({ rows: [], suggested: [suggestion] }),
			'POST /api/dol/7/confirm': () => json(409, { error: 'conflict' }),
		});
		const card = (await screen.findByText(/Datadog/)).closest(
			'[data-slot="suggestion"]',
		) as HTMLElement;
		await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Log it' }));
		expect(
			await within(dialog).findByText('This was already logged, or its interview was cancelled.'),
		).toBeInTheDocument();
	});

	it('shows Uploading… and ignores another pick while a proof uploads', async () => {
		let finish: (r: Response) => void = () => {};
		const calls = setup({
			[FIRST]: () => week({ rows: [logged(row(1))] }),
			'POST /api/dol/1/attachments': () =>
				new Promise<Response>((r) => {
					finish = r;
				}),
		});
		await screen.findByRole('list', { name: 'Employer contacts' });
		const input = document.querySelector('input[type="file"]') as HTMLInputElement;
		const pdf = new File(['x'], 'a.pdf', { type: 'application/pdf' });
		await userEvent.upload(input, pdf);
		const clip = await screen.findByRole('button', { name: 'Attach proof to Acme' });
		await waitFor(() => expect(clip).toBeDisabled());
		expect(clip).toHaveTextContent('Uploading…');
		fireEvent.change(input, { target: { files: [pdf] } });
		expect(calls).toHaveLength(1);
		finish(json(201, {}));
		await waitFor(() => expect(clip).toBeEnabled());
		expect(clip).not.toHaveTextContent('Uploading…');
	});

	it('reloads the week when the page is shown again, so the form follows a new today', async () => {
		let today = '2026-11-06';
		setup({ [FIRST]: () => week({ today }) });
		await screen.findByText('2/3');
		today = '2026-11-07';
		act(() => {
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await userEvent.click(screen.getByRole('button', { name: '+ Other activity' }));
		const dialog = await screen.findByRole('dialog');
		await waitFor(() => expect(within(dialog).getByLabelText('Date')).toHaveValue('2026-11-07'));
		expect(within(dialog).getByLabelText('Date')).toHaveAttribute('max', '2026-11-07');
	});

	it('a slow reload of the old week does not replace the week navigated to', async () => {
		let slow: (r: Response) => void = () => {};
		let held = false;
		setup({
			[FIRST]: () => {
				// The first load answers at once; the reload after the change is held.
				if (!held) return week({ rows: [logged(row(1))] });
				return new Promise<Response>((r) => {
					slow = r;
				});
			},
			'DELETE /api/dol/1': () => {
				held = true;
				return json(204, null);
			},
			'GET /api/dol/weeks/2026-11-01': () => ({
				...week({ rows: [], deadline: 'missed' }),
				week: { start: '2026-10-26', end: '2026-11-01' },
			}),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		await userEvent.click(within(table).getByRole('button', { name: 'Delete entry for Acme' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
		);
		await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		expect(await screen.findByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
		await act(async () => {
			slow(json(200, week()));
		});
		expect(screen.getByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
	});

	it('a reload after navigating reloads the week shown, not the one it started on', async () => {
		let release: () => void = () => {};
		const calls = setup({
			[FIRST]: () => week({ rows: [logged(row(1))] }),
			'DELETE /api/dol/1': () =>
				new Promise<Response>((r) => {
					release = () => r(json(204, null));
				}),
			'GET /api/dol/weeks/2026-11-01': () => ({
				...week({ rows: [], deadline: 'missed' }),
				week: { start: '2026-10-26', end: '2026-11-01' },
			}),
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		await userEvent.click(within(table).getByRole('button', { name: 'Delete entry for Acme' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
		);
		await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		expect(await screen.findByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
		await act(async () => release());
		await waitFor(() => expect(calls).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.getByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
	});

	it('after a week fails to load, a reload keeps to the week on screen', async () => {
		let tries = 0;
		setup({
			[FIRST]: () => week({ rows: [logged(row(1))] }),
			'DELETE /api/dol/1': () => json(204, null),
			'GET /api/dol/weeks/2026-11-01': () =>
				++tries === 1
					? json(500, { error: 'internal' })
					: { ...week({ rows: [] }), week: { start: '2026-10-26', end: '2026-11-01' } },
		});
		const table = await screen.findByRole('list', { name: 'Employer contacts' });
		await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		expect(await screen.findByText(/Couldn't load this week/)).toBeInTheDocument();
		await userEvent.click(within(table).getByRole('button', { name: 'Delete entry for Acme' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
		);
		await waitFor(() => expect(screen.queryByText(/Couldn't load this week/)).toBeNull());
		expect(screen.getByText(/Nov 2 – Nov 8/)).toBeInTheDocument();
		expect(tries).toBe(1);
	});

	it('refuses a proof over 10 MB before uploading, and still sends one of exactly 10 MB', async () => {
		const MB10 = 10 * 1024 * 1024;
		const calls = setup({
			[FIRST]: () => week(),
			'POST /api/dol/1/attachments': () => json(201, {}),
		});
		await screen.findByText('2/3');
		const input = document.querySelector('input[type="file"]') as HTMLInputElement;
		const pdf = (name: string, size: number) =>
			new File([new Uint8Array(size)], name, { type: 'application/pdf' });

		await userEvent.upload(input, pdf('scan.pdf', MB10 + 1));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'scan.pdf is over 10 MB. Proof files can be up to 10 MB each.',
		);
		expect(calls).toEqual([]);

		await userEvent.upload(input, pdf('ok.pdf', MB10));
		await vi.waitFor(() =>
			expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/dol/1/attachments']),
		);
	});
});

describe('Dol: the week-met ring', () => {
	afterEach(() => {
		vi.useRealTimers();
	});
	/** Fake timers that still let userEvent and findBy run: the ring is timed, not waited for. */
	function fakeTime() {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	}
	const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

	const RUN: DolWeekResponse['run'] = {
		weeks: [
			{ start: '2026-09-21', met: true, current: false },
			{ start: '2026-09-28', met: false, current: false },
			{ start: '2026-10-05', met: true, current: false },
			{ start: '2026-10-12', met: true, current: false },
			{ start: '2026-10-19', met: true, current: false },
			{ start: '2026-10-26', met: true, current: false },
			{ start: '2026-11-02', met: true, current: true },
		],
		inARow: 6,
	};
	const KEY = 'lf_moment:ring:2026-11-02';
	const metWeek = () =>
		week(
			{
				deadline: 'ok',
				run: RUN,
				rows: [logged(row(1)), logged(row(2)), logged(row(3, { date: '2026-11-05' }))],
			},
			{ met: true },
		);
	const notMetWeek = () =>
		week({
			run: { weeks: RUN.weeks.map((w) => ({ ...w, met: w.current ? false : w.met })), inARow: 0 },
		});

	function spoken(routes: Record<string, (body: unknown) => unknown>) {
		mockRoutes({
			'GET /api/settings': () => ({ dol: { timeZone: TZ, required: 3 } }),
			...routes,
		});
		return render(
			<Announcer>
				<MemoryRouter initialEntries={['/dol']}>
					<Dol />
				</MemoryRouter>
			</Announcer>,
		);
	}
	const ring = () => screen.findByRole('img', { name: '3 of 3 activities logged' });

	it('the first view of a met week plays and announces it, ending on the strip and the run', async () => {
		fakeTime();
		spoken({ [FIRST]: metWeek });
		expect(await ring()).toHaveAttribute('data-celebrate', 'true');
		await waitFor(() =>
			expect(screen.getByTestId('announcer')).toHaveTextContent(
				'Requirement met, 6 weeks in a row',
			),
		);
		expect(localStorage.getItem(KEY)).not.toBeNull();
		// The line comes last.
		expect(screen.queryByText('6 weeks in a row.')).not.toBeInTheDocument();
		await wait(RING_END_MS);
		expect(screen.getByText('6 weeks in a row.')).toBeInTheDocument();
		expect(await ring()).toHaveAttribute('data-celebrate', 'false');
		expect(screen.getByText('3/3')).toBeInTheDocument();
		expect(screen.getByText('Requirement met')).toBeInTheDocument();
		expect(screen.getByRole('img', { name: '6 of the last 7 weeks met' })).toBeInTheDocument();
	});

	it('a later view of the same met week shows the end state only', async () => {
		fakeTime();
		localStorage.setItem(KEY, '1');
		spoken({ [FIRST]: metWeek });
		expect(await ring()).toHaveAttribute('data-celebrate', 'false');
		expect(screen.getByText('3/3')).toBeInTheDocument();
		expect(screen.getByText('6 weeks in a row.')).toBeInTheDocument();
		expect(screen.getByText('Requirement met')).toBeInTheDocument();
		// Past where a first view would have spoken: nothing was said.
		await wait(RING_END_MS);
		expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
	});

	it('a view of the week not met forgets it, so meeting it again plays again', async () => {
		localStorage.setItem(KEY, '1');
		const { unmount } = spoken({ [FIRST]: notMetWeek });
		await screen.findByText('2/3');
		// Forgotten in an effect, which can run just after the text shows.
		await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
		// The strip shows for the current week; there is no run to speak of yet.
		expect(screen.getByRole('img', { name: '5 of the last 7 weeks met' })).toBeInTheDocument();
		expect(screen.queryByText(/in a row/)).not.toBeInTheDocument();
		unmount();
		spoken({ [FIRST]: metWeek });
		expect(await ring()).toHaveAttribute('data-celebrate', 'true');
	});

	it('after it played, going to the week before and back shows the end state, not a replay', async () => {
		const user = fakeTime();
		spoken({
			[FIRST]: metWeek,
			'GET /api/dol/weeks/2026-11-01': () => ({
				...week({ rows: [], deadline: 'missed' }),
				week: { start: '2026-10-26', end: '2026-11-01' },
			}),
			'GET /api/dol/weeks/2026-11-02': metWeek,
		});
		expect(await ring()).toHaveAttribute('data-celebrate', 'true');
		await wait(RING_END_MS);
		expect(await ring()).toHaveAttribute('data-celebrate', 'false');
		await user.click(screen.getByRole('button', { name: 'Previous week' }));
		expect(await screen.findByText(/Oct 26 – Nov 1/)).toBeInTheDocument();
		await user.click(screen.getByRole('button', { name: 'Next week' }));
		expect(await screen.findByText(/Nov 2 – Nov 8/)).toBeInTheDocument();
		expect(await ring()).toHaveAttribute('data-celebrate', 'false');
		expect(screen.getByText('3/3')).toBeInTheDocument();
		expect(screen.getByText('6 weeks in a row.')).toBeInTheDocument();
	});

	it('a past week shows no strip and plays nothing', async () => {
		fakeTime();
		spoken({
			[FIRST]: () => ({ ...metWeek(), today: '2026-11-12' }),
		});
		expect(await ring()).toHaveAttribute('data-celebrate', 'false');
		await wait(RING_END_MS);
		expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
		expect(screen.queryByRole('img', { name: /weeks met/ })).not.toBeInTheDocument();
		expect(localStorage.getItem(KEY)).toBeNull();
	});
});
