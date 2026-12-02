import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { json, mockRoutes } from '../../test-api';
import { matchesResponse, matchItem } from './fixtures';
import { MatchesCard } from './MatchesCard';

const mount = () =>
	render(
		<MemoryRouter>
			<MatchesCard />
		</MemoryRouter>,
	);

describe('MatchesCard', () => {
	it('a failed load says so quietly, and Try again loads the matches', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/matches?limit=200': () =>
				fails
					? json(500, { error: 'boom' })
					: matchesResponse([matchItem({ id: 1, title: 'Staff Engineer' })]),
		});
		mount();
		expect(await screen.findByText("Couldn't load matches.")).toBeInTheDocument();
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('region', { name: 'Matches' })).toBeInTheDocument();
	});

	it('shows the top 3 with a count and a link to /review', async () => {
		mockRoutes({
			'GET /api/matches?limit=200': () =>
				matchesResponse([
					matchItem({
						id: 1,
						title: 'Staff Full Stack Engineer',
						company: 'Kestrel Ads',
						quickFit: 100,
						duplicate: { jobId: 7, status: 'Applied', date: '2026-10-14' },
					}),
					matchItem({ id: 2, title: 'Staff Software Engineer, Platform', quickFit: 90 }),
					matchItem({ id: 3, title: 'Principal Engineer, Payments', quickFit: 78 }),
					matchItem({ id: 4, title: 'Senior Frontend Engineer', quickFit: 75 }),
					matchItem({ id: 5, title: 'Engineering Lead', quickFit: 55, seenOn: '2026-11-04' }),
				]),
		});
		mount();
		const card = await screen.findByRole('region', { name: 'Matches' });
		expect(within(card).getByText('4 new today')).toBeInTheDocument();
		const items = within(card).getAllByRole('listitem');
		expect(items.map((i) => within(i).getByTitle('Quick fit').textContent)).toEqual([
			'100',
			'90',
			'78',
		]);
		expect(
			within(items[0] as HTMLElement).getByText('Already in your pipeline'),
		).toBeInTheDocument();
		expect(
			within(card).getByRole('link', { name: /Staff Software Engineer, Platform/ }),
		).toHaveAttribute('href', '/review#match-2');
		expect(within(card).getByRole('link', { name: 'See all 5 matches' })).toHaveAttribute(
			'href',
			'/review',
		);
	});

	it('stays hidden with no new matches', async () => {
		let asked = false;
		mockRoutes({
			'GET /api/matches?limit=200': () => {
				asked = true;
				return matchesResponse([]);
			},
		});
		const { container } = mount();
		await new Promise((r) => setTimeout(r, 0));
		expect(asked).toBe(true);
		expect(container).toBeEmptyDOMElement();
	});

	it('puts a watched match before alert matches', async () => {
		mockRoutes({
			'GET /api/matches?limit=200': () =>
				matchesResponse([
					matchItem({ id: 1, title: 'Alert role', quickFit: 100 }),
					matchItem({ id: 2, title: 'Watched role', quickFit: 70, watched: true }),
				]),
		});
		mount();
		const card = await screen.findByRole('region', { name: 'Matches' });
		const links = within(card).getAllByRole('link', { name: /role/ });
		expect(links.map((l) => l.getAttribute('href'))).toEqual([
			'/review#match-2',
			'/review#match-1',
		]);
	});
});
