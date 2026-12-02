import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MoveIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockHoverNone } from '../test-api';
import { RowActions } from './row-actions';

const roles = {
	heading: 'Move to',
	items: [
		{ label: 'Staff Engineer · Acme', onSelect: vi.fn(), checked: true },
		{ label: 'EM · Beta', onSelect: vi.fn() },
	],
};
const actions = (edit = vi.fn()) => [
	{ label: 'Move', icon: MoveIcon, menu: roles },
	{ label: 'Edit', icon: PencilIcon, onSelect: edit },
	{ label: 'Delete', icon: Trash2Icon, onSelect: vi.fn(), destructive: true },
];

describe('RowActions', () => {
	it('desktop: every action is reachable by keyboard and named for the fact', async () => {
		const edit = vi.fn();
		render(
			<ul>
				<li className="group">
					Cut deploy time
					<RowActions name="Cut deploy time" actions={actions(edit)} />
				</li>
			</ul>,
		);
		await userEvent.tab();
		expect(screen.getByRole('button', { name: 'Move Cut deploy time' })).toHaveFocus();
		await userEvent.tab();
		await userEvent.keyboard('{Enter}');
		expect(edit).toHaveBeenCalled();
	});

	it('desktop: Move opens a "Move to" menu with the current role checked', async () => {
		render(<RowActions name="Cut deploy time" actions={actions()} />);
		await userEvent.click(screen.getByRole('button', { name: 'Move Cut deploy time' }));
		expect(screen.getByText('Move to')).toBeVisible();
		await userEvent.click(screen.getByRole('menuitemradio', { name: /EM · Beta/ }));
		expect(roles.items[1]?.onSelect).toHaveBeenCalled();
	});

	it('desktop: an open menu keeps its trigger revealed, and the checked item exposes its state', async () => {
		render(<RowActions name="Cut deploy time" actions={actions()} />);
		const trigger = screen.getByRole('button', { name: 'Move Cut deploy time' });
		await userEvent.click(trigger);
		expect(trigger).toHaveAttribute('data-state', 'open');
		expect(trigger.parentElement?.className).toContain('has-[[data-state=open]]:opacity-100');
		expect(screen.getByRole('menuitemradio', { name: /Staff Engineer/ })).toHaveAttribute(
			'aria-checked',
			'true',
		);
		expect(screen.getByRole('menuitemradio', { name: /EM · Beta/ })).toHaveAttribute(
			'aria-checked',
			'false',
		);
		// Plain items stay plain.
		expect(screen.queryByRole('menuitem')).toBeNull();
	});

	it('desktop compact: one ⋯ menu with every action', async () => {
		const edit = vi.fn();
		render(<RowActions name="Size" actions={actions(edit)} compact />);
		expect(screen.queryByRole('button', { name: 'Edit Size' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Actions for Size' }));
		expect(screen.getByText('Move to')).toBeVisible();
		await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
		expect(edit).toHaveBeenCalled();
	});

	describe('touch', () => {
		beforeEach(() => mockHoverNone());

		it('shows one ⋯ that opens a bottom sheet with Move to, Edit, Delete', async () => {
			render(<RowActions name="Cut deploy time" actions={actions()} />);
			expect(screen.queryByRole('button', { name: 'Edit Cut deploy time' })).toBeNull();
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Cut deploy time' }));
			const sheet = screen.getByRole('dialog', { name: 'Cut deploy time' });
			expect(within(sheet).getByText('Move to')).toBeVisible();
			expect(within(sheet).getByRole('button', { name: 'Edit' })).toBeVisible();
			expect(within(sheet).getByRole('button', { name: 'Delete' })).toBeVisible();
			await userEvent.click(within(sheet).getByRole('button', { name: /EM · Beta/ }));
			await waitFor(() => expect(roles.items[1]?.onSelect).toHaveBeenCalled());
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		});

		it('compact makes no difference on touch: one ⋯ opens the sheet with every action', async () => {
			const edit = vi.fn();
			render(<RowActions name="Size" actions={actions(edit)} compact />);
			expect(screen.queryByRole('button', { name: 'Edit Size' })).toBeNull();
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Size' }));
			const sheet = screen.getByRole('dialog', { name: 'Size' });
			expect(within(sheet).getByText('Move to')).toBeVisible();
			await userEvent.click(within(sheet).getByRole('button', { name: 'Edit' }));
			await waitFor(() => expect(edit).toHaveBeenCalled());
		});

		it('marks the checked item as current', async () => {
			render(<RowActions name="Cut deploy time" actions={actions()} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Cut deploy time' }));
			const sheet = screen.getByRole('dialog');
			expect(within(sheet).getByRole('button', { name: /Staff Engineer/ })).toHaveAttribute(
				'aria-current',
				'true',
			);
		});

		it('closes on a downward swipe of more than 60px', async () => {
			render(<RowActions name="Cut deploy time" actions={actions()} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Cut deploy time' }));
			const sheet = screen.getByRole('dialog');
			const start = { clientX: 0, clientY: 100 };
			fireEvent.touchStart(sheet, { touches: [start], changedTouches: [start] });
			fireEvent.touchEnd(sheet, { changedTouches: [{ clientX: 0, clientY: 190 }] });
			await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		});

		it('stays open after a downward swipe of 60px or less', async () => {
			render(<RowActions name="Cut deploy time" actions={actions()} />);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Cut deploy time' }));
			const sheet = screen.getByRole('dialog');
			const start = { clientX: 0, clientY: 100 };
			fireEvent.touchStart(sheet, { touches: [start], changedTouches: [start] });
			fireEvent.touchEnd(sheet, { changedTouches: [{ clientX: 0, clientY: 160 }] });
			await new Promise((r) => setTimeout(r, 50));
			expect(screen.getByRole('dialog')).toBeInTheDocument();
		});

		it('touch targets stay 44px at every width', () => {
			const { unmount } = render(<RowActions name="Size" actions={actions()} />);
			const more = screen.getByRole('button', { name: 'Actions for Size' });
			expect(more.className).toContain('size-11');
			expect(more.className).not.toContain('md:size-8');
			unmount();
			render(
				<RowActions
					name="Size"
					actions={[{ label: 'Edit', icon: PencilIcon, onSelect: vi.fn() }]}
				/>,
			);
			expect(screen.getByRole('button', { name: 'Edit Size' }).className).not.toContain(
				'md:size-8',
			);
		});

		it('a single action shows its own icon, not ⋯', () => {
			render(
				<RowActions
					name="Size"
					actions={[{ label: 'Edit', icon: PencilIcon, onSelect: vi.fn() }]}
				/>,
			);
			expect(screen.getByRole('button', { name: 'Edit Size' })).toBeVisible();
			expect(screen.queryByRole('button', { name: 'Actions for Size' })).toBeNull();
		});
	});
});
