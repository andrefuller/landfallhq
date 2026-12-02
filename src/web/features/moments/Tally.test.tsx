import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TALLY_MS, Tally } from './Tally';

const motion = vi.hoisted(() => ({ still: false }));
vi.mock('motion/react', async (original) => ({
	...(await original<typeof import('motion/react')>()),
	useReducedMotion: () => motion.still,
}));

afterEach(() => {
	motion.still = false;
	vi.useRealTimers();
});

const tally = () => screen.getByRole('region', { name: 'All caught up' });
const stat = (label: string) => screen.getByText(label).parentElement;

describe('Tally', () => {
	it('shows All caught up, reviewed = saved + dismissed, and when new matches come', () => {
		render(<Tally counts={{ saved: 3, dismissed: 11 }} play={false} />);
		expect(stat('reviewed')).toHaveTextContent('14');
		expect(stat('saved')).toHaveTextContent('3');
		expect(stat('dismissed')).toHaveTextContent('11');
		expect(screen.getByText('New matches come in tomorrow morning.')).toBeInTheDocument();
		expect(tally()).toHaveAttribute('data-state', 'done');
	});

	it('plays for about 1.1 s, then rests', async () => {
		vi.useFakeTimers();
		render(<Tally counts={{ saved: 1, dismissed: 2 }} play />);
		expect(tally()).toHaveAttribute('data-state', 'playing');
		await act(() => vi.advanceTimersByTimeAsync(TALLY_MS - 1));
		expect(tally()).toHaveAttribute('data-state', 'playing');
		await act(() => vi.advanceTimersByTimeAsync(1));
		expect(tally()).toHaveAttribute('data-state', 'done');
		expect(TALLY_MS).toBeLessThanOrEqual(1200);
	});

	it('a tap or Escape skips to the end state', () => {
		vi.useFakeTimers();
		const { unmount } = render(<Tally counts={{ saved: 1, dismissed: 2 }} play />);
		fireEvent.click(tally());
		expect(tally()).toHaveAttribute('data-state', 'done');
		unmount();
		render(<Tally counts={{ saved: 1, dismissed: 2 }} play />);
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(tally()).toHaveAttribute('data-state', 'done');
	});

	it('with Reduce Motion shows the end state at once, numbers included', () => {
		motion.still = true;
		render(<Tally counts={{ saved: 1, dismissed: 2 }} play />);
		expect(tally()).toHaveAttribute('data-state', 'done');
		expect(stat('reviewed')).toHaveTextContent('3');
	});

	it('without numbers (the tally failed to load) still says All caught up', () => {
		render(<Tally counts={null} play={false} />);
		expect(tally()).toBeInTheDocument();
		expect(screen.queryByText('reviewed')).not.toBeInTheDocument();
	});
});
