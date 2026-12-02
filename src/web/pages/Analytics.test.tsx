import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalyticsResponse } from '../../shared/analytics';
import { analyticsResponse } from '../features/analytics/fixtures';
import { json, mockRoutes } from '../test-api';
import { Analytics } from './Analytics';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

function mount(body: AnalyticsResponse = analyticsResponse()) {
	mockRoutes({
		'GET /api/analytics?range=8w': () => body,
		'GET /api/analytics?range=4w': () => ({ ...body, range: '4w' }),
	});
	render(<Analytics />);
}
/** A phone-width screen for this test (jsdom runs as desktop); restored afterwards. */
function mockPhone() {
	const original = window.matchMedia;
	window.matchMedia = ((q: string) => ({
		matches: q.includes('max-width') || q.includes('dark'),
		media: q,
		addEventListener: () => {},
		removeEventListener: () => {},
	})) as unknown as typeof window.matchMedia;
	return () => {
		window.matchMedia = original;
	};
}
const gets = () =>
	vi
		.mocked(fetch)
		.mock.calls.map((c) => String(c[0]))
		.filter((u) => u.startsWith('/api/analytics?'));

describe('Analytics page', () => {
	it('renders the tiles and charts for 8 weeks by default and switches range', async () => {
		mount();
		expect(await screen.findByText('DOL activities per week')).toBeInTheDocument();
		expect(gets()).toEqual(['/api/analytics?range=8w']);
		expect(screen.getByText('DOL activities this week')).toBeInTheDocument();
		expect(screen.getByText('▼ 1 vs last week (5)')).toBeInTheDocument();
		expect(screen.getByText('3 replies from 9 applications')).toBeInTheDocument();
		// The median leaves out replies with an unknown wait, so it says how many it used.
		expect(screen.getByText('from 2 replies')).toBeInTheDocument();
		expect(screen.getByText('7 of 8')).toBeInTheDocument();
		expect(screen.getByText('DOL: 3 a week')).toBeInTheDocument();
		expect(screen.getByText('(so far)')).toBeInTheDocument();
		expect(screen.getByText('36')).toBeInTheDocument();
		expect(screen.getByText('9 · 25%')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: '8 weeks' })).toHaveAttribute('aria-pressed', 'true');
		await userEvent.click(screen.getByRole('button', { name: '4 weeks' }));
		await vi.waitFor(() => expect(gets()).toContain('/api/analytics?range=4w'));
		expect(localStorage.getItem('landfallhq.filters.analytics.range')).toBe('"4w"');
		expect(screen.getByRole('button', { name: '4 weeks' })).toHaveAttribute('aria-pressed', 'true');
	});

	it('the DOL line is labelled in a legend above the chart, not inside it', async () => {
		mount();
		const label = await screen.findByText('DOL: 3 a week');
		expect(label.closest('svg')).toBeNull();
		expect(label.className).toContain('text-warn');
		expect(document.querySelector('svg line[stroke-dasharray]')).not.toBeNull();
	});

	it('desktop: past 26 weeks, only the current week and every other week carry a count', async () => {
		const base = analyticsResponse();
		const weeks = Array.from({ length: 30 }, (_, i) => ({
			...(base.weeks[0] as AnalyticsResponse['weeks'][number]),
			start: `2026-0${(i % 9) + 1}-${String(i + 1).padStart(2, '0')}`,
			current: i === 29,
			activities: 100 + i,
		}));
		mount(analyticsResponse({ weeks }));
		await screen.findByText('DOL activities per week');
		const counts = [...document.querySelectorAll('svg text')]
			.map((t) => t.textContent ?? '')
			.filter((t) => /^\d+$/.test(t));
		expect(counts).toHaveLength(15);
		expect(counts).toContain('129');
		expect(counts).not.toContain('128');
	});

	it('every chart has a table view', async () => {
		mount();
		await screen.findByText('DOL activities per week');
		const buttons = screen.getAllByRole('button', { name: 'Show as table' });
		expect(buttons).toHaveLength(4);
		for (const b of buttons) await userEvent.click(b);
		const tables = screen.getAllByRole('table') as [
			HTMLElement,
			HTMLElement,
			HTMLElement,
			HTMLElement,
		];
		expect(tables).toHaveLength(4);
		expect(within(tables[0]).getByText('Sep 21')).toBeInTheDocument();
		expect(within(tables[1]).getByRole('cell', { name: '36' })).toBeInTheDocument();
		expect(within(tables[1]).getByRole('cell', { name: '29' })).toBeInTheDocument();
		expect(within(tables[2]).getByRole('cell', { name: 'Pasted by you' })).toBeInTheDocument();
		expect(within(tables[3]).getByRole('cell', { name: '80–100' })).toBeInTheDocument();
		for (const t of tables) expect(t.parentElement?.className).toContain('overflow-x-auto');
	});

	it('the recruiter line and the rates note', async () => {
		mount();
		expect(
			await screen.findByText('Recruiter reached out: 7 jobs, 3 reached a screen'),
		).toBeInTheDocument();
		expect(screen.getByText('Rates cover applications tracked in the app.')).toBeInTheDocument();
	});

	it('few rows are faded and say few to compare', async () => {
		mount();
		const row = (await screen.findByText('Watched boards')).closest('[data-few]');
		expect(row).toHaveAttribute('data-few', 'true');
		expect(row?.className).toContain('opacity-45');
		expect(screen.getByText('Pasted by you').closest('[data-few]')).toHaveAttribute(
			'data-few',
			'false',
		);
		expect(screen.getAllByText(/few to compare/).length).toBeGreaterThan(0);
	});

	it('empty charts say so; recruiter-started jobs still show', async () => {
		const base = analyticsResponse();
		mount(
			analyticsResponse({
				weeks: base.weeks.map((w) => ({ ...w, activities: 0, met: false })),
				tiles: { ...base.tiles, applications: 0, replies: 0, rate: null, medianDays: null },
				funnel: base.funnel.map((s) => ({ ...s, total: 2, applied: 0, recruiter: 2 })),
				bySource: [],
				byFit: [],
				recruiter: { jobs: 2, screened: 2 },
			}),
		);
		expect(await screen.findByText('No DOL activities in this range yet')).toBeInTheDocument();
		expect(screen.getAllByText('No applications in this range yet')).toHaveLength(2);
		expect(
			screen.getByText('Recruiter reached out: 2 jobs, 2 reached a screen'),
		).toBeInTheDocument();
	});

	it('How far jobs get with nothing started says so instead of 0 · 0% bars', async () => {
		const base = analyticsResponse();
		mount(
			analyticsResponse({
				tiles: { ...base.tiles, applications: 0, replies: 0, rate: null, medianDays: null },
				funnel: base.funnel.map((s) => ({ ...s, total: 0, applied: 0, recruiter: 0 })),
				bySource: [],
				byFit: [],
				recruiter: { jobs: 0, screened: 0 },
			}),
		);
		await screen.findByText('How far jobs get');
		expect(screen.getAllByText('No applications in this range yet')).toHaveLength(3);
		expect(screen.queryByText('0 · 0%')).toBeNull();
		expect(screen.queryByText(/Recruiter reached out/)).toBeNull();
	});

	it('with no data at all, one line says the page fills in', async () => {
		const base = analyticsResponse();
		mount(
			analyticsResponse({
				weeks: base.weeks.map((w) => ({
					...w,
					activities: 0,
					met: false,
					applications: 0,
					replies: 0,
				})),
				tiles: {
					...base.tiles,
					activitiesThisWeek: 0,
					activitiesLastWeek: 0,
					applications: 0,
					replies: 0,
					rate: null,
					medianDays: null,
					medianFrom: 0,
					weeksMet: 0,
				},
				funnel: base.funnel.map((s) => ({ ...s, total: 0, applied: 0, recruiter: 0 })),
				bySource: [],
				byFit: [],
				recruiter: { jobs: 0, screened: 0 },
				summary: null,
			}),
		);
		expect(
			await screen.findByText(
				'Nothing to show yet. This page fills in as you log DOL activities and apply.',
			),
		).toBeInTheDocument();
		expect(screen.queryByText('DOL activities per week')).toBeNull();
		expect(screen.queryByText('Response rate')).toBeNull();
		expect(screen.getByRole('button', { name: '4 weeks' })).toBeInTheDocument();
	});

	it('Export CSV links to the CSV for the range', async () => {
		mount();
		const link = await screen.findByRole('link', { name: 'Export CSV' });
		expect(link).toHaveAttribute('href', '/api/analytics/export.csv?range=8w');
		expect(link).toHaveAttribute('download');
	});

	it('explains Since layoff when Laid off on is not set', async () => {
		mount(analyticsResponse({ layoffSet: false }));
		expect(await screen.findByRole('button', { name: 'Since layoff' })).toHaveAttribute(
			'title',
			'From your first logged DOL activity until you set Laid off on in Settings → DOL',
		);
	});

	it('shows Loading… first, and dims the numbers while another range loads', async () => {
		let release: (r: Response) => void = () => {};
		const body = analyticsResponse();
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) =>
			String(input).endsWith('range=4w')
				? new Promise<Response>((r) => {
						release = r;
					})
				: Promise.resolve(json(200, body)),
		);
		render(<Analytics />);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await screen.findByText('DOL activities per week');
		await userEvent.click(screen.getByRole('button', { name: '4 weeks' }));
		const busy = document.querySelector('[aria-busy="true"]');
		expect(busy).not.toBeNull();
		expect(busy?.className).toContain('opacity-60');
		release(json(200, { ...body, range: '4w' }));
		await vi.waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
	});

	it('a failed range switch hides the old numbers and offers Try again', async () => {
		const body = analyticsResponse();
		let fail = true;
		mockRoutes({
			'GET /api/analytics?range=8w': () => body,
			'GET /api/analytics?range=4w': () =>
				fail ? json(500, { error: 'boom' }) : { ...body, range: '4w' },
		});
		render(<Analytics />);
		await screen.findByText('DOL activities per week');
		await userEvent.click(screen.getByRole('button', { name: '4 weeks' }));
		expect(await screen.findByText(/Couldn't load these numbers/)).toBeInTheDocument();
		expect(screen.queryByText('DOL activities per week')).toBeNull();
		// Export CSV follows the pressed range, not the numbers last shown.
		expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute(
			'href',
			'/api/analytics/export.csv?range=4w',
		);
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('DOL activities per week')).toBeInTheDocument();
		expect(screen.queryByText(/Couldn't load these numbers/)).toBeNull();
	});

	it('a null rate shows one dash, not two', async () => {
		const base = analyticsResponse();
		mount(
			analyticsResponse({
				tiles: { ...base.tiles, applications: 0, replies: 0, rate: null, medianDays: 6 },
			}),
		);
		await screen.findByText('Response rate');
		expect(screen.getAllByText('—')).toHaveLength(1);
	});

	it('phone: first tile reads "N vs last", and long ranges thin the count labels', async () => {
		const original = window.matchMedia;
		window.matchMedia = ((q: string) => ({
			matches: q.includes('max-width'),
			media: q,
			addEventListener: () => {},
			removeEventListener: () => {},
		})) as unknown as typeof window.matchMedia;
		try {
			const base = analyticsResponse();
			const weeks = Array.from({ length: 12 }, (_, i) => ({
				...(base.weeks[0] as AnalyticsResponse['weeks'][number]),
				start: `2026-0${(i % 9) + 1}-01`,
				current: i === 11,
				activities: 7 + i,
			}));
			mount(analyticsResponse({ weeks }));
			expect(await screen.findByText('▼ 1 vs last')).toBeInTheDocument();
			expect(screen.getByText('Days to reply')).toBeInTheDocument();
			expect(screen.getByText('from 2 replies')).toBeInTheDocument();
			const counts = [...document.querySelectorAll('svg text')]
				.map((t) => t.textContent ?? '')
				.filter((t) => /^\d+$/.test(t));
			expect(counts.length).toBeLessThan(12);
			expect(counts).toContain('18');
		} finally {
			window.matchMedia = original;
		}
	});
	it('phone: short labels on the range switch, CSV, tables, funnel, recruiter line and weeks', async () => {
		const restore = mockPhone();
		try {
			mount();
			await screen.findByText('DOL activities per week');
			expect(screen.getByRole('button', { name: '4 wk' })).toBeInTheDocument();
			expect(screen.getByRole('button', { name: '8 wk' })).toHaveAttribute('aria-pressed', 'true');
			expect(screen.getByRole('link', { name: 'CSV' })).toBeInTheDocument();
			expect(screen.getAllByRole('button', { name: 'Table' })).toHaveLength(4);
			expect(screen.getByText('29 applied · 7 recruiter')).toBeInTheDocument();
			expect(screen.getByText('Recruiters: 7 jobs, 3 reached a screen')).toBeInTheDocument();
			expect(screen.getByText('7/8')).toBeInTheDocument();
			// Week labels as m/d, on the first, middle and last weeks only.
			const labels = [...document.querySelectorAll('svg text')]
				.map((t) => t.textContent ?? '')
				.filter((t) => /^\d+\/\d+$/.test(t));
			expect(labels).toEqual(['9/21', '10/12', '11/9']);
			// A few row says so on its own line.
			expect(screen.getAllByText(/few to compare/).length).toBeGreaterThan(0);
		} finally {
			restore();
		}
	});

	it('a failed first load says so and offers Try again, which loads the page', async () => {
		let fail = true;
		mockRoutes({
			'GET /api/analytics?range=8w': () =>
				fail ? json(500, { error: 'boom' }) : analyticsResponse(),
		});
		render(<Analytics />);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load analytics.");
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('DOL activities per week')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(gets()).toEqual(['/api/analytics?range=8w', '/api/analytics?range=8w']);
	});

	it('a saved range is restored on the next visit', async () => {
		localStorage.setItem('landfallhq.filters.analytics.range', '"4w"');
		mount();
		await screen.findByText('DOL activities per week');
		expect(gets()).toEqual(['/api/analytics?range=4w']);
		expect(screen.getByRole('button', { name: '4 weeks' })).toHaveAttribute('aria-pressed', 'true');
	});

	it('an unknown saved range falls back to 8 weeks', async () => {
		localStorage.setItem('landfallhq.filters.analytics.range', '"1y"');
		mount();
		await screen.findByText('DOL activities per week');
		expect(gets()).toEqual(['/api/analytics?range=8w']);
	});

	it('the weekly chart names its numbers for a screen reader', async () => {
		mount();
		await screen.findByText('DOL activities per week');
		expect(screen.getByRole('img')).toHaveAttribute(
			'aria-label',
			'DOL activities per week: 7 of 8 weeks met, 29 activities',
		);
	});

	it('the weekly chart keeps only the top room its tallest count needs', async () => {
		mount();
		await screen.findByText('DOL activities per week');
		const tallest = [...document.querySelectorAll('svg rect')].reduce((a, r) =>
			Number(r.getAttribute('y')) < Number(a.getAttribute('y')) ? r : a,
		);
		const top = Number(tallest.getAttribute('y'));
		const count = [...document.querySelectorAll('svg text')].find((t) => t.textContent === '5');
		const size = Number(count?.getAttribute('font-size'));
		// The count above it still fits inside the chart, with little to spare.
		expect(Number(count?.getAttribute('y'))).toBeGreaterThanOrEqual(size);
		expect(top).toBeLessThanOrEqual(16);
	});
});
