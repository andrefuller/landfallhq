import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockHoverNone } from '../test-api';
import { ActionMenu, type MenuGroup } from './action-menu';

const logoGroup = (): MenuGroup => ({
	heading: 'Logo · yours',
	info: 'You supplied this logo. Refresh never replaces it.',
	items: [
		{ label: 'Upload a different logo', onSelect: vi.fn() },
		{ label: 'Remove logo', onSelect: vi.fn(), destructive: true },
	],
});

// Two roles with the same label (a boomerang hire): each keeps its own handler.
const twins = (): MenuGroup => ({
	heading: 'Move to',
	items: [
		{ label: 'Engineer · Acme', onSelect: vi.fn() },
		{ label: 'Engineer · Acme', onSelect: vi.fn() },
	],
});

describe('ActionMenu', () => {
	describe('desktop', () => {
		it("shows a heading's info as visible text and describes the group's items with it", async () => {
			render(<ActionMenu label="Actions for Acme" groups={[logoGroup()]} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Acme' }));
			const menu = screen.getByRole('menu');
			expect(
				within(menu).getByText('You supplied this logo. Refresh never replaces it.'),
			).toBeVisible();
			expect(
				within(menu).getByRole('menuitem', { name: 'Remove logo' }),
			).toHaveAccessibleDescription('You supplied this logo. Refresh never replaces it.');
			// No focus-trapped ⓘ button the keyboard can't reach.
			expect(within(menu).queryByRole('button', { name: /About Logo/ })).toBeNull();
		});

		it('items with the same label each render and keep their own handler', async () => {
			const error = vi.spyOn(console, 'error').mockImplementation(() => {});
			const group = twins();
			render(<ActionMenu label="Move" groups={[group]} />);
			await userEvent.click(screen.getByRole('button', { name: 'Move' }));
			const items = screen.getAllByRole('menuitem', { name: 'Engineer · Acme' });
			expect(items).toHaveLength(2);
			await userEvent.click(items[1] as HTMLElement);
			expect(group.items[1]?.onSelect).toHaveBeenCalled();
			expect(group.items[0]?.onSelect).not.toHaveBeenCalled();
			expect(error.mock.calls.flat().join(' ')).not.toMatch(/same key/);
			error.mockRestore();
		});
	});

	describe('touch', () => {
		beforeEach(() => mockHoverNone());

		it('the sheet body scrolls inside 85dvh and clears the home indicator', async () => {
			render(<ActionMenu label="Actions for Acme" groups={[logoGroup()]} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Acme' }));
			const sheet = screen.getByRole('dialog');
			expect(sheet.className).toContain('max-h-[85dvh]');
			expect(sheet.className).toContain('pb-[max(1rem,env(safe-area-inset-bottom))]');
			const body = within(sheet)
				.getByRole('button', { name: 'Remove logo' })
				.closest('[data-slot=action-sheet-body]');
			expect(body?.className).toContain('overflow-y-auto');
		});

		it('a downward swipe does not close the sheet while its list is scrolled', async () => {
			render(<ActionMenu label="Actions for Acme" groups={[logoGroup()]} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Acme' }));
			const sheet = screen.getByRole('dialog');
			const body = sheet.querySelector('[data-slot=action-sheet-body]') as HTMLElement;
			Object.defineProperty(body, 'scrollTop', { configurable: true, value: 120 });
			const start = { clientX: 0, clientY: 100 };
			fireEvent.touchStart(body, { touches: [start], changedTouches: [start] });
			fireEvent.touchEnd(body, { changedTouches: [{ clientX: 0, clientY: 190 }] });
			await new Promise((r) => setTimeout(r, 50));
			expect(screen.getByRole('dialog')).toBeInTheDocument();
			// Back at the top, the same swipe closes it.
			Object.defineProperty(body, 'scrollTop', { configurable: true, value: 0 });
			fireEvent.touchStart(body, { touches: [start], changedTouches: [start] });
			fireEvent.touchEnd(body, { changedTouches: [{ clientX: 0, clientY: 190 }] });
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		});

		it('keeps the ⓘ for heading info in the sheet', async () => {
			render(<ActionMenu label="Actions for Acme" groups={[logoGroup()]} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Acme' }));
			expect(
				within(screen.getByRole('dialog')).getByRole('button', { name: 'About Logo · yours' }),
			).toBeVisible();
		});

		it('items with the same label each render', async () => {
			const error = vi.spyOn(console, 'error').mockImplementation(() => {});
			render(<ActionMenu label="Move" groups={[twins()]} />);
			await userEvent.click(screen.getByRole('button', { name: 'Move' }));
			expect(
				within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Engineer · Acme' }),
			).toHaveLength(2);
			expect(error.mock.calls.flat().join(' ')).not.toMatch(/same key/);
			error.mockRestore();
		});

		it('runs a picked item after the sheet has closed, so its focus is not taken back', async () => {
			const other = document.createElement('input');
			other.setAttribute('aria-label', 'Elsewhere');
			document.body.append(other);
			const onSelect = vi.fn(() => other.focus());
			render(<ActionMenu label="Actions" groups={[{ items: [{ label: 'Go', onSelect }] }]} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
			await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Go' }));
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
			await waitFor(() => expect(onSelect).toHaveBeenCalledOnce());
			await new Promise((r) => setTimeout(r, 50));
			expect(other).toHaveFocus();
			other.remove();
		});

		it('an item that moves no focus leaves it back on the trigger', async () => {
			const onSelect = vi.fn();
			render(<ActionMenu label="Actions" groups={[{ items: [{ label: 'Go', onSelect }] }]} />);
			const trigger = screen.getByRole('button', { name: 'Actions' });
			await userEvent.click(trigger);
			await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Go' }));
			await waitFor(() => expect(onSelect).toHaveBeenCalledOnce());
			await waitFor(() => expect(trigger).toHaveFocus());
		});
	});
});
