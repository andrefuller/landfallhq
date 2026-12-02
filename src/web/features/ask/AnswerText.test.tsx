import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnswerText } from './AnswerText';

describe('AnswerText', () => {
	it('renders bold names and a short list', () => {
		const { container } = render(<AnswerText text={'**Two** jobs:\n- A\n- B'} />);
		expect(container.querySelector('b')).toHaveTextContent('Two');
		expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['A', 'B']);
	});

	it('shows markup as text', () => {
		const { container } = render(<AnswerText text="<img src=x>" />);
		expect(container.querySelector('img')).toBeNull();
		expect(screen.getByText('<img src=x>')).toBeInTheDocument();
	});

	it('leaves a URL as plain text, not a link', () => {
		render(<AnswerText text="See https://acme.com/jobs/1 for more." />);
		expect(screen.queryByRole('link')).toBeNull();
		expect(screen.getByText('See https://acme.com/jobs/1 for more.')).toBeInTheDocument();
	});
});
