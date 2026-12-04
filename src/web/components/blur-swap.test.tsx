import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SWAP_MS } from '@/lib/motion-timing';
import { BlurSwap } from './blur-swap';

const motion = vi.hoisted(() => ({ still: false, calls: 0 }));
vi.mock('motion/react', async (actual) => ({
	...(await actual<typeof import('motion/react')>()),
	useReducedMotion: () => {
		motion.calls++;
		return motion.still;
	},
}));

afterEach(() => {
	motion.still = false;
	vi.useRealTimers();
});

describe('BlurSwap', () => {
	it('keeps the old content, hidden from screen readers, while the new one fades in', () => {
		vi.useFakeTimers();
		const { rerender } = render(<BlurSwap swapKey="a">Applied</BlurSwap>);
		rerender(<BlurSwap swapKey="b">Recruiter Screen</BlurSwap>);
		const old = screen.getByText('Applied');
		expect(old.closest('[aria-hidden="true"]')).not.toBeNull();
		expect(screen.getByText('Recruiter Screen').closest('[aria-hidden="true"]')).toBeNull();
		act(() => vi.advanceTimersByTime(SWAP_MS));
		expect(screen.queryByText('Applied')).toBeNull();
		expect(screen.getByText('Recruiter Screen')).toBeInTheDocument();
	});

	it('the same key just updates its content', () => {
		const { rerender } = render(<BlurSwap swapKey="a">One</BlurSwap>);
		rerender(<BlurSwap swapKey="a">Two</BlurSwap>);
		expect(screen.queryByText('One')).toBeNull();
		expect(screen.getByText('Two')).toBeInTheDocument();
	});

	it('swaps at once with Reduce Motion', () => {
		motion.still = true;
		const { rerender } = render(<BlurSwap swapKey="a">Applied</BlurSwap>);
		rerender(<BlurSwap swapKey="b">Recruiter Screen</BlurSwap>);
		expect(screen.queryByText('Applied')).toBeNull();
	});

	it('swaps at once when told to stay quiet', () => {
		const { rerender } = render(<BlurSwap swapKey="a">Applied</BlurSwap>);
		rerender(
			<BlurSwap swapKey="b" quiet>
				Offer
			</BlurSwap>,
		);
		expect(screen.queryByText('Applied')).toBeNull();
	});

	it('renders once when its parent re-renders with the same key', () => {
		const { rerender } = render(<BlurSwap swapKey="a">{<b>Applied</b>}</BlurSwap>);
		motion.calls = 0;
		rerender(<BlurSwap swapKey="a">{<b>Applied</b>}</BlurSwap>);
		expect(motion.calls).toBe(1);
	});
});
