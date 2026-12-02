import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Breakdown } from './Breakdown';

const parts = {
	title: { points: 55, max: 55, note: 'Title matches' },
	location: {
		points: 0,
		max: 20,
		note: 'Not remote, not one of your places',
		status: 'outside' as const,
	},
	level: { points: 15, max: 15, note: 'Staff level' },
	pipeline: { points: 10, max: 10, note: 'Company in your pipeline' },
};

describe('Breakdown', () => {
	it('lists the four parts as points/max and note', () => {
		render(<Breakdown breakdown={parts} />);
		expect(screen.getAllByRole('listitem')).toHaveLength(4);
		expect(screen.getByText('Title 55/55 Title matches')).toBeInTheDocument();
		expect(
			screen.getByText('Location 0/20 Not remote, not one of your places'),
		).toBeInTheDocument();
		expect(screen.getByText('Level 15/15 Staff level')).toBeInTheDocument();
		expect(screen.getByText('Company 10/10 Company in your pipeline')).toBeInTheDocument();
	});
});
