import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Wordmark } from './Wordmark';

describe('Wordmark (the lockup)', () => {
	it('is one image named landfall HQ, with the mark as the first l of the outlined word', () => {
		const { container } = render(<Wordmark className="h-7" />);
		const svg = screen.getByRole('img', { name: 'landfall HQ' });
		expect(svg.tagName.toLowerCase()).toBe('svg');
		expect(svg).toHaveClass('h-7');
		// Outlined letters, no live text: it looks the same without the font.
		expect(container.querySelector('text')).toBeNull();
		// The l: a stem with a foot as long as the mark's ground, and the flag at its top.
		expect(container.querySelectorAll('[data-part="mark"]')).toHaveLength(1);
		expect(container.querySelector('[data-part="mark"]')).toHaveAttribute(
			'd',
			'M7.92 0V-104H21.42V-13.5H74.07V0z',
		);
		// The l and the word take the text colour; the flag and HQ the brand flag colour.
		expect(container.querySelector('[data-part="mark"]')).toHaveAttribute('fill', 'currentColor');
		expect(container.querySelector('[data-part="word"]')).toHaveAttribute('fill', 'currentColor');
		expect(container.querySelector('[data-part="flag"]')).toHaveAttribute(
			'fill',
			'var(--brand-flag)',
		);
		expect(container.querySelector('[data-part="hq"]')).toHaveAttribute(
			'fill',
			'var(--brand-flag)',
		);
		// The box holds the Q's tail, 10.8 below the baseline.
		expect(svg).toHaveAttribute('viewBox', '0 -107 665 118');
	});
});
