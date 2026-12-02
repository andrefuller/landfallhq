import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from './dialog';

describe('DialogContent', () => {
	it('never grows past the screen: a tall dialog scrolls so Save stays reachable', () => {
		render(
			<Dialog open>
				<DialogContent aria-describedby={undefined}>
					<DialogTitle>Tall</DialogTitle>
				</DialogContent>
			</Dialog>,
		);
		expect(screen.getByRole('dialog')).toHaveClass('max-h-[90dvh]', 'overflow-y-auto');
	});
});
