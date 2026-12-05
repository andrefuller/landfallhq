import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Sheet, SheetContent, SheetTitle } from './sheet';

describe('Sheet', () => {
	it('every side panel slides in quickly, in 200 ms, and out in 150 ms, easing out', () => {
		render(
			<Sheet open>
				<SheetContent aria-describedby={undefined}>
					<SheetTitle>Panel</SheetTitle>
				</SheetContent>
			</Sheet>,
		);
		const panel = screen.getByRole('dialog');
		expect(panel).toHaveClass(
			'data-[state=open]:slide-in-from-right',
			'data-[state=open]:duration-200',
			'data-[state=closed]:duration-150',
			'ease-out',
		);
		expect(panel).not.toHaveClass('data-[state=open]:duration-500', 'ease-in-out');
	});
});
