import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';

function setup(onMouseDown?: () => void) {
	render(
		<Tabs defaultValue="a">
			<TabsList>
				<TabsTrigger value="a">A</TabsTrigger>
				<TabsTrigger value="b" onMouseDown={onMouseDown}>
					B
				</TabsTrigger>
			</TabsList>
			<TabsContent value="a">Panel A</TabsContent>
			<TabsContent value="b">Panel B</TabsContent>
		</Tabs>,
	);
}

afterEach(() => vi.restoreAllMocks());

describe('TabsTrigger', () => {
	// Radix focuses the tab from script on mousedown, which Chrome shows with the keyboard ring.
	it('a click focuses the tab without the focus ring, then switches to it', () => {
		const focus = vi.spyOn(HTMLElement.prototype, 'focus');
		const own = vi.fn();
		setup(own);
		const b = screen.getByRole('tab', { name: 'B' });
		fireEvent.mouseDown(b, { button: 0 });
		expect(focus.mock.contexts[0]).toBe(b);
		expect(focus.mock.calls[0]).toEqual([{ focusVisible: false }]);
		expect(b).toHaveFocus();
		expect(own).toHaveBeenCalledOnce();
		expect(b).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByText('Panel B')).toBeVisible();
	});

	it('a ctrl-click or other button neither focuses nor switches', () => {
		const focus = vi.spyOn(HTMLElement.prototype, 'focus');
		setup();
		const b = screen.getByRole('tab', { name: 'B' });
		fireEvent.mouseDown(b, { button: 0, ctrlKey: true });
		fireEvent.mouseDown(b, { button: 2 });
		expect(focus).not.toHaveBeenCalled();
		expect(b).toHaveAttribute('aria-selected', 'false');
	});
});
