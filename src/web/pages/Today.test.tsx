import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobListItem, TodayResponse } from '../../shared/api';
import { thankYou } from '../features/drafts/fixtures';
import { emailCard, idleProgress, proposal } from '../features/mail/fixtures';
import { matchesResponse, matchItem } from '../features/matches/fixtures';
import { Announcer } from '../features/moments/announce';
import { RING_END_MS } from '../features/moments/useRingMoment';
import { wrapUpItem } from '../features/wrapup/fixtures';
import { type Call, json, mockRoutes } from '../test-api';
import { Today } from './Today';

const empty: TodayResponse & { dol: NonNullable<TodayResponse['dol']> } = {
	today: '2026-11-05',
	timeZone: 'America/New_York',
	greetingName: 'casey',
	interviews: [],
	tomorrow: [],
	tasks: [],
	dol: {
		count: 0,
		required: 3,
		met: false,
		sameDay: false,
		deadline: 'ok',
		weekEnd: '2026-11-08',
		weekStart: '2026-11-02',
		earlier: { count: 0, latest: null },
		run: { weeks: [], inARow: 0 },
	},
	quiet: [],
	withdrawStatusId: 8,
	pastRounds: [],
	hasJobs: true,
};

const quietJob = {
	id: 4,
	title: 'Senior Software Engineer',
	company: { id: 2, name: 'Linear', logoUrl: null },
	status: { id: 2, label: 'Applied', role: 'applied', position: 2, isEnd: false, hidden: false },
	lastContact: '2026-10-29',
	daysQuiet: 12,
	nextStep: null,
} as JobListItem;

function mount(body: TodayResponse, routes: Parameters<typeof mockRoutes>[0] = {}) {
	const calls: Call[] = mockRoutes({
		'GET /api/today': () => body,
		// Check on open runs on every visit; left out of `calls` unless a test asks for it.
		'POST /api/mail/sync-sent': () => {
			calls.splice(
				calls.findIndex((c) => c.url === '/api/mail/sync-sent'),
				1,
			);
			return { skipped: 'recent' };
		},
		...routes,
	});
	render(
		<MemoryRouter>
			<Today />
		</MemoryRouter>,
	);
	return calls;
}

const tile = (name: string) => screen.getByRole('region', { name });

afterEach(() => {
	vi.useRealTimers();
});

/** A round on the fixtures' day (2026-11-05), at `hour` UTC (10:30 AM ET is 15:30). */
const round = (
	o: Partial<TodayResponse['interviews'][number]> = {},
): TodayResponse['interviews'][number] => ({
	id: 1,
	jobId: 1,
	round: 1,
	kind: 'phone_screen',
	startsAt: '2026-11-05T14:30:00Z',
	durationMin: 60,
	location: null,
	people: null,
	prepNotes: null,
	outcome: 'pending',
	createdAt: 0,
	thankYou: null,
	job: { title: 'Senior Engineer', company: 'Larkspur', logoUrl: null },
	...o,
});

describe('Today', () => {
	// The fixtures' day, before its rounds: 7 AM ET. Tests that need later move the clock.
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-11-05T12:00:00Z') });
	});

	it('points a new install to Pipeline', async () => {
		mount({ ...empty, hasJobs: false });
		const link = await screen.findByRole('link', { name: 'Pipeline' });
		expect(link).toHaveAttribute('href', '/pipeline');
		expect(link.closest('p')).toHaveTextContent('No jobs yet. Add your first one in Pipeline.');
	});

	it('no pointer once a job exists', async () => {
		mount(empty);
		await screen.findByRole('heading', { level: 1 });
		expect(screen.queryByText(/No jobs yet/)).toBeNull();
	});

	it('Today page renders tiles and empty states', async () => {
		mount(empty);
		expect(await screen.findByRole('heading', { level: 1, name: /casey/ })).toBeInTheDocument();
		expect(screen.getByText('Thursday, November 5')).toBeInTheDocument();

		expect(within(tile('DOL work search')).getByText('0/3')).toBeInTheDocument();
		expect(within(tile('DOL work search')).getByText('3 more by Sun')).toBeInTheDocument();
		expect(within(tile('DOL work search')).getByRole('link')).toHaveAttribute('href', '/dol');
		expect(within(tile('Today')).getByText('0')).toBeInTheDocument();
		expect(within(tile('Tasks due')).getByText('0')).toBeInTheDocument();
		expect(within(tile('Quiet > 7 days')).getByText('0')).toBeInTheDocument();

		expect(screen.getByText('Nothing scheduled today.')).toBeInTheDocument();
		expect(screen.getByText('No applications waiting on a reply.')).toBeInTheDocument();
	});

	it('agenda lists interviews by time and due tasks, with overdue flagged', async () => {
		mount({
			...empty,
			greetingName: 'Renée',
			interviews: [
				{
					id: 1,
					jobId: 1,
					round: 2,
					kind: 'technical',
					startsAt: '2026-11-05T15:30:00Z',
					durationMin: 60,
					location: 'Zoom',
					people: 'Sam Lee',
					prepNotes: null,
					outcome: 'pending',
					createdAt: 0,
					job: { title: 'Eng Manager, APM', company: 'Datadog', logoUrl: null },
				},
			],
			tasks: [
				{
					id: 3,
					jobId: null,
					contactId: 1,
					title: 'Follow up with Priya',
					dueDate: '2026-11-03',
					doneAt: null,
					createdAt: 0,
					overdue: true,
					job: null,
					contact: { name: 'Priya Shah' },
				},
			],
			dol: { ...empty.dol, count: 3, met: true },
			quiet: [quietJob],
		});
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		const items = within(agenda).getAllByRole('listitem');
		expect(items[0]).toHaveTextContent('10:30 AM');
		expect(items[0]).toHaveTextContent('Round 2 · Technical');
		expect(items[0]).toHaveTextContent('Datadog · Eng Manager, APM');
		expect(items[1]).toHaveTextContent('Follow up with Priya');
		expect(within(items[1] as HTMLElement).getByText('Overdue')).toHaveAttribute(
			'data-tone',
			'warn',
		);

		expect(within(tile('Today')).getByText('1')).toBeInTheDocument();
		expect(within(tile('Tasks due')).getByText('1 overdue')).toBeInTheDocument();
		expect(within(tile('DOL work search')).getByText('Done for this week')).toBeInTheDocument();

		const waiting = screen.getByRole('region', { name: 'Waiting on a reply' });
		expect(within(waiting).getByText('Senior Software Engineer')).toBeInTheDocument();
		expect(within(waiting).getByText(/Linear · 12 days quiet/)).toBeInTheDocument();
		expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Renée');
	});

	it('rows link to where they belong: jobs, and a task with only a person to that person', async () => {
		mount({
			...empty,
			interviews: [
				{
					id: 1,
					jobId: 11,
					round: 1,
					kind: 'technical',
					startsAt: '2026-11-05T15:30:00Z',
					durationMin: 60,
					location: null,
					people: null,
					prepNotes: null,
					outcome: 'pending',
					createdAt: 0,
					job: { title: 'Eng Manager, APM', company: 'Datadog', logoUrl: null },
				},
			],
			tasks: [
				{
					id: 3,
					jobId: 12,
					contactId: null,
					title: 'Send portfolio',
					dueDate: '2026-11-05',
					doneAt: null,
					createdAt: 0,
					overdue: false,
					job: { title: 'Staff Engineer' },
					contact: null,
				},
				{
					id: 4,
					jobId: null,
					contactId: 1,
					title: 'Follow up with Priya',
					dueDate: '2026-11-05',
					doneAt: null,
					createdAt: 0,
					overdue: false,
					job: null,
					contact: { name: 'Priya Shah' },
				},
				{
					id: 5,
					jobId: null,
					contactId: null,
					title: 'Update portfolio site',
					dueDate: '2026-11-05',
					doneAt: null,
					createdAt: 0,
					overdue: false,
					job: null,
					contact: null,
				},
			],
			quiet: [quietJob],
		});
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		expect(within(agenda).getByRole('link', { name: /Round 1 · Technical/ })).toHaveAttribute(
			'href',
			'/pipeline?job=11',
		);
		expect(within(agenda).getByRole('link', { name: /Send portfolio/ })).toHaveAttribute(
			'href',
			'/pipeline?job=12',
		);
		const person = within(agenda).getByRole('link', { name: /Follow up with Priya/ });
		expect(person).toHaveAttribute('href', '/contacts?contact=1');
		expect(person).toHaveTextContent('Priya Shah');
		// A task with neither a job nor a person has nowhere to go.
		expect(within(agenda).queryByRole('link', { name: /Update portfolio site/ })).toBeNull();
		// Prep brief stays a button beside the link.
		expect(within(agenda).getByRole('button', { name: 'Prep brief' })).toBeInTheDocument();

		const waiting = screen.getByRole('region', { name: 'Waiting on a reply' });
		expect(within(waiting).getByRole('link', { name: /Senior Software Engineer/ })).toHaveAttribute(
			'href',
			'/pipeline?job=4',
		);
	});

	it("agenda shows a Tomorrow subheading with tomorrow's interviews, even when today is empty", async () => {
		mount({
			...empty,
			tomorrow: [
				{
					id: 9,
					jobId: 1,
					round: 1,
					kind: 'phone_screen',
					startsAt: '2026-11-06T14:00:00Z',
					durationMin: 30,
					location: null,
					people: null,
					prepNotes: null,
					outcome: 'pending',
					createdAt: 0,
					job: { title: 'Designer', company: 'Linear', logoUrl: null },
				},
			],
		});
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		expect(within(agenda).getByRole('heading', { level: 3, name: 'Tomorrow' })).toBeInTheDocument();
		expect(within(agenda).getByText('Nothing scheduled today.')).toBeInTheDocument();
		const item = within(agenda)
			.getByText(/Linear · Designer/)
			.closest('li');
		expect(item).toHaveTextContent('9:00 AM');
		expect(item).toHaveTextContent('Round 1 · Phone screen');
	});

	it('agenda lists today first, then Tomorrow, each under its own heading, and counts only today', async () => {
		const round = {
			jobId: 1,
			round: 1,
			kind: 'phone_screen' as const,
			durationMin: 30,
			location: null,
			people: null,
			prepNotes: null,
			outcome: 'pending' as const,
			createdAt: 0,
		};
		mount({
			...empty,
			interviews: [
				{
					...round,
					id: 8,
					startsAt: '2026-11-05T15:00:00Z',
					job: { title: 'Engineer', company: 'Datadog', logoUrl: null },
				},
			],
			tomorrow: [
				{
					...round,
					id: 9,
					startsAt: '2026-11-06T14:00:00Z',
					job: { title: 'Designer', company: 'Linear', logoUrl: null },
				},
			],
		});
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		expect(within(agenda).queryByText('Nothing scheduled today.')).toBeNull();
		const heading = within(agenda).getByRole('heading', { level: 3, name: 'Tomorrow' });
		const todayItem = within(agenda)
			.getByText(/Datadog · Engineer/)
			.closest('li') as HTMLElement;
		const tomorrowItem = within(agenda)
			.getByText(/Linear · Designer/)
			.closest('li') as HTMLElement;
		const follows = (a: Node, b: Node) =>
			(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
		expect(follows(todayItem, heading)).toBe(true);
		expect(follows(heading, tomorrowItem)).toBe(true);
		expect(todayItem).toHaveTextContent('10:00 AM');
		expect(tomorrowItem).toHaveTextContent('9:00 AM');
		expect(within(tile('Today')).getByText('1')).toBeInTheDocument();
	});

	it('agenda has no Tomorrow subheading when tomorrow is empty', async () => {
		mount(empty);
		await screen.findByRole('region', { name: "Today's agenda" });
		expect(screen.queryByRole('heading', { name: 'Tomorrow' })).toBeNull();
	});

	it('shows an error instead of zeros when the dashboard fails to load', async () => {
		mockRoutes({});
		render(
			<MemoryRouter>
				<Today />
			</MemoryRouter>,
		);
		expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn't load/);
		expect(screen.queryByText('0/3')).toBeNull();
	});

	it('shows Loading… until the dashboard arrives', async () => {
		mount(empty);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await screen.findByText('0/3');
		expect(screen.queryByText('Loading…')).toBeNull();
	});

	it('a failed load offers Try again, which loads the dashboard', async () => {
		const user = userEvent.setup();
		let fail = true;
		mockRoutes({ 'GET /api/today': () => (fail ? json(500, {}) : empty) });
		render(
			<MemoryRouter>
				<Today />
			</MemoryRouter>,
		);
		expect(await screen.findByRole('alert')).not.toHaveTextContent(/Refresh/);
		fail = false;
		await user.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('0/3')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('a failed reload keeps the dashboard on screen', async () => {
		let fail = false;
		mount(empty, { 'GET /api/today': () => (fail ? json(500, {}) : empty) });
		await screen.findByText('0/3');
		fail = true;
		act(() => {
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await waitFor(() =>
			expect(vi.mocked(fetch).mock.calls.filter(([u]) => u === '/api/today')).toHaveLength(2),
		);
		await act(async () => {});
		expect(screen.getByText('0/3')).toBeInTheDocument();
		expect(screen.queryByText("Couldn't load today's dashboard.")).toBeNull();
	});

	it('reloads when the app comes back into view, so an app left open overnight shows today', async () => {
		let body = empty;
		mount(empty, { 'GET /api/today': () => body });
		await screen.findByText('0/3');
		body = { ...empty, dol: { ...empty.dol, count: 2 } };
		act(() => {
			document.dispatchEvent(new Event('visibilitychange'));
		});
		expect(await screen.findByText('2/3')).toBeInTheDocument();
	});

	it('stacks the Prep brief button under the row text on phones', async () => {
		mount({
			...empty,
			interviews: [
				{
					id: 5,
					jobId: 1,
					round: 1,
					kind: 'phone_screen',
					startsAt: '2026-11-05T15:30:00Z',
					durationMin: 30,
					location: null,
					people: null,
					prepNotes: null,
					outcome: 'pending',
					createdAt: 0,
					job: { title: 'Eng Manager, APM', company: 'Datadog', logoUrl: null },
				},
			],
		});
		const button = await screen.findByRole('button', { name: 'Prep brief' });
		expect(button).toHaveClass('basis-full', 'md:basis-auto', 'h-11');
		expect(button.parentElement).toHaveClass('flex-wrap', 'md:flex-nowrap');
	});

	it('keeps every row of cards within the page and the footer link at the bottom', async () => {
		mount({ ...empty, quiet: [quietJob] });
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		const waiting = screen.getByRole('region', { name: 'Waiting on a reply' });
		// A grid column sized by its content grows to a long title that is cut with an ellipsis, and
		// pushes the page sideways on a phone: each column must be allowed to shrink below it.
		for (const grid of [agenda.parentElement, agenda.parentElement?.parentElement])
			expect(grid?.className).toMatch(/(^|\s)grid-cols-\[minmax\(0,1fr\)\]/);
		// The golden split: content on the 61.8% side, actions on the 38.2% side, both shrinkable.
		expect(agenda.parentElement?.parentElement).toHaveClass(
			'xl:grid-cols-[minmax(0,1.618fr)_minmax(0,1fr)]',
		);
		// grid-cols-3 is repeat(3, minmax(0, 1fr)) in Tailwind 4, so the tiles shrink too.
		expect(tile('Tasks due').parentElement).toHaveClass('grid-cols-3');
		// The two cards share a row's height on desktop: the shorter one keeps its link at its foot.
		expect(waiting).toHaveClass('flex', 'flex-col');
		expect(screen.getByRole('link', { name: 'Open pipeline' })).toHaveClass('mt-auto');
	});

	it('a long meeting link or task text wraps inside its agenda row', async () => {
		const link = `https://zoom.us/j/${'9'.repeat(40)}?pwd=${'a'.repeat(60)}`;
		mount({
			...empty,
			interviews: [
				{
					id: 5,
					jobId: 1,
					round: 1,
					kind: 'phone_screen',
					startsAt: '2026-11-05T15:30:00Z',
					durationMin: 30,
					location: link,
					people: null,
					prepNotes: null,
					outcome: 'pending',
					createdAt: 0,
					job: { title: 'Eng Manager', company: 'Datadog', logoUrl: null },
				},
			],
		});
		// A link has no spaces to break at: without this it runs past the card on any width.
		const row = (await screen.findByText(link)).closest('a');
		expect(row?.className).toContain('[overflow-wrap:anywhere]');
	});

	it('an agenda interview has a Prep brief button that opens its brief', async () => {
		mockRoutes({
			'GET /api/today': () => ({
				...empty,
				interviews: [
					{
						id: 5,
						jobId: 1,
						round: 1,
						kind: 'phone_screen',
						startsAt: '2026-11-05T15:30:00Z',
						durationMin: 30,
						location: null,
						people: null,
						prepNotes: null,
						outcome: 'pending',
						createdAt: 0,
						job: { title: 'Eng Manager, APM', company: 'Datadog', logoUrl: null },
					},
				],
			}),
			'GET /api/interviews/5/brief': () => ({
				header: {
					company: 'Datadog',
					logoUrl: null,
					jobTitle: 'Eng Manager, APM',
					round: 1,
					kind: 'phone_screen',
					startsAt: '2026-11-05T15:30:00Z',
					location: null,
					timeZone: 'America/New_York',
				},
				brief: {
					summary: 'Lead with the APM migration.',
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
		render(
			<MemoryRouter>
				<Today />
			</MemoryRouter>,
		);
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await userEvent.click(within(agenda).getByRole('button', { name: 'Prep brief' }));
		expect(await screen.findByText('Lead with the APM migration.')).toBeInTheDocument();
	});

	it('DOL tile links to unconfirmed suggestions from earlier weeks', async () => {
		mount({ ...empty, dol: { ...empty.dol, earlier: { count: 1, latest: '2026-10-30' } } });
		const link = await within(
			await screen.findByRole('region', { name: 'DOL work search' }),
		).findByRole('link', { name: '1 unconfirmed from earlier weeks' });
		expect(link).toHaveAttribute('href', '/dol?date=2026-10-30');
	});

	it('shows the Matches card after the tiles, under the agenda', async () => {
		mockRoutes({
			'GET /api/today': () => empty,
			'GET /api/matches?limit=200': () => matchesResponse([matchItem({ id: 1, title: 'Chef' })]),
		});
		render(
			<MemoryRouter>
				<Today />
			</MemoryRouter>,
		);
		const card = await screen.findByRole('region', { name: 'Matches' });
		expect(within(card).getByRole('link', { name: 'See all 1 match' })).toHaveAttribute(
			'href',
			'/review',
		);
		const agenda = screen.getByRole('region', { name: "Today's agenda" });
		expect(agenda.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(card.closest('aside')).toBeNull();
	});

	it('stacked, the DOL tile sits under the count tiles; split, it leads the Actions column', async () => {
		mount(empty);
		const stacked = await screen.findByRole('region', { name: 'DOL work search' });
		expect(stacked.previousElementSibling).toBe(tile('Tasks due').parentElement);
		expect(tile('Tasks due').parentElement?.children).toHaveLength(3);
		cleanup();
		const real = window.matchMedia;
		window.matchMedia = (q: string) => ({ ...real(q), matches: q === '(min-width: 80rem)' });
		try {
			mount(empty);
			const split = await screen.findByRole('region', { name: 'DOL work search' });
			const actions = screen.getByRole('complementary', { name: 'Actions' });
			expect(actions.firstElementChild).toBe(split);
		} finally {
			window.matchMedia = real;
		}
	});

	it('ticking a task marks it done and drops it from the agenda; Undo puts it back', async () => {
		const user = userEvent.setup();
		const task = {
			id: 3,
			jobId: 12,
			contactId: null,
			title: 'Send portfolio',
			dueDate: '2026-11-05',
			doneAt: null,
			createdAt: 0,
			overdue: false,
			job: { title: 'Staff Engineer' },
			contact: null,
		};
		const calls = mount({ ...empty, tasks: [task] }, { 'PATCH /api/tasks/3': () => task });
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });

		await user.click(within(agenda).getByRole('checkbox', { name: 'Done: Send portfolio' }));
		expect(calls).toEqual([{ method: 'PATCH', url: '/api/tasks/3', body: { done: true } }]);
		// The row shrinks away first, then leaves.
		await waitFor(() => expect(within(agenda).queryByText('Send portfolio')).toBeNull());
		expect(within(tile('Tasks due')).getByText('0')).toBeInTheDocument();
		expect(screen.getByRole('status')).toHaveTextContent('Done: Send portfolio');

		await user.click(screen.getByRole('button', { name: 'Undo' }));
		expect(calls[1]).toEqual({ method: 'PATCH', url: '/api/tasks/3', body: { done: false } });
		expect(await within(agenda).findByText('Send portfolio')).toBeInTheDocument();
		expect(within(tile('Tasks due')).getByText('1')).toBeInTheDocument();
	});

	it('a task with no job or person can be moved from the agenda; linked ones have no menu', async () => {
		const user = userEvent.setup();
		const loose = {
			id: 5,
			jobId: null,
			contactId: null,
			title: 'Prepare for the interview',
			dueDate: '2026-11-05',
			doneAt: null,
			createdAt: 0,
			overdue: false,
			job: null,
			contact: null,
		};
		const linked = {
			...loose,
			id: 6,
			jobId: 12,
			title: 'Send portfolio',
			job: { title: 'Staff Engineer' },
		};
		let body: TodayResponse = { ...empty, tasks: [loose, linked] };
		const calls = mount(body, {
			'GET /api/today': () => body,
			'GET /api/jobs': () => ({
				jobs: [{ id: 12, title: 'Staff Engineer', company: { name: 'Kestrel Ads' } }],
			}),
			'GET /api/contacts': () => ({ contacts: [] }),
			'PATCH /api/tasks/5': () => {
				body = {
					...body,
					tasks: [{ ...loose, jobId: 12, job: { title: 'Staff Engineer' } }, linked],
				};
				return loose;
			},
		});
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		expect(within(agenda).queryByRole('button', { name: 'Actions for Send portfolio' })).toBeNull();
		await user.click(
			within(agenda).getByRole('button', { name: 'Actions for Prepare for the interview' }),
		);
		await user.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
		const dialog = await screen.findByRole('dialog');
		await user.type(within(dialog).getByLabelText('Search jobs and people'), 'kestrel');
		await user.click(within(dialog).getByRole('button', { name: /Staff Engineer/ }));
		expect(calls).toEqual([
			{ method: 'PATCH', url: '/api/tasks/5', body: { jobId: 12, contactId: null } },
		]);
		expect(
			await within(agenda).findByRole('link', { name: /Prepare for the interview/ }),
		).toHaveAttribute('href', '/pipeline?job=12');
	});

	it('a failed tick keeps the task and says so', async () => {
		const user = userEvent.setup();
		const task = {
			id: 3,
			jobId: null,
			contactId: null,
			title: 'Send portfolio',
			dueDate: '2026-11-05',
			doneAt: null,
			createdAt: 0,
			overdue: false,
			job: null,
			contact: null,
		};
		mount(
			{ ...empty, tasks: [task] },
			{ 'PATCH /api/tasks/3': () => new Response(null, { status: 500 }) },
		);
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await user.click(within(agenda).getByRole('checkbox', { name: 'Done: Send portfolio' }));
		expect(await screen.findByRole('status')).toHaveTextContent("Couldn't mark that task done");
		expect(within(agenda).getByText('Send portfolio')).toBeInTheDocument();
	});

	it('shows From your email in the content column, after the agenda and before Matches', async () => {
		mockRoutes({
			'GET /api/today': () => empty,
			'GET /api/matches?limit=200': () => matchesResponse([matchItem({ id: 1, title: 'Chef' })]),
			'GET /api/mail/cards': () => ({ cards: [emailCard({ ask: [proposal()] })] }),
			'GET /api/mail/pending': () => ({ messages: [] }),
			'GET /api/mail/progress': () => idleProgress,
		});
		render(
			<MemoryRouter>
				<Today />
			</MemoryRouter>,
		);
		const email = await screen.findByRole('region', { name: 'From your email' });
		const matches = await screen.findByRole('region', { name: 'Matches' });
		expect(within(email).getByText('Mark as Rejected')).toBeInTheDocument();
		const agenda = screen.getByRole('region', { name: "Today's agenda" });
		expect(email.closest('aside')).toBeNull();
		expect(email.parentElement).toBe(matches.parentElement);
		expect(agenda.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(email.compareDocumentPosition(matches) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	/**
	 * Watches the page: true if the right-hand column was ever on screen without Drafts to send
	 * at its top (the card arriving later would push the rest of the column down).
	 */
	function columnWithoutDrafts() {
		let seen = false;
		const check = () => {
			const aside = document.querySelector('aside[aria-label="Actions"]');
			if (
				aside &&
				!aside.querySelector('section[aria-labelledby]')?.textContent?.includes('Drafts to send')
			)
				seen = true;
		};
		const watch = new MutationObserver(check);
		watch.observe(document.body, { childList: true, subtree: true });
		return () => {
			watch.disconnect();
			return seen;
		};
	}

	it('first draws with Drafts to send already in place, so the right-hand column does not jump', async () => {
		let answer = () => {};
		const answered = new Promise<void>((r) => {
			answer = r;
		});
		let reads = 0;
		const stop = columnWithoutDrafts();
		mount(empty, {
			'GET /api/drafts?open=1': async () => {
				reads++;
				await answered;
				return { drafts: [thankYou()] };
			},
		});
		// Today is in, its drafts aren't: the page waits rather than drawing without them.
		await act(async () => new Promise((r) => setTimeout(r, 100)));
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(screen.queryByRole('complementary', { name: 'Actions' })).toBeNull();
		await act(async () => answer());
		const actions = await screen.findByRole('complementary', { name: 'Actions' });
		expect(within(actions).getByRole('region', { name: 'Drafts to send' })).toBeInTheDocument();
		expect(stop()).toBe(false);
		// The card used the page's read.
		await act(async () => {});
		expect(reads).toBe(1);
	});

	it("drafts that can't be read don't stop Today drawing; their card says so", async () => {
		mount(empty, { 'GET /api/drafts?open=1': () => json(500, { error: 'boom' }) });
		expect(await screen.findByText('No interviews today.')).toBeInTheDocument();
		expect(await screen.findByText("Couldn't load your drafts.")).toBeInTheDocument();
	});

	it('keeps Drafts to send in the actions column, apart from From your email', async () => {
		mockRoutes({
			'GET /api/today': () => empty,
			'GET /api/matches?limit=200': () => matchesResponse([matchItem({ id: 1, title: 'Chef' })]),
			'GET /api/mail/cards': () => ({ cards: [emailCard({ ask: [proposal()] })] }),
			'GET /api/mail/pending': () => ({ messages: [] }),
			'GET /api/mail/progress': () => idleProgress,
			'GET /api/drafts?open=1': () => ({ drafts: [thankYou()] }),
		});
		render(
			<MemoryRouter>
				<Today />
			</MemoryRouter>,
		);
		const email = await screen.findByRole('region', { name: 'From your email' });
		const drafts = await screen.findByRole('region', { name: 'Drafts to send' });
		const matches = await screen.findByRole('region', { name: 'Matches' });
		expect(within(drafts).getByText("Thank you for today's conversation")).toBeInTheDocument();
		const actions = screen.getByRole('complementary', { name: 'Actions' });
		expect(actions).toContainElement(drafts);
		expect(actions).not.toContainElement(email);
		expect(actions).not.toContainElement(matches);
	});

	it('the tile plays the ring for a met week once, without the strip', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const met: TodayResponse = {
			...empty,
			dol: {
				...empty.dol,
				count: 3,
				met: true,
				run: {
					weeks: [
						{ start: '2026-10-26', met: true, current: false },
						{ start: '2026-11-02', met: true, current: true },
					],
					inARow: 2,
				},
			},
		};
		mockRoutes({ 'GET /api/today': () => met });
		const { unmount } = render(
			<Announcer>
				<MemoryRouter>
					<Today />
				</MemoryRouter>
			</Announcer>,
		);
		const ring = await screen.findByRole('img', { name: '3 of 3 activities logged' });
		expect(ring).toHaveAttribute('data-celebrate', 'true');
		await waitFor(() =>
			expect(screen.getByTestId('announcer')).toHaveTextContent(
				'Requirement met, 2 weeks in a row',
			),
		);
		expect(localStorage.getItem('lf_moment:ring:2026-11-02')).not.toBeNull();
		expect(screen.queryByRole('img', { name: /weeks met/ })).not.toBeInTheDocument();
		expect(screen.queryByText(/in a row\./)).not.toBeInTheDocument();
		await act(() => vi.advanceTimersByTimeAsync(RING_END_MS));
		expect(within(tile('DOL work search')).getByText('Requirement met')).toBeInTheDocument();
		unmount();
		// The DOL page (or this tile) seen again: the end state only.
		mount(met);
		expect(await screen.findByRole('img', { name: '3 of 3 activities logged' })).toHaveAttribute(
			'data-celebrate',
			'false',
		);
	});

	it('a tile showing the week not met forgets the ring', async () => {
		localStorage.setItem('lf_moment:ring:2026-11-02', '1');
		mount({ ...empty, dol: { ...empty.dol, count: 2 } });
		await screen.findByText('2/3');
		// Forgotten in an effect, which can run just after the text shows.
		await waitFor(() => expect(localStorage.getItem('lf_moment:ring:2026-11-02')).toBeNull());
	});

	it('shows a To wrap up your search card per item, with done items as done', async () => {
		mount(empty, {
			'GET /api/wrapup': () => ({ items: [wrapUpItem({ done: ['pause'] })] }),
		});
		const card = await screen.findByRole('region', { name: 'To wrap up your search' });
		expect(card).toHaveTextContent('You accepted Staff Engineer at Acme');
		const pause = within(card).getByRole('checkbox', { name: /Pause new matches/ });
		expect(pause).toBeChecked();
		expect(pause).toBeDisabled();
		expect(within(card).getByText('Done')).toBeInTheDocument();
		expect(within(card).getByRole('button', { name: 'Wrap up' })).toBeDisabled();
	});

	it('Dismiss calls the endpoint and removes the card', async () => {
		const calls = mount(empty, {
			'GET /api/wrapup': () => ({ items: [wrapUpItem()] }),
			'POST /api/wrapup/7/dismiss': () => json(204, null),
		});
		const card = await screen.findByRole('region', { name: 'To wrap up your search' });
		await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'To wrap up your search' })).toBeNull(),
		);
		expect(calls).toEqual([{ method: 'POST', url: '/api/wrapup/7/dismiss', body: undefined }]);
	});

	it('an apply that leaves every item done removes the card and announces the result', async () => {
		mockRoutes({
			'GET /api/today': () => empty,
			'GET /api/wrapup': () => ({ items: [wrapUpItem({ open: [], done: ['pause'] })] }),
			'POST /api/wrapup/7/apply': () => ({
				withdrew: 0,
				skipped: [],
				paused: true,
				done: ['pause', 'dol'],
				closed: true,
			}),
			'GET /api/dol/weeks/2026-11-09/ws5.pdf': () => new Response(new Blob(['%PDF'])),
		});
		// The DOL item downloads the form through an object URL; keep jsdom from navigating.
		Object.assign(URL, { createObjectURL: () => 'blob:ws5', revokeObjectURL: () => {} });
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		render(
			<Announcer>
				<MemoryRouter>
					<Today />
				</MemoryRouter>
			</Announcer>,
		);
		const card = await screen.findByRole('region', { name: 'To wrap up your search' });
		await userEvent.click(within(card).getByRole('checkbox', { name: /DOL form/ }));
		await userEvent.click(within(card).getByRole('button', { name: 'Wrap up' }));
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'To wrap up your search' })).toBeNull(),
		);
		expect(screen.getByTestId('announcer')).toHaveTextContent("Downloaded this week's DOL form.");
		click.mockRestore();
	});

	it('an apply that leaves an item to do keeps the card', async () => {
		mount(empty, {
			'GET /api/wrapup': () => ({ items: [wrapUpItem()] }),
			'POST /api/wrapup/7/apply': () => ({
				withdrew: 0,
				skipped: [],
				paused: true,
				done: ['pause'],
				closed: false,
			}),
		});
		const card = await screen.findByRole('region', { name: 'To wrap up your search' });
		await userEvent.click(within(card).getByRole('checkbox', { name: 'Pause new matches' }));
		await userEvent.click(within(card).getByRole('button', { name: 'Wrap up' }));
		expect(await within(card).findByRole('status')).toHaveTextContent('Paused matches.');
		expect(screen.getByRole('region', { name: 'To wrap up your search' })).toBeInTheDocument();
	});

	it('shows no wrap-up card when there is none', async () => {
		mount(empty, { 'GET /api/wrapup': () => ({ items: [] }) });
		await screen.findByRole('heading', { level: 1 });
		expect(screen.queryByRole('region', { name: 'To wrap up your search' })).toBeNull();
		expect(screen.queryByText("Couldn't load your wrap-up list.")).toBeNull();
	});

	it('a failed wrap-up load shows a quiet line instead of nothing', async () => {
		mount(empty, { 'GET /api/wrapup': () => json(500, { error: 'boom' }) });
		expect(await screen.findByText("Couldn't load your wrap-up list.")).toBeInTheDocument();
		expect(screen.queryByRole('region', { name: 'To wrap up your search' })).toBeNull();
	});
});

describe('Today: Earlier today', () => {
	// 3:15 PM ET on the fixtures' day.
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-11-05T20:15:00Z') });
	});

	const day = () => ({
		...empty,
		interviews: [
			round({
				id: 1,
				askedFor: 'Send updated resume',
				outcome: 'passed',
				thankYou: {
					draftId: 7,
					state: 'in_gmail' as const,
					gmailUrl: 'https://mail.google.com/x',
					gone: false,
					confirmOwn: null,
				},
			}),
			round({
				id: 2,
				startsAt: '2026-11-05T16:00:00Z',
				job: { title: 'Staff Software Engineer', company: 'Halcyon', logoUrl: null },
			}),
			round({
				id: 3,
				round: 2,
				kind: 'technical' as const,
				startsAt: '2026-11-05T21:00:00Z',
				job: { title: 'Staff Software Engineer, Frontend', company: 'Tidewater', logoUrl: null },
			}),
		],
		tasks: [
			{
				id: 9,
				jobId: 1,
				contactId: null,
				title: 'Send Larkspur recruiter the updated resume',
				dueDate: '2026-11-05',
				doneAt: null,
				createdAt: 0,
				overdue: false,
				job: { title: 'Senior Engineer' },
				contact: null,
			},
		],
	});

	it('rounds that are over move under Earlier today, after what is still ahead', async () => {
		mount(day());
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		const [ahead, earlier] = within(agenda).getAllByRole('list');
		const aheadItems = within(ahead as HTMLElement).getAllByRole('listitem');
		expect(aheadItems[0]).toHaveTextContent('Tidewater');
		expect(
			within(aheadItems[0] as HTMLElement).getByRole('button', { name: /Prep brief/ }),
		).toBeInTheDocument();
		expect(aheadItems[1]).toHaveTextContent('Send Larkspur recruiter the updated resume');
		expect(within(agenda).getByRole('heading', { name: 'Earlier today' })).toBeInTheDocument();
		expect(earlier).toHaveAccessibleName('Earlier today');
		const [larkspur, halcyon] = within(earlier as HTMLElement).getAllByRole('listitem');
		expect(larkspur).toHaveTextContent('Larkspur · Senior Engineer');
		expect(larkspur).toHaveTextContent('They asked for: Send updated resume');
		expect(within(larkspur as HTMLElement).getByText('Passed')).toBeInTheDocument();
		expect(within(larkspur as HTMLElement).getByRole('link', { name: 'Open' })).toHaveAttribute(
			'href',
			'https://mail.google.com/x',
		);
		expect(
			within(larkspur as HTMLElement).queryByRole('button', { name: /Prep brief/ }),
		).toBeNull();
		expect(
			within(halcyon as HTMLElement).getByLabelText('Outcome of Halcyon round 1'),
		).toHaveDisplayValue('Outcome?');
		expect(within(halcyon as HTMLElement).getByText('No thank-you yet')).toBeInTheDocument();
		// The tile still counts every round today.
		expect(within(tile('Today')).getByText('3')).toBeInTheDocument();
	});

	it('a round marked passed before its end time moves down too', async () => {
		vi.setSystemTime(new Date('2026-11-05T14:45:00Z')); // during the Larkspur round
		const d = day();
		mount({ ...d, interviews: [d.interviews[0] as TodayResponse['interviews'][number]] });
		const earlier = await screen.findByRole('list', { name: 'Earlier today' });
		expect(earlier).toHaveTextContent('Larkspur');
	});

	it('the outcome can be set from Today, and Draft thank-you drafts it', async () => {
		let body = day();
		const calls = mount(body, {
			'GET /api/today': () => body,
			'PATCH /api/interviews/2': () => {
				body = {
					...body,
					interviews: body.interviews.map((i) =>
						i.id === 2 ? { ...i, outcome: 'passed' as const } : i,
					),
				};
				return {};
			},
			'POST /api/interviews/2/thank-you': () => {
				body = {
					...body,
					interviews: body.interviews.map((i) =>
						i.id === 2
							? {
									...i,
									thankYou: {
										draftId: 8,
										state: 'needs_contact' as const,
										gmailUrl: null,
										gone: false,
										confirmOwn: null,
									},
								}
							: i,
					),
				};
				return json(201, thankYou({ id: 8 }));
			},
		});
		const earlier = await screen.findByRole('list', { name: 'Earlier today' });
		await userEvent.selectOptions(
			within(earlier).getByLabelText('Outcome of Halcyon round 1'),
			'passed',
		);
		await waitFor(() =>
			expect(calls).toContainEqual(
				expect.objectContaining({
					method: 'PATCH',
					url: '/api/interviews/2',
					body: { outcome: 'passed' },
				}),
			),
		);
		await userEvent.dblClick(within(earlier).getByRole('button', { name: /Draft thank-you/ }));
		expect(
			await within(earlier).findByText('Thank-you needs someone to send to'),
		).toBeInTheDocument();
		expect(calls.filter((c) => c.url === '/api/interviews/2/thank-you')).toHaveLength(1);
	});

	it('a thank-you gone from Gmail asks under Drafts to send and is not offered again', async () => {
		const d = day();
		mount({
			...d,
			interviews: [
				round({
					id: 2,
					startsAt: '2026-11-05T16:00:00Z',
					thankYou: { draftId: 8, state: 'in_gmail', gmailUrl: null, gone: true, confirmOwn: null },
				}),
			],
		});
		const earlier = await screen.findByRole('list', { name: 'Earlier today' });
		expect(earlier).toHaveTextContent('Thank-you not in Gmail anymore. Sent or deleted?');
		expect(within(earlier).queryByRole('button', { name: /Draft thank-you/ })).toBeNull();
	});

	it('a round whose thank-you may be their own email asks, offering no new draft', async () => {
		const d = day();
		mount({
			...d,
			interviews: [
				round({
					id: 2,
					startsAt: '2026-11-05T16:00:00Z',
					thankYou: {
						draftId: 8,
						state: 'sent',
						gmailUrl: null,
						gone: false,
						confirmOwn: '2026-11-05',
					},
				}),
			],
		});
		const earlier = await screen.findByRole('list', { name: 'Earlier today' });
		expect(earlier).toHaveTextContent(
			'Did your email on Nov 5 thank them? Answer in Drafts to send',
		);
		expect(within(earlier).queryByRole('button', { name: /Draft thank-you/ })).toBeNull();
	});

	it('Open on an earlier round tells the app it was opened', async () => {
		const calls = mount(day(), { 'POST /api/drafts/7/opened': () => json(204, null) });
		const earlier = await screen.findByRole('list', { name: 'Earlier today' });
		const open = within(earlier).getByRole('link', { name: 'Open' });
		open.addEventListener('click', (e) => e.preventDefault());
		await userEvent.click(open);
		expect(calls).toEqual([{ method: 'POST', url: '/api/drafts/7/opened', body: undefined }]);
	});
});

describe('Today: Check on open', () => {
	it('checks what you sent on open, and reads Today and the drafts again when that changed something', async () => {
		let today = 0;
		let drafts = 0;
		let synced = 0;
		let listed = () => {};
		const firstList = new Promise<void>((r) => {
			listed = r;
		});
		mount(empty, {
			'GET /api/today': () => {
				today++;
				return empty;
			},
			'GET /api/drafts?open=1': () => {
				drafts++;
				listed();
				return { drafts: [] };
			},
			// Answers once the drafts were first read, as a slow Gmail would.
			'POST /api/mail/sync-sent': async () => {
				synced++;
				await firstList;
				return { changed: 2 };
			},
		});
		await waitFor(() => expect(today).toBe(2));
		await waitFor(() => expect(drafts).toBe(2));
		expect(synced).toBe(1);
	});

	it('nothing changed: no second read', async () => {
		let today = 0;
		mount(empty, {
			'GET /api/today': () => {
				today++;
				return empty;
			},
			'POST /api/mail/sync-sent': () => ({ skipped: 'recent' }),
		});
		expect(await screen.findByText('No interviews today.')).toBeInTheDocument();
		await act(async () => {});
		expect(today).toBe(1);
	});

	it('coming back to the app checks again', async () => {
		let synced = 0;
		mount(empty, {
			'POST /api/mail/sync-sent': () => {
				synced++;
				return { skipped: 'recent' };
			},
		});
		await waitFor(() => expect(synced).toBe(1));
		act(() => {
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await waitFor(() => expect(synced).toBe(2));
	});
});

describe('Today: quiet jobs and rounds left open', () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-11-05T20:15:00Z') });
	});

	it('a job quiet 21 days or more has Withdraw, which moves it to Withdrawn', async () => {
		let body: TodayResponse = {
			...empty,
			quiet: [
				{ ...quietJob, daysQuiet: 25 },
				{ ...quietJob, id: 5, title: 'Newer', daysQuiet: 12 },
			],
		};
		const calls = mount(body, {
			'GET /api/today': () => body,
			'POST /api/jobs/4/status': () => {
				body = { ...body, quiet: body.quiet.filter((j) => j.id !== 4) };
				return {};
			},
		});
		const waiting = await screen.findByRole('region', { name: 'Waiting on a reply' });
		const buttons = await within(waiting).findAllByRole('button', { name: /Withdraw/ });
		expect(buttons).toHaveLength(1);
		await userEvent.click(buttons[0] as HTMLElement);
		await waitFor(() =>
			expect(calls).toContainEqual(
				expect.objectContaining({
					method: 'POST',
					url: '/api/jobs/4/status',
					body: { statusId: 8 },
				}),
			),
		);
		await waitFor(() => expect(within(waiting).queryByText('Senior Software Engineer')).toBeNull());
	});

	it('rounds from earlier days with no outcome ask how they went', async () => {
		const calls = mount(
			{
				...empty,
				pastRounds: [
					round({
						id: 5,
						startsAt: '2026-11-03T15:00:00Z',
						job: { title: 'Staff Engineer', company: 'Halcyon', logoUrl: null },
					}),
				],
			},
			{ 'PATCH /api/interviews/5': () => ({ askReject: null }) },
		);
		const list = await screen.findByRole('list', { name: 'How did it go?' });
		expect(list).toHaveTextContent('Tue, Nov 3');
		expect(list).toHaveTextContent('Halcyon · Staff Engineer');
		await userEvent.selectOptions(
			within(list).getByLabelText('Outcome of Halcyon round 1'),
			'passed',
		);
		await waitFor(() =>
			expect(calls).toContainEqual(
				expect.objectContaining({ url: '/api/interviews/5', body: { outcome: 'passed' } }),
			),
		);
	});

	it('rejecting the last pending round asks to mark the job Rejected too', async () => {
		const calls = mount(
			{ ...empty, interviews: [round({ id: 2, jobId: 3, startsAt: '2026-11-05T16:00:00Z' })] },
			{
				'PATCH /api/interviews/2': () => ({ askReject: 7 }),
				'POST /api/jobs/3/status': () => ({}),
			},
		);
		const earlier = await screen.findByRole('list', { name: 'Earlier today' });
		await userEvent.selectOptions(
			within(earlier).getByLabelText('Outcome of Larkspur round 1'),
			'rejected',
		);
		expect(await within(earlier).findByText('Mark the job as Rejected too?')).toBeInTheDocument();
		await userEvent.click(within(earlier).getByRole('button', { name: 'Mark as Rejected' }));
		await waitFor(() =>
			expect(calls).toContainEqual(
				expect.objectContaining({
					method: 'POST',
					url: '/api/jobs/3/status',
					body: { statusId: 7 },
				}),
			),
		);
		await waitFor(() =>
			expect(within(earlier).queryByText('Mark the job as Rejected too?')).toBeNull(),
		);
	});

	it('Not now leaves the job as it is', async () => {
		const calls = mount(
			{ ...empty, interviews: [round({ id: 2, jobId: 3, startsAt: '2026-11-05T16:00:00Z' })] },
			{ 'PATCH /api/interviews/2': () => ({ askReject: 7 }) },
		);
		const earlier = await screen.findByRole('list', { name: 'Earlier today' });
		await userEvent.selectOptions(
			within(earlier).getByLabelText('Outcome of Larkspur round 1'),
			'rejected',
		);
		await userEvent.click(await within(earlier).findByRole('button', { name: 'Not now' }));
		await waitFor(() =>
			expect(within(earlier).queryByText('Mark the job as Rejected too?')).toBeNull(),
		);
		expect(calls.some((c) => c.url === '/api/jobs/3/status')).toBe(false);
	});
});

describe('Today: actions respond at once and confirm', () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-11-05T12:00:00Z') });
	});

	const task = {
		id: 3,
		jobId: 12,
		contactId: null,
		title: 'Send portfolio',
		dueDate: '2026-11-05',
		doneAt: null,
		createdAt: 0,
		overdue: false,
		job: { title: 'Staff Engineer' },
		contact: null,
	};
	const stale = { ...quietJob, daysQuiet: 25 };
	const big = (name: string) => tile(name).querySelector('b') as HTMLElement;

	function mountSpoken(body: TodayResponse, routes: Parameters<typeof mockRoutes>[0] = {}) {
		const calls: Call[] = mockRoutes({
			'GET /api/today': () => body,
			'POST /api/mail/sync-sent': () => ({ skipped: 'recent' }),
			...routes,
		});
		render(
			<MemoryRouter>
				<Announcer>
					<Today />
				</Announcer>
			</MemoryRouter>,
		);
		return calls;
	}

	it('a ticked task shrinks away while its tile counts down and pulses', async () => {
		const user = userEvent.setup();
		mount({ ...empty, tasks: [task] }, { 'PATCH /api/tasks/3': () => task });
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await user.click(within(agenda).getByRole('checkbox', { name: 'Done: Send portfolio' }));
		expect(within(tile('Tasks due')).getByText('0')).toBeInTheDocument();
		await waitFor(() => expect(tile('Tasks due')).toHaveAttribute('data-pulse', 'ok'));
		await waitFor(() => expect(within(agenda).queryByText('Send portfolio')).toBeNull());
	});

	it('Undo brings the task back with a pulse', async () => {
		const user = userEvent.setup();
		mount({ ...empty, tasks: [task] }, { 'PATCH /api/tasks/3': () => task });
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await user.click(within(agenda).getByRole('checkbox', { name: 'Done: Send portfolio' }));
		await waitFor(() => expect(within(agenda).queryByText('Send portfolio')).toBeNull());
		await user.click(screen.getByRole('button', { name: 'Undo' }));
		const back = await within(agenda).findByText('Send portfolio');
		await waitFor(() => expect(back.closest('li')).toHaveAttribute('data-pulse', 'ok'));
	});

	it('Undo while the ticked row is still folding away keeps the task, once', async () => {
		const user = userEvent.setup();
		mount({ ...empty, tasks: [task] }, { 'PATCH /api/tasks/3': () => task });
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await user.click(within(agenda).getByRole('checkbox', { name: 'Done: Send portfolio' }));
		await user.click(await screen.findByRole('button', { name: 'Undo' }));
		await act(async () => vi.advanceTimersByTime(500));
		expect(within(agenda).getAllByText('Send portfolio')).toHaveLength(1);
		expect(within(tile('Tasks due')).getByText('1')).toBeInTheDocument();
	});

	it('Undo brings the task back before the save answers', async () => {
		const user = userEvent.setup();
		let answer: (r: Response) => void = () => {};
		let ticks = 0;
		mount(
			{ ...empty, tasks: [task] },
			{
				'PATCH /api/tasks/3': () =>
					ticks++ === 0
						? task
						: new Promise<Response>((r) => {
								answer = r;
							}),
			},
		);
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await user.click(within(agenda).getByRole('checkbox', { name: 'Done: Send portfolio' }));
		await waitFor(() => expect(within(agenda).queryByText('Send portfolio')).toBeNull());
		await user.click(screen.getByRole('button', { name: 'Undo' }));
		// Back, and counted, with the save still out.
		expect(within(agenda).getByText('Send portfolio')).toBeInTheDocument();
		expect(within(tile('Tasks due')).getByText('1')).toBeInTheDocument();
		expect(within(agenda).getByText('Send portfolio').closest('li')).not.toHaveAttribute(
			'data-pulse',
		);
		// Saved: it flashes, and so does the count.
		await act(async () => answer(json(200, task)));
		await waitFor(() =>
			expect(within(agenda).getByText('Send portfolio').closest('li')).toHaveAttribute(
				'data-pulse',
				'ok',
			),
		);
		expect(tile('Tasks due')).toHaveAttribute('data-pulse', 'ok');
	});

	it('a failed Undo takes the task away again and says so', async () => {
		const user = userEvent.setup();
		let ticks = 0;
		mount(
			{ ...empty, tasks: [task] },
			{
				'PATCH /api/tasks/3': () => (ticks++ === 0 ? task : new Response(null, { status: 500 })),
			},
		);
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await user.click(within(agenda).getByRole('checkbox', { name: 'Done: Send portfolio' }));
		await waitFor(() => expect(within(agenda).queryByText('Send portfolio')).toBeNull());
		await user.click(screen.getByRole('button', { name: 'Undo' }));
		expect(await screen.findByRole('status')).toHaveTextContent("Couldn't undo.");
		await waitFor(() => expect(within(agenda).queryByText('Send portfolio')).toBeNull());
		expect(within(tile('Tasks due')).getByText('0')).toBeInTheDocument();
	});

	it('a task given a job with Move to… flashes once saved', async () => {
		const user = userEvent.setup();
		const loose = { ...task, id: 5, jobId: null, title: 'Prepare for the interview', job: null };
		let body: TodayResponse = { ...empty, tasks: [loose] };
		mount(body, {
			'GET /api/today': () => body,
			'GET /api/jobs': () => ({
				jobs: [{ id: 12, title: 'Staff Engineer', company: { name: 'Kestrel Ads' } }],
			}),
			'GET /api/contacts': () => ({ contacts: [] }),
			'PATCH /api/tasks/5': () => {
				body = { ...body, tasks: [{ ...loose, jobId: 12, job: { title: 'Staff Engineer' } }] };
				return loose;
			},
		});
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		await user.click(
			within(agenda).getByRole('button', { name: 'Actions for Prepare for the interview' }),
		);
		await user.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
		const dialog = await screen.findByRole('dialog');
		await user.type(within(dialog).getByLabelText('Search jobs and people'), 'kestrel');
		await user.click(within(dialog).getByRole('button', { name: /Staff Engineer/ }));
		const moved = await within(agenda).findByRole('link', { name: /Prepare for the interview/ });
		await waitFor(() => expect(moved.closest('li')).toHaveAttribute('data-pulse', 'ok'));
	});

	it('Withdraw takes the row away before the save answers, and the Quiet tile counts down', async () => {
		let answer: (r: Response) => void = () => {};
		mount(
			{ ...empty, quiet: [stale] },
			{
				'POST /api/jobs/4/status': () =>
					new Promise<Response>((r) => {
						answer = r;
					}),
			},
		);
		const waiting = await screen.findByRole('region', { name: 'Waiting on a reply' });
		await userEvent.click(within(waiting).getByRole('button', { name: /Withdraw/ }));
		expect(within(tile('Quiet > 7 days')).getByText('0')).toBeInTheDocument();
		await waitFor(() =>
			expect(within(waiting).queryByRole('button', { name: /Withdraw/ })).toBeNull(),
		);
		await act(async () => answer(json(200, {})));
	});

	it('a failed Withdraw brings the row back and says so', async () => {
		mount(
			{ ...empty, quiet: [stale] },
			{ 'POST /api/jobs/4/status': () => new Response(null, { status: 500 }) },
		);
		const waiting = await screen.findByRole('region', { name: 'Waiting on a reply' });
		await userEvent.click(within(waiting).getByRole('button', { name: /Withdraw/ }));
		expect(await within(waiting).findByRole('alert')).toHaveTextContent(
			"Couldn't withdraw. Try again.",
		);
		expect(within(waiting).getByRole('button', { name: /Withdraw/ })).toBeEnabled();
		expect(within(tile('Quiet > 7 days')).getByText('1')).toBeInTheDocument();
	});

	it('a saved Withdraw pulses the Quiet tile and is announced', async () => {
		let body: TodayResponse = { ...empty, quiet: [stale] };
		mountSpoken(body, {
			'GET /api/today': () => body,
			'POST /api/jobs/4/status': () => {
				body = { ...body, quiet: [] };
				return {};
			},
		});
		const waiting = await screen.findByRole('region', { name: 'Waiting on a reply' });
		await userEvent.click(within(waiting).getByRole('button', { name: /Withdraw/ }));
		await waitFor(() => expect(tile('Quiet > 7 days')).toHaveAttribute('data-pulse', 'ok'));
		expect(screen.getByTestId('announcer')).toHaveTextContent(
			'Withdrew from Linear · Senior Software Engineer',
		);
	});

	it('a zero count is muted; a count with something in it is not', async () => {
		mount({ ...empty, tasks: [task] });
		await screen.findByRole('region', { name: "Today's agenda" });
		expect(big('Today')).toHaveClass('text-muted-foreground');
		expect(big('Tasks due')).not.toHaveClass('text-muted-foreground');
	});

	it('the tick box and Withdraw are full-size targets on every screen', async () => {
		mount({ ...empty, tasks: [task], quiet: [stale] });
		const agenda = await screen.findByRole('region', { name: "Today's agenda" });
		const box = within(agenda)
			.getByRole('checkbox', { name: 'Done: Send portfolio' })
			.closest('label');
		expect(box).toHaveClass('size-11');
		expect(box).not.toHaveClass('md:size-9');
		const withdraw = screen.getByRole('button', { name: /Withdraw/ });
		expect(withdraw).toHaveClass('h-11');
		expect(withdraw).not.toHaveClass('md:h-8');
	});
});

describe('Today: the other cards respond at once and confirm', () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-11-05T20:15:00Z') });
	});

	/** A route held open until the test answers it. */
	function held() {
		let answer: (r: unknown) => void = () => {};
		const route = () =>
			new Promise((r) => {
				answer = r;
			});
		return { route, answer: (r: unknown) => act(async () => answer(r)) };
	}
	const halcyon = round({
		id: 2,
		startsAt: '2026-11-05T16:00:00Z',
		job: { title: 'Staff Software Engineer', company: 'Halcyon', logoUrl: null },
	});
	const halcyonRow = async () =>
		(await screen.findByLabelText('Outcome of Halcyon round 1')).closest('li') as HTMLElement;

	it('Dismiss folds the wrap-up card away before the server answers', async () => {
		const dismiss = held();
		mount(empty, {
			'GET /api/wrapup': () => ({ items: [wrapUpItem()] }),
			'POST /api/wrapup/7/dismiss': dismiss.route,
		});
		const card = await screen.findByRole('region', { name: 'To wrap up your search' });
		await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
		expect(screen.queryByRole('region', { name: 'To wrap up your search' })).toBeNull();
		await dismiss.answer(json(204, null));
	});

	it('a failed wrap-up Dismiss grows the card back and says so', async () => {
		mount(empty, {
			'GET /api/wrapup': () => ({ items: [wrapUpItem()] }),
			'POST /api/wrapup/7/dismiss': () => json(500, { error: 'boom' }),
		});
		const card = await screen.findByRole('region', { name: 'To wrap up your search' });
		await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
		expect(await within(card).findByRole('alert')).toHaveTextContent("Couldn't dismiss it.");
		expect(screen.getByRole('region', { name: 'To wrap up your search' })).toBeInTheDocument();
	});

	it('a double-click on the wrap-up Dismiss sends it once', async () => {
		const calls = mount(empty, {
			'GET /api/wrapup': () => ({ items: [wrapUpItem()] }),
			'POST /api/wrapup/7/dismiss': () => json(204, null),
		});
		const card = await screen.findByRole('region', { name: 'To wrap up your search' });
		await userEvent.dblClick(within(card).getByRole('button', { name: 'Dismiss' }));
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'To wrap up your search' })).toBeNull(),
		);
		expect(calls.filter((c) => c.url === '/api/wrapup/7/dismiss')).toHaveLength(1);
	});

	it('a picked outcome shows at once, before the server answers', async () => {
		const save = held();
		mount({ ...empty, interviews: [halcyon] }, { 'PATCH /api/interviews/2': save.route });
		const row = await halcyonRow();
		await userEvent.selectOptions(
			within(row).getByLabelText('Outcome of Halcyon round 1'),
			'passed',
		);
		// The menu gives way to the Passed chip.
		expect(within(row).queryByRole('combobox')).toBeNull();
		expect(within(row).getByText('Passed')).toBeInTheDocument();
		await save.answer({});
	});

	it('a failed outcome goes back to Outcome? and says so', async () => {
		mount(
			{ ...empty, interviews: [halcyon] },
			{ 'PATCH /api/interviews/2': () => json(500, { error: 'boom' }) },
		);
		const row = await halcyonRow();
		await userEvent.selectOptions(
			within(row).getByLabelText('Outcome of Halcyon round 1'),
			'passed',
		);
		expect(await within(row).findByRole('alert')).toHaveTextContent(
			"Couldn't save the outcome. Try again.",
		);
		expect(within(row).getByLabelText('Outcome of Halcyon round 1')).toHaveDisplayValue('Outcome?');
	});

	it('a saved outcome flashes the round', async () => {
		mount({ ...empty, interviews: [halcyon] }, { 'PATCH /api/interviews/2': () => ({}) });
		const row = await halcyonRow();
		await userEvent.selectOptions(
			within(row).getByLabelText('Outcome of Halcyon round 1'),
			'passed',
		);
		await waitFor(() => expect(row).toHaveAttribute('data-pulse', 'ok'));
	});

	it('a drafted thank-you flashes the round', async () => {
		mount(
			{ ...empty, interviews: [halcyon] },
			{ 'POST /api/interviews/2/thank-you': () => json(201, thankYou({ id: 8 })) },
		);
		const row = await halcyonRow();
		await userEvent.click(within(row).getByRole('button', { name: /Draft thank-you/ }));
		await waitFor(() => expect(row).toHaveAttribute('data-pulse', 'ok'));
	});

	it('answering How did it go? folds the round away before the server answers', async () => {
		const save = held();
		mount(
			{ ...empty, pastRounds: [round({ id: 5, startsAt: '2026-11-03T15:00:00Z' })] },
			{ 'PATCH /api/interviews/5': save.route },
		);
		const list = await screen.findByRole('list', { name: 'How did it go?' });
		await userEvent.selectOptions(within(list).getByLabelText(/^Outcome of/), 'passed');
		expect(within(list).queryAllByRole('listitem')).toHaveLength(0);
		await save.answer({ askReject: null });
	});

	it('a failed answer to How did it go? grows the round back', async () => {
		mount(
			{ ...empty, pastRounds: [round({ id: 5, startsAt: '2026-11-03T15:00:00Z' })] },
			{ 'PATCH /api/interviews/5': () => json(500, { error: 'boom' }) },
		);
		const list = await screen.findByRole('list', { name: 'How did it go?' });
		await userEvent.selectOptions(within(list).getByLabelText(/^Outcome of/), 'passed');
		expect(await within(list).findByRole('alert')).toBeInTheDocument();
		expect(within(list).getAllByRole('listitem')).toHaveLength(1);
	});
});
