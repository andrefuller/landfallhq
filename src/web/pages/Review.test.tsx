import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { matchItem, reviewResponse } from '../features/matches/fixtures';
import { mockRoutes } from '../test-api';
import { Review } from './Review';

describe('Review', () => {
	it('is the Matches page', async () => {
		mockRoutes({
			'GET /api/matches/facets': () => ({ facets: [] }),
			'GET /api/matches/review': () => reviewResponse([matchItem({ id: 1, title: 'Chef' })]),
		});
		render(
			<MemoryRouter>
				<Review />
			</MemoryRouter>,
		);
		expect(screen.getByRole('heading', { level: 1, name: 'Matches' })).toBeInTheDocument();
		expect(await screen.findByText('Chef')).toBeInTheDocument();
	});
});
