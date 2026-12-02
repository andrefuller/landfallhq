import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSwipe } from './useSwipe';

function Box({ onLeft, onRight }: { onLeft?: () => void; onRight?: () => void }) {
	const { ref, dx } = useSwipe({ onLeft, onRight });
	return (
		<div ref={ref} data-testid="box" data-dx={dx}>
			x
		</div>
	);
}

const pt = (clientX: number, clientY: number) => [{ identifier: 1, clientX, clientY }];
const start = (el: Element, x: number, y = 0) =>
	fireEvent.touchStart(el, { touches: pt(x, y), changedTouches: pt(x, y) });
/** Returns false when the move was default-prevented (the page doesn't scroll). */
const move = (el: Element, x: number, y = 0) =>
	fireEvent.touchMove(el, { touches: pt(x, y), changedTouches: pt(x, y), cancelable: true });
const end = (el: Element, x: number, y = 0) =>
	fireEvent.touchEnd(el, { touches: [], changedTouches: pt(x, y) });

describe('useSwipe', () => {
	it('calls onRight past the threshold and onLeft the other way', () => {
		const onLeft = vi.fn();
		const onRight = vi.fn();
		render(<Box onLeft={onLeft} onRight={onRight} />);
		const b = screen.getByTestId('box');
		start(b, 0);
		move(b, 120);
		expect(b).toHaveAttribute('data-dx', '120');
		end(b, 120);
		expect(onRight).toHaveBeenCalledTimes(1);
		expect(b).toHaveAttribute('data-dx', '0');
		start(b, 200);
		move(b, 80);
		end(b, 80);
		expect(onLeft).toHaveBeenCalledTimes(1);
	});

	// iPhone Safari cancels a gesture once it starts scrolling the page; stopping the scroll on a
	// sideways drag is what keeps the swipe alive on the phone.
	it('stops the page scrolling once the drag is sideways, not before', () => {
		render(<Box onRight={vi.fn()} />);
		const b = screen.getByTestId('box');
		start(b, 0);
		expect(move(b, 4, 1)).toBe(true);
		expect(move(b, 40, 6)).toBe(false);
		expect(move(b, 120, 30)).toBe(false);
		expect(b).toHaveAttribute('data-dx', '120');
	});

	it('springs back short of the threshold, and on a cancel', () => {
		const onRight = vi.fn();
		render(<Box onRight={onRight} />);
		const b = screen.getByTestId('box');
		start(b, 0);
		move(b, 60);
		end(b, 60);
		expect(onRight).not.toHaveBeenCalled();
		expect(b).toHaveAttribute('data-dx', '0');
		start(b, 0);
		move(b, 120);
		fireEvent.touchCancel(b, { touches: [], changedTouches: pt(120, 0) });
		expect(b).toHaveAttribute('data-dx', '0');
		end(b, 120);
		expect(onRight).not.toHaveBeenCalled();
	});

	it('lets go of a gesture that starts vertical, and leaves it to scroll', () => {
		const onRight = vi.fn();
		render(<Box onRight={onRight} />);
		const b = screen.getByTestId('box');
		start(b, 0);
		expect(move(b, 8, 40)).toBe(true);
		expect(move(b, 120, 40)).toBe(true);
		expect(b).toHaveAttribute('data-dx', '0');
		end(b, 120, 40);
		expect(onRight).not.toHaveBeenCalled();
	});

	it('treats a drag the browser is already scrolling as a scroll', () => {
		const onRight = vi.fn();
		render(<Box onRight={onRight} />);
		const b = screen.getByTestId('box');
		start(b, 0);
		fireEvent.touchMove(b, { touches: pt(120, 0), changedTouches: pt(120, 0), cancelable: false });
		expect(b).toHaveAttribute('data-dx', '0');
		end(b, 120);
		expect(onRight).not.toHaveBeenCalled();
	});

	it('ignores a second finger and does not move toward a direction with no handler', () => {
		const onRight = vi.fn();
		render(<Box onRight={onRight} />);
		const b = screen.getByTestId('box');
		fireEvent.touchStart(b, {
			touches: [...pt(0, 0), { identifier: 2, clientX: 50, clientY: 0 }],
			changedTouches: pt(0, 0),
		});
		move(b, 120);
		end(b, 120);
		expect(onRight).not.toHaveBeenCalled();
		start(b, 100);
		move(b, 0);
		expect(b).toHaveAttribute('data-dx', '0');
	});
});
