import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Announcer, useAnnounce } from './announce';

let say: (text: string) => void = () => {};
function Speaker() {
	say = useAnnounce();
	return null;
}

describe('Announcer', () => {
	it('speaks the text into one polite live region', () => {
		render(
			<Announcer>
				<Speaker />
			</Announcer>,
		);
		const region = screen.getByTestId('announcer');
		expect(region).toHaveAttribute('aria-live', 'polite');
		expect(region).toBeEmptyDOMElement();
		act(() => say('Offer: Staff Engineer at Acme'));
		expect(region).toHaveTextContent('Offer: Staff Engineer at Acme');
		act(() => say('All caught up'));
		expect(region).toHaveTextContent('All caught up');
	});

	it('is a no-op outside an Announcer', () => {
		render(<Speaker />);
		expect(() => say('Nothing hears this')).not.toThrow();
	});
});
