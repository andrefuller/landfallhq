import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DolRun } from '../../../shared/api';
import { WeekStrip, weekLabel } from './WeekStrip';

const SEVEN: DolRun['weeks'] = [
	{ start: '2026-09-28', met: true, current: false },
	{ start: '2026-10-05', met: false, current: false },
	{ start: '2026-10-12', met: true, current: false },
	{ start: '2026-10-19', met: true, current: false },
	{ start: '2026-10-26', met: true, current: false },
	{ start: '2026-11-02', met: true, current: false },
	{ start: '2026-11-09', met: true, current: true },
];

describe('WeekStrip', () => {
	it('labels weeks by their start, oldest left, with a text alternative', () => {
		render(<WeekStrip weeks={SEVEN} />);
		const strip = screen.getByRole('img', { name: '6 of the last 7 weeks met' });
		expect(strip).toHaveTextContent('S28O5O12O19O26N2N9');
		expect(weekLabel('2026-11-09')).toBe('N9');
		expect(weekLabel('2026-01-05')).toBe('J5');
	});

	it('draws a missed week as an empty dashed square and a met week filled', () => {
		const { container } = render(<WeekStrip weeks={SEVEN} />);
		const squares = container.querySelectorAll('[data-week]');
		expect(squares[1]).toHaveAttribute('data-met', 'false');
		expect(squares[1]?.querySelector('i')).toHaveClass('border-dashed');
		expect(squares[0]?.querySelector('i')).toHaveClass('bg-primary');
		expect(squares[0]?.querySelector('i')).not.toHaveClass('border-dashed');
	});

	it("this week's square waits unfilled while pending, then fills", () => {
		const { container, rerender } = render(<WeekStrip weeks={SEVEN} pending />);
		const now = () => container.querySelector('[data-week="2026-11-09"] i');
		expect(now()).not.toHaveClass('bg-primary');
		expect(now()).toHaveClass('border-warn');
		rerender(<WeekStrip weeks={SEVEN} />);
		expect(now()).toHaveClass('bg-primary');
	});
});
