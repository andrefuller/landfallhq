import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { COMPANY_EDIT, EditDot, FACT_EDIT } from './edit-dot';

describe('EditDot', () => {
	it('is a button named by its text, which its tooltip shows', async () => {
		render(<EditDot text={FACT_EDIT} />);
		const dot = screen.getByRole('button', { name: FACT_EDIT });
		expect(dot.className).toContain('size-11');
		await userEvent.hover(dot);
		expect(await screen.findByRole('tooltip')).toHaveTextContent(FACT_EDIT);
	});

	it('opens by keyboard too', async () => {
		render(<EditDot text={COMPANY_EDIT} />);
		await userEvent.tab();
		expect(await screen.findByRole('tooltip')).toHaveTextContent(COMPANY_EDIT);
	});
});
