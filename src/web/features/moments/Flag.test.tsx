import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Flag } from './Flag';

describe('Flag', () => {
	it('draws the planted l small cut, decorative, marked raised or lowered', () => {
		const { container, rerender } = render(<Flag raised />);
		const svg = container.querySelector('svg');
		expect(svg).toHaveAttribute('aria-hidden', 'true');
		expect(svg).toHaveAttribute('data-raised', 'true');
		const [l, flag] = Array.from(container.querySelectorAll('path'));
		// The L takes the text colour (the badge's), the flag the brand flag colour.
		expect(l).toHaveAttribute('d', 'M44.70 14h34V196h132.60V230H44.70z');
		expect(l).toHaveAttribute('fill', 'currentColor');
		expect(flag).toHaveAttribute('fill', 'var(--brand-flag)');
		rerender(<Flag raised={false} />);
		expect(container.querySelector('svg')).toHaveAttribute('data-raised', 'false');
	});
});
