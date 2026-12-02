import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DolWeekResponse } from '../../../shared/api';
import { Announcer } from '../moments/announce';
import { WeekHeader } from './WeekHeader';

const motion = vi.hoisted(() => ({ still: false }));
vi.mock('motion/react', async (original) => ({
	...(await original<typeof import('motion/react')>()),
	useReducedMotion: () => motion.still,
}));

afterEach(() => {
	motion.still = false;
});

const met: DolWeekResponse = {
	week: { start: '2026-11-09', end: '2026-11-15' },
	deadline: 'ok',
	today: '2026-11-12',
	collapseRepeats: false,
	refusedOffers: [],
	rows: [],
	suggested: [],
	earlier: { count: 0, latest: null },
	run: {
		weeks: [
			{ start: '2026-11-02', met: true, current: false },
			{ start: '2026-11-09', met: true, current: true },
		],
		inARow: 1,
	},
	summary: {
		ws5Rows: [],
		count: 3,
		reportedWork: false,
		met: true,
		sameDay: false,
		repeats: [],
		suggested: [],
	},
};

function mount(data: DolWeekResponse = met, onWeek: (d: string) => void = () => {}) {
	render(
		<Announcer>
			<WeekHeader data={data} required={3} onWeek={onWeek} />
		</Announcer>,
	);
	return screen.getByRole('img', { name: '3 of 3 activities logged' });
}

describe('WeekHeader ring', () => {
	it('with Reduce Motion shows the end state at once, and still says it', async () => {
		motion.still = true;
		const ring = mount();
		expect(ring).toHaveAttribute('data-celebrate', 'false');
		expect(screen.getByText('3/3')).toBeInTheDocument();
		expect(screen.getByText('Requirement met')).toBeInTheDocument();
		expect(screen.getByText('Met this week.')).toBeInTheDocument();
		expect(screen.getByRole('img', { name: '2 of the last 2 weeks met' })).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByTestId('announcer')).toHaveTextContent('Requirement met, 1 week in a row'),
		);
		expect(localStorage.getItem('lf_moment:ring:2026-11-09')).not.toBeNull();
	});

	it('starts one short in amber, and Escape skips to the end', () => {
		const ring = mount();
		expect(ring).toHaveAttribute('data-celebrate', 'true');
		expect(screen.getByText('2/3')).toBeInTheDocument();
		expect(screen.queryByText('Met this week.')).not.toBeInTheDocument();
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(ring).toHaveAttribute('data-celebrate', 'false');
		expect(screen.getByText('3/3')).toBeInTheDocument();
		expect(screen.getByText('Met this week.')).toBeInTheDocument();
	});

	it('a tap skips to the end', () => {
		const ring = mount();
		fireEvent.click(ring);
		expect(ring).toHaveAttribute('data-celebrate', 'false');
		expect(screen.getByText('Requirement met')).toBeInTheDocument();
	});

	it('a tap on ‹ navigates without skipping the ring', () => {
		const onWeek = vi.fn();
		const ring = mount(met, onWeek);
		fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
		expect(onWeek).toHaveBeenCalledWith('2026-11-08');
		expect(ring).toHaveAttribute('data-celebrate', 'true');
		expect(screen.getByText('2/3')).toBeInTheDocument();
	});

	it('on the last day, the deadline slot stays empty until the met step, never "0 days left"', () => {
		const ring = mount({ ...met, today: '2026-11-15' });
		expect(ring).toHaveAttribute('data-celebrate', 'true');
		expect(screen.queryByText(/days? left/)).not.toBeInTheDocument();
		expect(screen.queryByText('Last day')).not.toBeInTheDocument();
		expect(screen.queryByText('Requirement met')).not.toBeInTheDocument();
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(screen.getByText('Requirement met')).toBeInTheDocument();
	});
});
