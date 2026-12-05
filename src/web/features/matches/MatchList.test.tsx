import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import type { MatchItem, MatchSaveResponse } from '../../../shared/matches';
import { json, mockRoutes } from '../../test-api';
import { Announcer } from '../moments/announce';
import { TALLY_MS } from '../moments/Tally';
import { matchItem, reviewResponse } from './fixtures';
import { HIGHLIGHT_MS, MatchList } from './MatchList';

const motion = vi.hoisted(() => ({ still: false }));
vi.mock('motion/react', async (original) => ({
	...(await original<typeof import('motion/react')>()),
	useReducedMotion: () => motion.still,
}));
afterEach(() => {
	motion.still = false;
	vi.useRealTimers();
});

const GET = 'GET /api/matches/review';
const FACETS = 'GET /api/matches/facets';

const northwind = matchItem({
	id: 1,
	title: 'Staff Software Engineer, Platform',
	quickFit: 90,
});
const kestrelads = matchItem({
	id: 2,
	title: 'Staff Full Stack Engineer',
	company: 'Kestrel Ads',
	location: 'Remote (Canada, US)',
	quickFit: 100,
	duplicate: { jobId: 7, status: 'Applied', date: '2026-10-14' },
});
const halcyon = matchItem({
	id: 3,
	title: 'Principal Engineer, Payments',
	company: 'Halcyon Pay',
	location: 'New York, NY',
	quickFit: 78,
});
const plainLink = matchItem({
	id: 4,
	title: 'Software Engineer III',
	company: 'Brightline Health',
	url: 'http://brightline.test/jobs/4',
	quickFit: 62,
});
const older = matchItem({
	id: 5,
	title: 'Senior Staff Engineer, Developer Platform',
	company: 'Meridian Quarry',
	location: 'Remote',
	quickFit: 85,
	seenOn: '2026-11-06',
});

function mount(
	matches: MatchItem[],
	extra: Record<string, (body: unknown) => unknown> = {},
	url = '/review',
) {
	const calls = mockRoutes({
		[GET]: () => reviewResponse(matches),
		[FACETS]: () => ({ facets: [] }),
		...extra,
	});
	render(
		<MemoryRouter initialEntries={[url]}>
			<MatchList />
		</MemoryRouter>,
	);
	return calls;
}

const row = (title: string) => screen.getByRole('listitem', { name: title });

describe('MatchList', () => {
	it('says Loading… until the list arrives', async () => {
		mount([northwind]);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await screen.findByText('Staff Software Engineer, Platform');
		expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
	});

	it('a failed first load offers Try again, which loads the list', async () => {
		let fails = true;
		mount([], {
			[GET]: () => (fails ? json(500, { error: 'boom' }) : reviewResponse([northwind])),
		});
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load matches.");
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('Staff Software Engineer, Platform')).toBeInTheDocument();
	});

	it('Review shows Matches are paused with Resume', async () => {
		const calls = mount([northwind], {
			'GET /api/settings': () => ({ ...DEFAULT_SETTINGS, matches: { paused: true } }),
			'PUT /api/settings': () => ({ ...DEFAULT_SETTINGS, matches: { paused: false } }),
		});
		expect(await screen.findByText('Matches are paused.')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
		expect(calls).toEqual([
			{ method: 'PUT', url: '/api/settings', body: { matches: { paused: false } } },
		]);
		await waitFor(() => expect(screen.queryByText('Matches are paused.')).not.toBeInTheDocument());
	});

	it('a failed settings read shows the paused line once the page regains focus', async () => {
		let reads = 0;
		mount([northwind], {
			'GET /api/settings': () =>
				++reads === 1
					? json(500, { error: 'boom' })
					: { ...DEFAULT_SETTINGS, matches: { paused: true } },
		});
		await screen.findByText('Staff Software Engineer, Platform');
		await waitFor(() => expect(reads).toBe(1));
		expect(screen.queryByText('Matches are paused.')).not.toBeInTheDocument();
		fireEvent.focus(window);
		expect(await screen.findByText('Matches are paused.')).toBeInTheDocument();
	});

	it('shows no paused line while matches run', async () => {
		mount([northwind], { 'GET /api/settings': () => DEFAULT_SETTINGS });
		await screen.findByText('Staff Software Engineer, Platform');
		expect(screen.queryByText('Matches are paused.')).not.toBeInTheDocument();
	});

	it('shows title, company, location, quick fit and why', async () => {
		mount([northwind]);
		await screen.findByText('Staff Software Engineer, Platform');
		const r = row('Staff Software Engineer, Platform');
		expect(within(r).getByText('Northwind Robotics · Remote (US)')).toBeInTheDocument();
		expect(within(r).getByTitle('Quick fit')).toHaveTextContent('90');
		expect(
			within(r).getByText('Title matches "Staff Software Engineer" · Remote'),
		).toBeInTheDocument();
	});

	it('flags a match already in the pipeline, with a link to the job', async () => {
		mount([kestrelads]);
		await screen.findByText('Staff Full Stack Engineer');
		const r = row('Staff Full Stack Engineer');
		expect(within(r).getByText('Already in your pipeline: Applied 2026-10-14')).toBeInTheDocument();
		expect(within(r).getByRole('link', { name: 'Open job' })).toHaveAttribute(
			'href',
			'/pipeline?job=7',
		);
	});

	it('Dismiss removes it', async () => {
		const calls = mount([northwind, halcyon], {
			'POST /api/matches/1/dismiss': () => ({ ...northwind, state: 'dismissed' }),
		});
		await screen.findByText('Staff Software Engineer, Platform');
		await userEvent.click(
			within(row('Staff Software Engineer, Platform')).getByRole('button', { name: 'Dismiss' }),
		);
		expect(calls).toEqual([{ method: 'POST', url: '/api/matches/1/dismiss', body: undefined }]);
		await waitFor(() =>
			expect(screen.queryByText('Staff Software Engineer, Platform')).not.toBeInTheDocument(),
		);
		expect(screen.getByText('Principal Engineer, Payments')).toBeInTheDocument();
	});

	it("Dismiss folds the row away at once, and brings it back with a note if it can't be saved", async () => {
		let answer: (r: Response) => void = () => {};
		mount([northwind, halcyon], {
			'POST /api/matches/1/dismiss': () => new Promise<Response>((r) => (answer = r)),
		});
		await screen.findByText('Staff Software Engineer, Platform');
		const li = row('Staff Software Engineer, Platform');
		const dismiss = within(li).getByRole('button', { name: 'Dismiss' });
		await userEvent.click(dismiss);
		expect(li).toHaveAttribute('aria-hidden', 'true');
		expect(dismiss).toBeDisabled();
		await act(async () => answer(json(500, { error: 'boom' })));
		expect(await within(li).findByRole('alert')).toHaveTextContent(
			"Couldn't dismiss it. Try again.",
		);
		expect(li).not.toHaveAttribute('aria-hidden');
		expect(dismiss).toBeEnabled();
	});

	it('Save folds the row away at once, and it flashes as it lands in Look at later', async () => {
		let answer: (r: Response) => void = () => {};
		mount([northwind, halcyon], {
			'POST /api/matches/1/later': () => new Promise<Response>((r) => (answer = r)),
		});
		await screen.findByText('Staff Software Engineer, Platform');
		const li = row('Staff Software Engineer, Platform');
		await userEvent.click(within(li).getByRole('button', { name: 'Save' }));
		expect(li).toHaveAttribute('aria-hidden', 'true');
		await act(async () => answer(json(200, { ...northwind, state: 'later' })));
		const later = await screen.findByRole('region', { name: 'Look at later' });
		const landed = within(later).getByRole('listitem', {
			name: 'Staff Software Engineer, Platform',
		});
		expect(landed).toHaveAttribute('data-pulse', 'ok');
		expect(landed).not.toHaveAttribute('aria-hidden');
	});

	it('Open on a duplicate in Look at later shows Open existing and Save anyway, which opens the draft', async () => {
		const draft: MatchSaveResponse = {
			matchId: 3,
			needText: false,
			draft: { title: 'Principal Engineer, Payments', company: 'Halcyon Pay' },
			sourceUrl: halcyon.url,
			duplicates: [],
		};
		const calls = mount([], {
			[GET]: () => reviewResponse([], [{ ...halcyon, state: 'later' }]),
			'POST /api/matches/3/save': (body) =>
				(body as { force?: boolean }).force
					? draft
					: json(409, {
							error: 'conflict',
							duplicates: [
								{
									id: 8,
									title: 'Principal Engineer, Payments',
									company: 'Halcyon Pay',
									status: 'Saved',
									date: '2026-11-02',
								},
							],
						}),
		});
		await screen.findByText('Principal Engineer, Payments');
		await userEvent.click(
			within(row('Principal Engineer, Payments')).getByRole('button', { name: 'Open' }),
		);
		const r = row('Principal Engineer, Payments');
		expect(
			await within(r).findByText('Already in your pipeline: Saved 2026-11-02'),
		).toBeInTheDocument();
		expect(within(r).getByRole('link', { name: 'Open existing' })).toHaveAttribute(
			'href',
			'/pipeline?job=8',
		);
		await userEvent.click(within(r).getByRole('button', { name: 'Save anyway' }));
		expect(await screen.findByLabelText('Title')).toHaveValue('Principal Engineer, Payments');
		expect(calls.map((c) => c.body)).toEqual([{}, { force: true }]);
	});

	it('Open existing links each duplicate to its own job', async () => {
		mount([], {
			[GET]: () => reviewResponse([], [{ ...halcyon, state: 'later' }]),
			'POST /api/matches/3/save': () =>
				json(409, {
					error: 'conflict',
					duplicates: [
						{ id: 8, title: 'A', company: 'Halcyon Pay', status: 'Saved', date: '2026-11-02' },
						{ id: 9, title: 'B', company: 'Halcyon Pay', status: 'Applied', date: '2026-11-03' },
					],
				}),
		});
		await screen.findByText('Principal Engineer, Payments');
		await userEvent.click(
			within(row('Principal Engineer, Payments')).getByRole('button', { name: 'Open' }),
		);
		const links = await within(row('Principal Engineer, Payments')).findAllByRole('link', {
			name: 'Open existing',
		});
		expect(links.map((l) => l.getAttribute('href'))).toEqual([
			'/pipeline?job=8',
			'/pipeline?job=9',
		]);
	});

	it('Open posting is a new-tab link only for https URLs', async () => {
		mount([northwind, plainLink]);
		await screen.findByText('Software Engineer III');
		const link = within(row('Staff Software Engineer, Platform')).getByRole('link', {
			name: /Open posting/,
		});
		expect(link).toHaveAttribute('href', 'https://www.linkedin.com/jobs/view/1');
		expect(link).toHaveAttribute('target', '_blank');
		expect(link).toHaveAttribute('rel', 'noopener noreferrer');
		const plain = row('Software Engineer III');
		expect(within(plain).queryByRole('link', { name: /Open posting/ })).not.toBeInTheDocument();
		expect(within(plain).getByText('http://brightline.test/jobs/4')).toBeInTheDocument();
	});

	it("puts today's top matches first and older ones under Earlier", async () => {
		mockRoutes({
			[GET]: () => reviewResponse([kestrelads, northwind, older], [], { topMatches: 1 }),
			[FACETS]: () => ({ facets: [] }),
		});
		render(
			<MemoryRouter>
				<MatchList />
			</MemoryRouter>,
		);
		const today = await screen.findByRole('region', { name: 'From your alerts' });
		expect(within(today).getByText('Staff Full Stack Engineer')).toBeInTheDocument();
		expect(within(today).queryByText('Staff Software Engineer, Platform')).not.toBeInTheDocument();
		const earlier = screen.getByRole('region', { name: 'Earlier' });
		expect(within(earlier).getByText('Staff Software Engineer, Platform')).toBeInTheDocument();
		expect(within(earlier).getByText('Meridian Quarry · Remote · seen Nov 6')).toBeInTheDocument();
	});

	it('a link to #match-<id> opens the full list, scrolls to that match and highlights it briefly', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const scrolled: Element[] = [];
		const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
			this: Element,
		) {
			scrolled.push(this);
		});
		try {
			const earlier = Array.from({ length: 7 }, (_, i) =>
				matchItem({
					id: 100 + i,
					title: `Earlier role ${i}`,
					quickFit: 80 - i,
					seenOn: '2026-11-06',
				}),
			);
			mount(earlier, {}, '/review#match-106');
			await screen.findByText('Earlier role 0');
			// The seventh match is past the first five, so the list opens in full.
			const r = row('Earlier role 6');
			expect(r).toHaveAttribute('id', 'match-106');
			expect(scrolled).toEqual([r]);
			expect(r).toHaveAttribute('data-highlighted');
			expect(row('Earlier role 0')).not.toHaveAttribute('data-highlighted');

			act(() => {
				vi.advanceTimersByTime(HIGHLIGHT_MS);
			});
			expect(r).not.toHaveAttribute('data-highlighted');
		} finally {
			spy.mockRestore();
			vi.useRealTimers();
		}
	});

	it('without a #match- link nothing scrolls or highlights', async () => {
		const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
		mount([northwind, halcyon]);
		await screen.findByText('Staff Software Engineer, Platform');
		expect(spy).not.toHaveBeenCalled();
		expect(row('Staff Software Engineer, Platform')).not.toHaveAttribute('data-highlighted');
		spy.mockRestore();
	});

	it('says so when there is nothing new', async () => {
		mount([]);
		expect(await screen.findByText(/No new matches/)).toBeInTheDocument();
	});

	it('orders the sections and keeps the API order, outside last', async () => {
		const inside = matchItem({ id: 11, title: 'Inside role', watched: true });
		const outside = matchItem({ id: 12, title: 'Outside role', watched: true, outside: true });
		const alert = matchItem({ id: 13, title: 'Alert role' });
		const lat = matchItem({ id: 14, title: 'Later role', state: 'later' });
		mount([], { [GET]: () => reviewResponse([inside, outside, alert], [lat]) });
		await screen.findByText('Alert role');
		const names = screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'));
		const titles = names.map((id) => document.getElementById(id ?? '')?.textContent);
		expect(titles).toEqual(['Look at later', 'From companies you watch', 'From your alerts']);
		const watched = screen.getByRole('region', { name: 'From companies you watch' });
		expect(
			within(watched)
				.getAllByRole('listitem')
				.map((l) => l.getAttribute('id')),
		).toEqual(['match-11', 'match-12']);
	});

	it('shows no empty message when only Look at later has rows', async () => {
		mount([], { [GET]: () => reviewResponse([], [{ ...halcyon, state: 'later' }]) });
		await screen.findByRole('region', { name: 'Look at later' });
		expect(screen.queryByText(/No new matches/)).not.toBeInTheDocument();
	});

	it('hides Look at later when it is empty', async () => {
		mount([northwind]);
		await screen.findByText('Staff Software Engineer, Platform');
		expect(screen.queryByRole('region', { name: 'Look at later' })).not.toBeInTheDocument();
	});

	const withBreakdown = (over: Partial<MatchItem> = {}) =>
		matchItem({
			id: 20,
			title: 'Breakdown role',
			quickFit: 64,
			breakdown: {
				title: { points: 44, max: 55, note: 'Close to a target title' },
				location: {
					points: 0,
					max: 20,
					note: 'Not remote, not one of your places',
					status: 'outside',
				},
				level: { points: 15, max: 15, note: 'Staff' },
				pipeline: { points: 5, max: 10, note: 'Company in your pipeline' },
			},
			...over,
		});

	it('the score button opens the breakdown', async () => {
		mount([withBreakdown()]);
		await screen.findByText('Breakdown role');
		const r = row('Breakdown role');
		expect(within(r).queryByText(/^Location 0\/20/)).not.toBeInTheDocument();
		await userEvent.click(within(r).getByRole('button', { name: 'Quick fit 64, show breakdown' }));
		expect(
			within(r).getByText('Location 0/20 Not remote, not one of your places'),
		).toBeInTheDocument();
	});

	it('an outside row shows its location note on the row, in the warn tone', async () => {
		mount([withBreakdown({ outside: true })]);
		await screen.findByText('Breakdown role');
		const note = within(row('Breakdown role')).getByText('Not remote, not one of your places');
		expect(note).toHaveClass('text-warn');
	});

	it('an unknown location is flagged on the row, muted, without opening the breakdown', async () => {
		const base = withBreakdown();
		mount([
			withBreakdown({
				breakdown: {
					...(base.breakdown as NonNullable<MatchItem['breakdown']>),
					location: { points: 0, max: 20, note: 'Location unknown', status: 'unknown' },
				},
			}),
		]);
		await screen.findByText('Breakdown role');
		const note = within(row('Breakdown role')).getByText('Location unknown');
		expect(note).toHaveClass('text-muted-foreground');
		expect(note).not.toHaveClass('text-warn');
	});

	it('a row with no breakdown still renders its score', async () => {
		mount([matchItem({ id: 21, title: 'Old row', quickFit: 70, breakdown: null, outside: true })]);
		await screen.findByText('Old row');
		const r = row('Old row');
		expect(within(r).getByTitle('Quick fit')).toHaveTextContent('70');
		expect(within(r).queryByRole('button', { name: /show breakdown/ })).not.toBeInTheDocument();
	});

	it('shows the posting age, and the pay when set', async () => {
		mount([
			matchItem({
				id: 22,
				title: 'Fresh role',
				postedAt: Date.now() - 5 * 3600_000 - 60_000,
				pay: '$180k-$220k',
			}),
			matchItem({ id: 23, title: 'Older role', postedAt: Date.now() - 3 * 86_400_000 - 60_000 }),
		]);
		await screen.findByText('Fresh role');
		expect(within(row('Fresh role')).getByText(/posted 5 h ago/)).toBeInTheDocument();
		expect(within(row('Fresh role')).getByText('$180k-$220k')).toBeInTheDocument();
		expect(within(row('Older role')).getByText(/posted 3 d ago/)).toBeInTheDocument();
	});

	it('Save moves the row to Look at later without opening the paste dialog', async () => {
		const calls = mount([northwind], {
			'POST /api/matches/1/later': () => ({ ...northwind, state: 'later' }),
		});
		await screen.findByText('Staff Software Engineer, Platform');
		expect(screen.queryByRole('region', { name: 'Look at later' })).not.toBeInTheDocument();
		await userEvent.click(
			within(row('Staff Software Engineer, Platform')).getByRole('button', { name: 'Save' }),
		);
		expect(calls).toEqual([{ method: 'POST', url: '/api/matches/1/later', body: undefined }]);
		const later = await screen.findByRole('region', { name: 'Look at later' });
		expect(within(later).getByText('Staff Software Engineer, Platform')).toBeInTheDocument();
		expect(screen.queryByRole('region', { name: 'From your alerts' })).not.toBeInTheDocument();
		expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();
	});

	it('Open in Look at later reads the posting and opens the dialog', async () => {
		const draft: MatchSaveResponse = {
			matchId: 3,
			needText: false,
			draft: { title: 'Principal Engineer, Payments', company: 'Halcyon Pay' },
			sourceUrl: halcyon.url,
			duplicates: [],
		};
		const calls = mount([], {
			[GET]: () => reviewResponse([], [{ ...halcyon, state: 'later' }]),
			'POST /api/matches/3/save': () => draft,
		});
		await screen.findByText('Principal Engineer, Payments');
		await userEvent.click(
			within(row('Principal Engineer, Payments')).getByRole('button', { name: 'Open' }),
		);
		expect(await screen.findByLabelText('Title')).toHaveValue('Principal Engineer, Payments');
		expect(calls.map((c) => c.url)).toEqual(['/api/matches/3/save']);
	});

	it('saving the job from Open removes the match from Look at later', async () => {
		const draft: MatchSaveResponse = {
			matchId: 3,
			needText: false,
			draft: { title: 'Principal Engineer, Payments', company: 'Halcyon Pay' },
			sourceUrl: halcyon.url,
			duplicates: [],
		};
		mount([], {
			[GET]: () => reviewResponse([], [{ ...halcyon, state: 'later' }]),
			'POST /api/matches/3/save': () => draft,
			'POST /api/jobs': () => json(201, { id: 9 }),
			'POST /api/jobs/9/fit': () => ({}),
			'POST /api/matches/3/saved': () => ({}),
		});
		await screen.findByText('Principal Engineer, Payments');
		await userEvent.click(
			within(row('Principal Engineer, Payments')).getByRole('button', { name: 'Open' }),
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Save job' }));
		await waitFor(() =>
			expect(screen.queryByRole('listitem', { name: 'Principal Engineer, Payments' })).toBeNull(),
		);
		expect(screen.queryByRole('region', { name: 'Look at later' })).not.toBeInTheDocument();
	});

	it('marks a role that left the board', async () => {
		mount([], {
			[GET]: () => reviewResponse([], [{ ...halcyon, state: 'later', goneAt: 1 }]),
		});
		expect(await screen.findByText('No longer on the board')).toBeInTheDocument();
	});

	it('a #match- link to a Look at later row scrolls to it', async () => {
		const scrolled: Element[] = [];
		const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
			this: Element,
		) {
			scrolled.push(this);
		});
		try {
			mount(
				[],
				{ [GET]: () => reviewResponse([northwind], [{ ...halcyon, state: 'later' }]) },
				'/review#match-3',
			);
			await screen.findByText('Principal Engineer, Payments');
			expect(scrolled).toEqual([row('Principal Engineer, Payments')]);
		} finally {
			spy.mockRestore();
		}
	});

	describe('swipe', () => {
		const pt = (x: number, y = 0) => [{ identifier: 1, clientX: x, clientY: y }];
		const swipe = (el: HTMLElement, dx: number, first?: [number, number]) => {
			const y = first ? first[1] : 0;
			fireEvent.touchStart(el, { touches: pt(200), changedTouches: pt(200) });
			if (first)
				fireEvent.touchMove(el, {
					touches: pt(200 + first[0], y),
					changedTouches: pt(200 + first[0], y),
					cancelable: true,
				});
			fireEvent.touchMove(el, {
				touches: pt(200 + dx, y),
				changedTouches: pt(200 + dx, y),
				cancelable: true,
			});
			fireEvent.touchEnd(el, { touches: [], changedTouches: pt(200 + dx, y) });
		};
		const TITLE = 'Staff Software Engineer, Platform';

		it('a 120 px right swipe saves for later, and Undo puts the row back', async () => {
			const calls = mount([northwind], {
				'POST /api/matches/1/later': () => ({ ...northwind, state: 'later' }),
				'POST /api/matches/1/new': () => ({ ...northwind, state: 'new' }),
			});
			await screen.findByText(TITLE);
			swipe(row(TITLE), 120);
			const bar = await screen.findByRole('status');
			expect(bar).toHaveTextContent('Saved for later');
			expect(calls).toEqual([{ method: 'POST', url: '/api/matches/1/later', body: undefined }]);
			expect(screen.getByRole('region', { name: 'Look at later' })).toBeInTheDocument();
			await userEvent.click(within(bar).getByRole('button', { name: 'Undo' }));
			await waitFor(() =>
				expect(screen.queryByRole('region', { name: 'Look at later' })).not.toBeInTheDocument(),
			);
			expect(calls[1]).toEqual({ method: 'POST', url: '/api/matches/1/new', body: undefined });
			expect(row(TITLE)).toBeInTheDocument();
			expect(screen.queryByRole('status')).not.toBeInTheDocument();
		});

		it('a 120 px left swipe dismisses, and Undo restores it', async () => {
			const calls = mount([northwind], {
				'POST /api/matches/1/dismiss': () => ({}),
				'POST /api/matches/1/new': () => ({}),
			});
			await screen.findByText(TITLE);
			swipe(row(TITLE), -120);
			expect(await screen.findByRole('status')).toHaveTextContent('Dismissed');
			expect(calls).toEqual([{ method: 'POST', url: '/api/matches/1/dismiss', body: undefined }]);
			// The last row slides out before it goes.
			await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument());
			await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
			expect(await screen.findByText(TITLE)).toBeInTheDocument();
		});

		it('a swipe that starts as a vertical scroll calls nothing', async () => {
			const calls = mount([northwind]);
			await screen.findByText(TITLE);
			swipe(row(TITLE), 120, [8, 40]);
			expect(calls).toEqual([]);
			expect(screen.queryByRole('status')).not.toBeInTheDocument();
		});

		it('a 60 px swipe calls nothing', async () => {
			const calls = mount([northwind]);
			await screen.findByText(TITLE);
			swipe(row(TITLE), 60);
			expect(calls).toEqual([]);
		});

		it('mouse drags call nothing', async () => {
			const calls = mount([northwind]);
			await screen.findByText(TITLE);
			const el = row(TITLE);
			const mouse = (x: number) => ({ pointerType: 'mouse', pointerId: 1, clientX: x, clientY: 0 });
			fireEvent.pointerDown(el, mouse(200));
			fireEvent.pointerMove(el, mouse(320));
			fireEvent.pointerUp(el, mouse(320));
			expect(calls).toEqual([]);
		});

		it('the Undo bar goes away after 5 seconds', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				mount([northwind], { 'POST /api/matches/1/dismiss': () => ({}) });
				await screen.findByText(TITLE);
				swipe(row(TITLE), -120);
				await screen.findByRole('status');
				act(() => {
					vi.advanceTimersByTime(5000);
				});
				expect(screen.queryByRole('status')).not.toBeInTheDocument();
			} finally {
				vi.useRealTimers();
			}
		});

		it('Undo of a dismiss from Look at later calls /later and the row is back there', async () => {
			const lat = { ...halcyon, state: 'later' as const };
			const calls = mount([], {
				[GET]: () => reviewResponse([], [lat]),
				'POST /api/matches/3/dismiss': () => ({}),
				'POST /api/matches/3/later': () => lat,
			});
			swipe(await screen.findByRole('listitem', { name: lat.title }), -120);
			await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
			await waitFor(() =>
				expect(
					within(screen.getByRole('region', { name: 'Look at later' })).getByText(lat.title),
				).toBeInTheDocument(),
			);
			expect(calls.map((c) => c.url)).toEqual(['/api/matches/3/dismiss', '/api/matches/3/later']);
		});

		it('a left swipe in Look at later dismisses it; a right swipe does nothing', async () => {
			const lat = { ...halcyon, state: 'later' as const };
			const calls = mount([], {
				[GET]: () => reviewResponse([], [lat]),
				'POST /api/matches/3/dismiss': () => ({}),
			});
			const r = await screen.findByRole('listitem', { name: lat.title });
			swipe(r, 120);
			expect(calls).toEqual([]);
			swipe(r, -120);
			await screen.findByRole('status');
			expect(calls).toEqual([{ method: 'POST', url: '/api/matches/3/dismiss', body: undefined }]);
		});
	});

	describe('search and paging', () => {
		const STORE = 'landfallhq.filters.review';
		const box = () => screen.getByRole('combobox', { name: 'Search matches' });
		const fetched = () => vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
		const stripe = matchItem({ id: 30, title: 'Staff Engineer, Payments', company: 'Stripe' });
		const facet = (
			kind: 'board' | 'company' | 'title',
			value: string,
			label: string,
			count: number,
		) => ({ kind, value, label, count });

		it('a Stripe company chip requests only Stripe and shows 28 of 312', async () => {
			const facets = { facets: [facet('company', 'Stripe', 'Stripe', 28)] };
			mount([], {
				[GET]: () => reviewResponse([northwind, halcyon], [], { total: 312, matched: 312 }),
				'GET /api/matches/review?q=str': () => reviewResponse([northwind], [], { total: 312 }),
				[`${GET}?company=Stripe`]: () => reviewResponse([stripe], [], { total: 312, matched: 28 }),
				[FACETS]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
			});
			await screen.findByText('Principal Engineer, Payments');
			expect(screen.queryByText(/ of 312/)).not.toBeInTheDocument();
			fireEvent.change(box(), { target: { value: 'str' } });
			await userEvent.click(await screen.findByRole('option', { name: /Stripe/ }));
			expect(await screen.findByText('28 of 312')).toBeInTheDocument();
			expect(screen.getByText('Staff Engineer, Payments')).toBeInTheDocument();
			expect(screen.queryByText('Principal Engineer, Payments')).not.toBeInTheDocument();
			expect(fetched()).toContain('/api/matches/review?company=Stripe');
			expect(JSON.parse(localStorage.getItem(STORE) ?? '{}')).toEqual({
				chips: [{ kind: 'company', kindLabel: 'Company', value: 'Stripe', label: 'Stripe' }],
			});
		});

		it('suggests boards, then companies, then titles, without picked or empty ones', async () => {
			mount([northwind], {
				[FACETS]: () => ({
					facets: [
						facet('board', 'w:1', 'Stripe board', 3),
						facet('company', 'Shopify', 'Shopify', 0),
						facet('company', 'Stripe', 'Stripe', 2),
						facet('company', 'Square', 'Square', 9),
						facet('title', 'Staff Engineer', 'Staff Engineer', 4),
					],
				}),
			});
			await screen.findByText('Staff Software Engineer, Platform');
			fireEvent.change(box(), { target: { value: 's' } });
			const names = (await screen.findAllByRole('option')).map((o) => o.textContent);
			expect(names).toEqual([
				'BoardStripe board3',
				'CompanySquare9',
				'CompanyStripe2',
				'TitleStaff Engineer4',
			]);
		});

		it('typed text is sent as q after a pause', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				mount([northwind, halcyon], {
					[`${GET}?q=pay`]: () => reviewResponse([halcyon], [], { total: 2, matched: 1 }),
				});
				await screen.findByText('Staff Software Engineer, Platform');
				fireEvent.change(box(), { target: { value: 'pay' } });
				expect(fetched()).not.toContain('/api/matches/review?q=pay');
				act(() => {
					vi.advanceTimersByTime(300);
				});
				expect(await screen.findByText('1 of 2')).toBeInTheDocument();
				expect(screen.queryByText('Staff Software Engineer, Platform')).not.toBeInTheDocument();
			} finally {
				vi.useRealTimers();
			}
		});

		it('a failed refetch keeps the rows and offers Try again', async () => {
			let fails = true;
			mount([northwind], {
				[`${GET}?q=pay`]: () =>
					fails ? json(500, { error: 'boom' }) : reviewResponse([northwind]),
			});
			await screen.findByText('Staff Software Engineer, Platform');
			fireEvent.change(box(), { target: { value: 'pay' } });
			expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load matches.");
			expect(screen.getByText('Staff Software Engineer, Platform')).toBeInTheDocument();
			fails = false;
			await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
			await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
		});

		it('says Nothing matches, and Clear brings everything back', async () => {
			localStorage.setItem(
				STORE,
				JSON.stringify({
					chips: [{ kind: 'company', kindLabel: 'Company', value: 'Stripe', label: 'Stripe' }],
				}),
			);
			const facets = { facets: [facet('company', 'Stripe', 'Stripe', 0)] };
			mount([northwind], {
				[`${GET}?company=Stripe`]: () => reviewResponse([], [], { total: 1, matched: 0 }),
				[FACETS]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
			});
			const nothing = await screen.findByText('Nothing matches.');
			expect(screen.queryByText(/No new matches/)).not.toBeInTheDocument();
			await userEvent.click(within(nothing).getByRole('button', { name: 'Clear' }));
			expect(await screen.findByText('Staff Software Engineer, Platform')).toBeInTheDocument();
		});

		it('drops a remembered board chip missing from the facets and never sends it', async () => {
			localStorage.setItem(
				STORE,
				JSON.stringify({
					chips: [
						{ kind: 'board', kindLabel: 'Board', value: 'w:9', label: 'Gone board' },
						{ kind: 'company', kindLabel: 'Company', value: 'Stripe', label: 'Stripe' },
						{ kind: 'nonsense' },
					],
				}),
			);
			// Present with a count of 0 still counts as present.
			const facets = { facets: [facet('company', 'Stripe', 'Stripe', 0)] };
			mount([], {
				[`${GET}?company=Stripe`]: () => reviewResponse([stripe], [], { total: 5, matched: 1 }),
				[`${FACETS}?board=w%3A9&company=Stripe`]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
			});
			expect(await screen.findByText('Staff Engineer, Payments')).toBeInTheDocument();
			expect(screen.getByText('1 of 5')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Remove Company: Stripe' })).toBeInTheDocument();
			expect(
				screen.queryByRole('button', { name: 'Remove Board: Gone board' }),
			).not.toBeInTheDocument();
			expect(fetched().filter((u) => u.startsWith('/api/matches/review'))).toEqual([
				'/api/matches/review?company=Stripe',
			]);
			expect(JSON.parse(localStorage.getItem(STORE) ?? '{}')).toEqual({
				chips: [{ kind: 'company', kindLabel: 'Company', value: 'Stripe', label: 'Stripe' }],
			});
		});

		describe('a #match- link from Today with a remembered chip', () => {
			const remembered = {
				chips: [{ kind: 'company', kindLabel: 'Company', value: 'Stripe', label: 'Stripe' }],
			};
			const facets = { facets: [facet('company', 'Stripe', 'Stripe', 1)] };
			const routes = {
				[`${GET}?company=Stripe`]: () => reviewResponse([stripe], [], { total: 2, matched: 1 }),
				[FACETS]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
			};
			const reviewCalls = () => fetched().filter((u) => u.startsWith('/api/matches/review'));

			it('starts the visit with no chips so the target shows, and keeps the stored chip', async () => {
				localStorage.setItem(STORE, JSON.stringify(remembered));
				mount([northwind], routes, '/review#match-1');
				expect(await screen.findByText('Staff Software Engineer, Platform')).toBeInTheDocument();
				expect(row('Staff Software Engineer, Platform')).toHaveAttribute('id', 'match-1');
				expect(
					screen.queryByRole('button', { name: 'Remove Company: Stripe' }),
				).not.toBeInTheDocument();
				expect(reviewCalls()).toEqual(['/api/matches/review']);
				expect(JSON.parse(localStorage.getItem(STORE) ?? '{}')).toEqual(remembered);
			});

			it('without the link the remembered chip still applies', async () => {
				localStorage.setItem(STORE, JSON.stringify(remembered));
				mount([northwind], routes);
				expect(await screen.findByText('Staff Engineer, Payments')).toBeInTheDocument();
				expect(screen.queryByText('Staff Software Engineer, Platform')).not.toBeInTheDocument();
				expect(screen.getByRole('button', { name: 'Remove Company: Stripe' })).toBeInTheDocument();
				expect(reviewCalls()).toEqual(['/api/matches/review?company=Stripe']);
			});
		});

		const earlierRows = (from: number, n: number) =>
			Array.from({ length: n }, (_, i) =>
				matchItem({
					id: from + i,
					title: `Earlier role ${from + i}`,
					quickFit: 50,
					seenOn: '2026-11-06',
				}),
			);
		const todayRow = matchItem({ id: 900, title: 'Today role', quickFit: 99 });

		it('Show 100 more fetches the next page of Earlier, skipping the first today list, and appends it', async () => {
			const first = earlierRows(1, 100);
			const calls = mount([], {
				[GET]: () =>
					reviewResponse([todayRow, ...first], [], {
						total: 241,
						matched: 241,
						sections: { earlier: { items: first, matched: 240, next: 'c1' } },
					}),
				'POST /api/matches/900/dismiss': () => ({}),
				'GET /api/matches/review/page?section=earlier&after=c1&skip=900': () => ({
					items: earlierRows(101, 2),
					next: null,
				}),
			});
			const earlier = await screen.findByRole('region', { name: 'Earlier' });
			expect(within(earlier).getByText('240 not handled · kept 30 days')).toBeInTheDocument();
			// Today's row is dismissed first: Earlier's pages still skip it.
			await userEvent.click(within(row('Today role')).getByRole('button', { name: 'Dismiss' }));
			expect(calls.map((c) => c.url)).toEqual(['/api/matches/900/dismiss']);
			await userEvent.click(within(earlier).getByRole('button', { name: 'Show all 100' }));
			expect(within(earlier).getByText(/Showing 100 of 240/)).toBeInTheDocument();
			await userEvent.click(within(earlier).getByRole('button', { name: 'Show 100 more' }));
			expect(await within(earlier).findByText('Earlier role 102')).toBeInTheDocument();
			expect(within(earlier).getAllByRole('listitem')).toHaveLength(102);
			expect(within(earlier).queryByText(/Showing/)).not.toBeInTheDocument();
		});

		it('a page asked for under the old filter is dropped when the new list lands first', async () => {
			const facets = { facets: [facet('company', 'Stripe', 'Stripe', 100)] };
			const old = earlierRows(1, 100);
			const fresh = earlierRows(501, 100);
			let landReview: (v: unknown) => void = () => {};
			let landPage: (v: unknown) => void = () => {};
			mount([], {
				[GET]: () =>
					reviewResponse(old, [], {
						sections: { earlier: { items: old, matched: 240, next: 'c1' } },
					}),
				[`${GET}?q=str`]: () => new Promise(() => {}),
				[`${GET}?company=Stripe`]: () => new Promise((r) => (landReview = r)),
				[FACETS]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
				'GET /api/matches/review/page?section=earlier&after=c1': () =>
					new Promise((r) => (landPage = r)),
				'GET /api/matches/review/page?section=earlier&after=c2&company=Stripe': () => ({
					items: earlierRows(601, 1),
					next: null,
				}),
			});
			const earlier = await screen.findByRole('region', { name: 'Earlier' });
			await userEvent.click(within(earlier).getByRole('button', { name: 'Show all 100' }));
			fireEvent.change(box(), { target: { value: 'str' } });
			await userEvent.click(await screen.findByRole('option', { name: /Stripe/ }));
			// The old list is still showing while the new one loads.
			await userEvent.click(within(earlier).getByRole('button', { name: 'Show 100 more' }));
			await act(async () =>
				landReview(
					reviewResponse(fresh, [], {
						sections: { earlier: { items: fresh, matched: 300, next: 'c2' } },
					}),
				),
			);
			expect(await screen.findByText('Earlier role 501')).toBeInTheDocument();
			await act(async () => landPage({ items: earlierRows(201, 2), next: null }));
			expect(screen.queryByText('Earlier role 201')).not.toBeInTheDocument();
			const now = screen.getByRole('region', { name: 'Earlier' });
			// The new list starts with the first few again.
			await userEvent.click(within(now).getByRole('button', { name: 'Show all 100' }));
			expect(within(now).getByText(/Showing 100 of 300/)).toBeInTheDocument();
			await userEvent.click(within(now).getByRole('button', { name: 'Show 100 more' }));
			expect(await within(now).findByText('Earlier role 601')).toBeInTheDocument();
		});

		it('Show 100 more sends the current chips', async () => {
			localStorage.setItem(
				STORE,
				JSON.stringify({
					chips: [{ kind: 'title', kindLabel: 'Title', value: 'Staff', label: 'Staff' }],
				}),
			);
			const facets = { facets: [facet('title', 'Staff', 'Staff', 3)] };
			const first = earlierRows(1, 100);
			mount([], {
				[`${GET}?title=Staff`]: () =>
					reviewResponse(first, [], {
						sections: { earlier: { items: first, matched: 101, next: 'c1' } },
					}),
				[`${FACETS}?title=Staff`]: () => facets,
				'GET /api/matches/review/page?section=earlier&after=c1&title=Staff': () => ({
					items: earlierRows(101, 1),
					next: null,
				}),
			});
			const earlier = await screen.findByRole('region', { name: 'Earlier' });
			await userEvent.click(within(earlier).getByRole('button', { name: 'Show all 100' }));
			await userEvent.click(within(earlier).getByRole('button', { name: 'Show 100 more' }));
			expect(await within(earlier).findByText('Earlier role 101')).toBeInTheDocument();
		});

		it('a swipe to Look at later moves the row and lowers the counts; Undo restores them', async () => {
			const pt = (x: number) => [{ identifier: 1, clientX: x, clientY: 0 }];
			localStorage.setItem(
				STORE,
				JSON.stringify({
					chips: [
						{ kind: 'board', kindLabel: 'Board', value: 'linkedin', label: 'LinkedIn alerts' },
					],
				}),
			);
			const facets = { facets: [facet('board', 'linkedin', 'LinkedIn alerts', 12)] };
			const items = earlierRows(1, 2);
			mount([], {
				[`${GET}?board=linkedin`]: () =>
					reviewResponse(items, [], {
						total: 40,
						matched: 12,
						sections: { earlier: { items, matched: 12, next: 'c1' } },
					}),
				[`${FACETS}?board=linkedin`]: () => facets,
				'POST /api/matches/1/later': () => ({}),
				'POST /api/matches/1/new': () => ({}),
			});
			const earlier = await screen.findByRole('region', { name: 'Earlier' });
			expect(screen.getByText('12 of 40')).toBeInTheDocument();
			const r = row('Earlier role 1');
			fireEvent.touchStart(r, { touches: pt(200), changedTouches: pt(200) });
			fireEvent.touchMove(r, { touches: pt(320), changedTouches: pt(320), cancelable: true });
			fireEvent.touchEnd(r, { touches: [], changedTouches: pt(320) });
			const bar = await screen.findByRole('status');
			const later = screen.getByRole('region', { name: 'Look at later' });
			expect(within(later).getByText('Earlier role 1')).toBeInTheDocument();
			expect(within(later).getByText('1 saved for later')).toBeInTheDocument();
			expect(within(earlier).getByText('11 not handled · kept 30 days')).toBeInTheDocument();
			expect(screen.getByText('11 of 39')).toBeInTheDocument();
			await userEvent.click(within(bar).getByRole('button', { name: 'Undo' }));
			await waitFor(() =>
				expect(screen.queryByRole('region', { name: 'Look at later' })).not.toBeInTheDocument(),
			);
			expect(within(earlier).getByText('12 not handled · kept 30 days')).toBeInTheDocument();
			expect(within(earlier).getByText('Earlier role 1')).toBeInTheDocument();
			expect(screen.getByText('12 of 40')).toBeInTheDocument();
		});
		it('a filter change shows the first few rows of a section again', async () => {
			const facets = { facets: [facet('company', 'Stripe', 'Stripe', 8)] };
			const items = earlierRows(1, 8);
			mount([], {
				[GET]: () => reviewResponse(items),
				[`${GET}?company=Stripe`]: () => reviewResponse(earlierRows(11, 8)),
				[FACETS]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
			});
			const earlier = await screen.findByRole('region', { name: 'Earlier' });
			await userEvent.click(within(earlier).getByRole('button', { name: 'Show all 8' }));
			expect(within(earlier).getAllByRole('listitem')).toHaveLength(8);
			fireEvent.change(box(), { target: { value: 'str' } });
			await userEvent.click(await screen.findByRole('option', { name: /Stripe/ }));
			const now = await screen.findByRole('region', { name: 'Earlier' });
			await within(now).findByText('Earlier role 11');
			expect(within(now).getAllByRole('listitem')).toHaveLength(5);
			expect(within(now).getByRole('button', { name: 'Show all 8' })).toBeInTheDocument();
		});

		it('while typing settles the count shows no unfiltered numbers, only Clear', async () => {
			mount([northwind, halcyon], { [`${GET}?q=pay`]: () => new Promise(() => {}) });
			await screen.findByText('Staff Software Engineer, Platform');
			fireEvent.change(box(), { target: { value: 'pay' } });
			expect(screen.queryByText('2 of 2')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument();
		});

		it('a failed refetch shows no unfiltered count', async () => {
			mount([northwind], { [`${GET}?q=pay`]: () => json(500, { error: 'boom' }) });
			await screen.findByText('Staff Software Engineer, Platform');
			fireEvent.change(box(), { target: { value: 'pay' } });
			await screen.findByRole('alert');
			expect(screen.queryByText('1 of 1')).not.toBeInTheDocument();
		});

		it('a filter change closes the Undo bar', async () => {
			const pt = (x: number) => [{ identifier: 1, clientX: x, clientY: 0 }];
			const facets = { facets: [facet('company', 'Stripe', 'Stripe', 1)] };
			mount([northwind, halcyon], {
				[`${GET}?company=Stripe`]: () => reviewResponse([stripe], [], { total: 2, matched: 1 }),
				[FACETS]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
				'POST /api/matches/1/dismiss': () => ({}),
			});
			const r = await screen.findByRole('listitem', { name: 'Staff Software Engineer, Platform' });
			fireEvent.touchStart(r, { touches: pt(200), changedTouches: pt(200) });
			fireEvent.touchMove(r, { touches: pt(80), changedTouches: pt(80), cancelable: true });
			fireEvent.touchEnd(r, { touches: [], changedTouches: pt(80) });
			expect(await screen.findByRole('status')).toHaveTextContent('Dismissed');
			fireEvent.change(box(), { target: { value: 'str' } });
			await userEvent.click(await screen.findByRole('option', { name: /Stripe/ }));
			await screen.findByText('Staff Engineer, Payments');
			expect(screen.queryByRole('status')).not.toBeInTheDocument();
		});
	});

	describe('the cleared queue', () => {
		const TALLY = 'GET /api/matches/tally';
		const KEY = 'lf_moment:tally:2026-11-09';

		function spoken(routes: Record<string, (body: unknown) => unknown>) {
			mockRoutes({ [FACETS]: () => ({ facets: [] }), ...routes });
			render(
				<Announcer>
					<MemoryRouter initialEntries={['/review']}>
						<MatchList />
					</MemoryRouter>
				</Announcer>,
			);
		}
		const caughtUp = () => screen.findByRole('region', { name: 'All caught up' });

		it("dismissing the last match plays the tally with today's numbers and says All caught up", async () => {
			spoken({
				[GET]: () => reviewResponse([northwind]),
				'POST /api/matches/1/dismiss': () => ({ ...northwind, state: 'dismissed' }),
				[TALLY]: () => ({ saved: 3, dismissed: 11 }),
			});
			await screen.findByText('Staff Software Engineer, Platform');
			await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
			const tally = await caughtUp();
			expect(tally).toHaveAttribute('data-state', 'playing');
			expect(screen.getByTestId('announcer')).toHaveTextContent('All caught up');
			await waitFor(() =>
				expect(within(tally).getByText('reviewed').parentElement).toHaveTextContent('14'),
			);
			expect(within(tally).getByText('saved').parentElement).toHaveTextContent('3');
			expect(within(tally).getByText('dismissed').parentElement).toHaveTextContent('11');
			expect(within(tally).getByText('New matches come in tomorrow morning.')).toBeInTheDocument();
			expect(screen.queryByText(/No new matches/)).not.toBeInTheDocument();
			expect(localStorage.getItem(KEY)).not.toBeNull();
		});

		it('the last row slides out the way it was dismissed before the tally rises', async () => {
			spoken({
				[GET]: () => reviewResponse([northwind]),
				'POST /api/matches/1/dismiss': () => ({ ...northwind, state: 'dismissed' }),
				[TALLY]: () => ({ saved: 0, dismissed: 1 }),
			});
			await screen.findByText('Staff Software Engineer, Platform');
			await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
			// Still there, leaving to the left, with no tally yet.
			await waitFor(() =>
				expect(row('Staff Software Engineer, Platform')).toHaveAttribute('data-leaving', 'left'),
			);
			expect(screen.queryByRole('region', { name: 'All caught up' })).not.toBeInTheDocument();
			expect(await caughtUp()).toHaveAttribute('data-state', 'playing');
			expect(screen.queryByText('Staff Software Engineer, Platform')).not.toBeInTheDocument();
		});

		it('with Reduce Motion the last row just goes and the tally shows its end state', async () => {
			motion.still = true;
			spoken({
				[GET]: () => reviewResponse([northwind]),
				'POST /api/matches/1/dismiss': () => ({ ...northwind, state: 'dismissed' }),
				[TALLY]: () => ({ saved: 0, dismissed: 1 }),
			});
			await screen.findByText('Staff Software Engineer, Platform');
			await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
			await waitFor(() =>
				expect(screen.queryByText('Staff Software Engineer, Platform')).not.toBeInTheDocument(),
			);
			expect(document.querySelector('[data-leaving]')).toBeNull();
			expect(await caughtUp()).toHaveAttribute('data-state', 'done');
		});

		it('a row that is not the last goes at once', async () => {
			spoken({
				[GET]: () => reviewResponse([northwind, halcyon]),
				'POST /api/matches/1/dismiss': () => ({ ...northwind, state: 'dismissed' }),
			});
			await screen.findByText('Staff Software Engineer, Platform');
			await userEvent.click(
				within(row('Staff Software Engineer, Platform')).getByRole('button', { name: 'Dismiss' }),
			);
			await waitFor(() =>
				expect(screen.queryByText('Staff Software Engineer, Platform')).not.toBeInTheDocument(),
			);
			expect(document.querySelector('[data-leaving]')).toBeNull();
		});

		it('saving the last match from Look at later clears the queue too', async () => {
			const draft: MatchSaveResponse = {
				matchId: 3,
				needText: false,
				draft: { title: 'Principal Engineer, Payments', company: 'Halcyon Pay' },
				sourceUrl: halcyon.url,
				duplicates: [],
			};
			spoken({
				[GET]: () => reviewResponse([], [{ ...halcyon, state: 'later' }]),
				'POST /api/matches/3/save': () => draft,
				'POST /api/jobs': () => json(201, { id: 9 }),
				'POST /api/jobs/9/fit': () => ({}),
				'POST /api/matches/3/saved': () => ({}),
				[TALLY]: () => ({ saved: 1, dismissed: 0 }),
			});
			await screen.findByText('Principal Engineer, Payments');
			await userEvent.click(
				within(row('Principal Engineer, Payments')).getByRole('button', { name: 'Open' }),
			);
			await userEvent.click(await screen.findByRole('button', { name: 'Save job' }));
			expect(await caughtUp()).toBeInTheDocument();
		});

		it('emptying a filtered list keeps Nothing matches and plays nothing', async () => {
			localStorage.setItem(
				'landfallhq.filters.review',
				JSON.stringify({
					chips: [{ kind: 'company', kindLabel: 'Company', value: 'Stripe', label: 'Stripe' }],
				}),
			);
			const facets = { facets: [{ kind: 'company', value: 'Stripe', label: 'Stripe', count: 1 }] };
			const stripe = matchItem({ id: 30, title: 'Staff Engineer, Payments', company: 'Stripe' });
			spoken({
				[`${GET}?company=Stripe`]: () => reviewResponse([stripe], [], { total: 2, matched: 1 }),
				[FACETS]: () => facets,
				[`${FACETS}?company=Stripe`]: () => facets,
				'POST /api/matches/30/dismiss': () => ({ ...stripe, state: 'dismissed' }),
				[TALLY]: () => ({ saved: 0, dismissed: 1 }),
			});
			await screen.findByText('Staff Engineer, Payments');
			await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
			expect(await screen.findByText('Nothing matches.')).toBeInTheDocument();
			expect(screen.queryByRole('region', { name: 'All caught up' })).not.toBeInTheDocument();
			expect(localStorage.getItem(KEY)).toBeNull();
		});

		it('a morning that starts empty keeps No new matches', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			spoken({ [GET]: () => reviewResponse([]), [TALLY]: () => ({ saved: 0, dismissed: 0 }) });
			expect(await screen.findByText(/No new matches/)).toBeInTheDocument();
			// Past where a cleared queue would have spoken and played: nothing.
			await act(() => vi.advanceTimersByTimeAsync(TALLY_MS));
			expect(screen.queryByRole('region', { name: 'All caught up' })).not.toBeInTheDocument();
			expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
		});

		it('coming back the same day after clearing shows the finished tally, not animated', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			localStorage.setItem(KEY, '1');
			spoken({ [GET]: () => reviewResponse([]), [TALLY]: () => ({ saved: 2, dismissed: 5 }) });
			const tally = await caughtUp();
			expect(tally).toHaveAttribute('data-state', 'done');
			await waitFor(() =>
				expect(within(tally).getByText('reviewed').parentElement).toHaveTextContent('7'),
			);
			expect(screen.queryByText(/No new matches/)).not.toBeInTheDocument();
			await act(() => vi.advanceTimersByTimeAsync(TALLY_MS));
			expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
		});

		it('coming back the same day shows the finished tally at once, its numbers filling in when loaded', async () => {
			localStorage.setItem(KEY, '1');
			let answer: (v: unknown) => void = () => {};
			spoken({
				[GET]: () => reviewResponse([]),
				[TALLY]: () => new Promise((r) => (answer = r)),
			});
			const tally = await caughtUp();
			expect(tally).toHaveAttribute('data-state', 'done');
			// The numbers' room is there, hidden, so the layout doesn't jump when they come.
			const numbers = tally.querySelector('dl');
			expect(numbers).toHaveAttribute('data-loading', 'true');
			expect(numbers).toHaveAttribute('aria-hidden', 'true');
			answer({ saved: 2, dismissed: 5 });
			await waitFor(() => expect(tally.querySelector('dl')).not.toHaveAttribute('data-loading'));
			expect(screen.getByRole('region', { name: 'All caught up' })).toBe(tally);
			expect(within(tally).getByText('reviewed').parentElement).toHaveTextContent('7');
		});

		it('saving the last match slides it out to the right before the tally rises', async () => {
			const draft: MatchSaveResponse = {
				matchId: 3,
				needText: false,
				draft: { title: 'Principal Engineer, Payments', company: 'Halcyon Pay' },
				sourceUrl: halcyon.url,
				duplicates: [],
			};
			spoken({
				[GET]: () => reviewResponse([], [{ ...halcyon, state: 'later' }]),
				'POST /api/matches/3/save': () => draft,
				'POST /api/jobs': () => json(201, { id: 9 }),
				'POST /api/jobs/9/fit': () => ({}),
				'POST /api/matches/3/saved': () => ({}),
				[TALLY]: () => ({ saved: 1, dismissed: 0 }),
			});
			await screen.findByText('Principal Engineer, Payments');
			await userEvent.click(
				within(row('Principal Engineer, Payments')).getByRole('button', { name: 'Open' }),
			);
			await userEvent.click(await screen.findByRole('button', { name: 'Save job' }));
			await waitFor(() =>
				expect(row('Principal Engineer, Payments')).toHaveAttribute('data-leaving', 'right'),
			);
			expect(screen.queryByRole('region', { name: 'All caught up' })).not.toBeInTheDocument();
			expect(await caughtUp()).toHaveAttribute('data-state', 'playing');
		});

		it('coming back with nothing decided today keeps No new matches', async () => {
			localStorage.setItem(KEY, '1');
			spoken({ [GET]: () => reviewResponse([]), [TALLY]: () => ({ saved: 0, dismissed: 0 }) });
			expect(await screen.findByText(/No new matches/)).toBeInTheDocument();
			expect(screen.queryByRole('region', { name: 'All caught up' })).not.toBeInTheDocument();
			// Forgotten, so the next visit goes straight to No new matches.
			expect(localStorage.getItem(KEY)).toBeNull();
		});

		it("coming back when today's numbers fail to load keeps the finished tally, without numbers", async () => {
			localStorage.setItem(KEY, '1');
			spoken({ [GET]: () => reviewResponse([]), [TALLY]: () => json(500, { error: 'boom' }) });
			const tally = await caughtUp();
			await waitFor(() => expect(tally.querySelector('dl')).toBeNull());
			expect(screen.getByRole('region', { name: 'All caught up' })).toBe(tally);
			expect(tally).toHaveAttribute('data-state', 'done');
			expect(screen.queryByText(/No new matches/)).not.toBeInTheDocument();
			expect(localStorage.getItem(KEY)).not.toBeNull();
		});
	});
});
