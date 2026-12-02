import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { InfoTip } from './tip';

describe('InfoTip', () => {
	it('opens by keyboard focus and closes on Escape', async () => {
		render(<InfoTip label="About provider keys">Keys are stored encrypted.</InfoTip>);
		await userEvent.tab();
		expect(screen.getByRole('button', { name: 'About provider keys' })).toHaveFocus();
		expect(await screen.findByRole('tooltip')).toHaveTextContent('Keys are stored encrypted.');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
	});

	it('describes the trigger by the tooltip and does not claim a dialog popup', async () => {
		render(<InfoTip label="About y">Hint text</InfoTip>);
		const trigger = screen.getByRole('button', { name: 'About y' });
		await userEvent.tab();
		const tip = await screen.findByRole('tooltip');
		expect(tip.id).not.toBe('');
		expect(trigger).toHaveAttribute('aria-describedby', tip.id);
		expect(trigger).not.toHaveAttribute('aria-haspopup', 'dialog');
	});

	it('opens on tap and keeps focus on the trigger', async () => {
		render(<InfoTip label="About x">Hint</InfoTip>);
		await userEvent.click(screen.getByRole('button', { name: 'About x' }));
		expect(await screen.findByRole('tooltip')).toHaveTextContent('Hint');
		expect(screen.getByRole('button', { name: 'About x' })).toHaveFocus();
	});
});

describe('InfoTip (WCAG 1.4.13)', () => {
	it('stays open while the pointer moves from the trigger onto the tip, and closes after it leaves both', async () => {
		render(<InfoTip label="About x">Hover me</InfoTip>);
		const trigger = screen.getByRole('button', { name: 'About x' });
		await userEvent.hover(trigger);
		const tip = await screen.findByRole('tooltip');
		await userEvent.unhover(trigger);
		await userEvent.hover(tip);
		await new Promise((r) => setTimeout(r, 300));
		expect(screen.getByRole('tooltip')).toBeInTheDocument();
		await userEvent.unhover(tip);
		await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
	});

	it('reopens by keyboard after Escape, with Enter or Space on the focused button', async () => {
		render(<InfoTip label="About x">Hint</InfoTip>);
		await userEvent.tab();
		await screen.findByRole('tooltip');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
		await userEvent.keyboard('{Enter}');
		expect(await screen.findByRole('tooltip')).toHaveTextContent('Hint');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
		await userEvent.keyboard(' ');
		expect(await screen.findByRole('tooltip')).toHaveTextContent('Hint');
	});

	it('a mouse click on an open tip keeps it open, however long after it opened', async () => {
		// One user keeps the pointer where it is, so the second click has no pointerenter before it.
		const user = userEvent.setup();
		render(<InfoTip label="About x">Hint</InfoTip>);
		const trigger = screen.getByRole('button', { name: 'About x' });
		await user.click(trigger);
		await screen.findByRole('tooltip');
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
		await user.click(trigger);
		await new Promise((r) => setTimeout(r, 50));
		expect(screen.getByRole('tooltip')).toBeInTheDocument();
	});

	it('never points aria-controls at an element that is not there', async () => {
		render(<InfoTip label="About x">Hint</InfoTip>);
		const trigger = screen.getByRole('button', { name: 'About x' });
		const dangling = () => {
			const id = trigger.getAttribute('aria-controls');
			return id !== null && document.getElementById(id) === null;
		};
		expect(dangling()).toBe(false);
		await userEvent.tab();
		await screen.findByRole('tooltip');
		expect(dangling()).toBe(false);
	});
});
