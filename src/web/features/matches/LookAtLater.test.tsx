import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { LookAtLater } from './LookAtLater';

describe('LookAtLater', () => {
	it('is a full section with its rows, and a one-line link with the count for the phone', async () => {
		render(
			<LookAtLater count={3}>
				<p>rows</p>
			</LookAtLater>,
		);
		expect(screen.getByRole('region', { name: 'Look at later' })).toHaveTextContent('rows');
		const link = screen.getByRole('button', { name: 'Look at later, 3' });
		expect(link.parentElement).not.toHaveClass('hidden');
		await userEvent.click(link);
		expect(screen.queryByRole('button', { name: 'Look at later, 3' })).not.toBeInTheDocument();
	});

	it('starts open when asked to', () => {
		render(
			<LookAtLater count={1} defaultOpen>
				<p>rows</p>
			</LookAtLater>,
		);
		expect(screen.queryByRole('button', { name: /Look at later/ })).not.toBeInTheDocument();
	});
});
