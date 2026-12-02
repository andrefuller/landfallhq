import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLayoutEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Chip, Suggestion } from '../lib/chips';
import { ChipSearch } from './chip-search';

const stripe: Suggestion = {
	kind: 'company',
	kindLabel: 'Company',
	value: 'stripe',
	label: 'Stripe',
	count: 3,
};
const strike: Suggestion = {
	kind: 'status',
	kindLabel: 'Status',
	value: 'applied',
	label: 'Applied',
	count: 1,
};
const stripeChip: Chip = {
	kind: 'company',
	kindLabel: 'Company',
	value: 'stripe',
	label: 'Stripe',
};

function setup(props: Partial<React.ComponentProps<typeof ChipSearch>> = {}) {
	const onChipsChange = vi.fn();
	const onTextChange = vi.fn();
	render(
		<ChipSearch
			label="Search jobs"
			chips={[]}
			text="st"
			suggestions={[stripe, strike]}
			onChipsChange={onChipsChange}
			onTextChange={onTextChange}
			{...props}
		/>,
	);
	return { onChipsChange, onTextChange };
}

/** Owns the text like the pages do, so typing reaches the input. */
function Stateful() {
	const [text, setText] = useState('st');
	return (
		<>
			<ChipSearch
				label="Search jobs"
				chips={[]}
				text={text}
				suggestions={[stripe, strike]}
				onChipsChange={vi.fn()}
				onTextChange={setText}
			/>
			<button type="button">Elsewhere</button>
		</>
	);
}

/** Refs left pointing at nothing, seen by Probe. */
const broken: string[] = [];
/** Runs after each commit, before the box's own effects: it sees every rendered state. */
function Probe() {
	useLayoutEffect(() => {
		const input = screen.getByRole('combobox');
		for (const attr of ['aria-controls', 'aria-activedescendant']) {
			const ref = input.getAttribute(attr);
			if (ref && !document.getElementById(ref)) broken.push(`${attr}=${ref}`);
		}
	});
	return null;
}

describe('ChipSearch', () => {
	it('lists suggestions with kind and count; ArrowDown + Enter adds the chip and clears the text', async () => {
		const { onChipsChange, onTextChange } = setup();
		const input = screen.getByRole('combobox', { name: 'Search jobs' });
		expect(input).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getAllByRole('option')).toHaveLength(2);
		expect(screen.getByText('Company')).toBeInTheDocument();
		expect(screen.getByText('3')).toBeInTheDocument();
		await userEvent.type(input, '{ArrowDown}{Enter}');
		expect(onChipsChange).toHaveBeenCalledWith([
			{ kind: 'company', kindLabel: 'Company', value: 'stripe', label: 'Stripe' },
		]);
		expect(onTextChange).toHaveBeenLastCalledWith('');
	});

	it('ArrowDown from the first option moves to the second, ArrowUp back', async () => {
		const { onChipsChange } = setup();
		const input = screen.getByRole('combobox');
		await userEvent.type(input, '{ArrowDown}{ArrowDown}');
		expect(input).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[1]?.id);
		await userEvent.type(input, '{ArrowUp}{Enter}');
		expect(onChipsChange.mock.calls[0]?.[0][0].value).toBe('stripe');
	});

	it('adds no chip when onPick handles the pick', async () => {
		const onPick = vi.fn().mockReturnValue(true);
		const { onChipsChange } = setup({ onPick });
		await userEvent.click(screen.getByRole('option', { name: /Stripe/ }));
		expect(onPick).toHaveBeenCalledWith(stripe);
		expect(onChipsChange).not.toHaveBeenCalled();
	});

	it('removes the last chip on Backspace in an empty input, and a chip by its button', async () => {
		const other: Chip = { kind: 'status', kindLabel: 'Status', value: 'applied', label: 'Applied' };
		const { onChipsChange } = setup({ chips: [stripeChip, other], text: '', suggestions: [] });
		await userEvent.type(screen.getByRole('combobox'), '{Backspace}');
		expect(onChipsChange).toHaveBeenLastCalledWith([stripeChip]);
		await userEvent.click(screen.getByRole('button', { name: 'Remove Company: Stripe' }));
		expect(onChipsChange).toHaveBeenLastCalledWith([other]);
	});

	it('hides the listbox on Escape', async () => {
		setup();
		await userEvent.type(screen.getByRole('combobox'), '{Escape}');
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('hides the listbox on blur and keeps the text; typing again shows it', async () => {
		render(<Stateful />);
		const input = screen.getByRole('combobox');
		await userEvent.click(input);
		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Elsewhere' }));
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
		expect(input).toHaveValue('st');
		expect(input).toHaveAttribute('aria-expanded', 'false');
		await userEvent.type(input, 'r');
		expect(screen.getByRole('listbox')).toBeInTheDocument();
	});

	it('hides the listbox on Enter with no option highlighted, adding no chip', async () => {
		const { onChipsChange } = setup();
		await userEvent.type(screen.getByRole('combobox'), '{Enter}');
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
		expect(onChipsChange).not.toHaveBeenCalled();
	});

	it('still picks an option by click while the input has focus', async () => {
		const { onChipsChange } = setup();
		await userEvent.click(screen.getByRole('combobox'));
		await userEvent.click(screen.getByRole('option', { name: /Stripe/ }));
		expect(onChipsChange).toHaveBeenCalledWith([stripeChip]);
	});

	it('shows the count and Clear empties chips and text', async () => {
		const { onChipsChange, onTextChange } = setup({
			chips: [stripeChip],
			suggestions: [],
			count: { shown: 2, total: 10, noun: 'jobs' },
		});
		expect(screen.getByText('2 of 10 jobs')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
		expect(onChipsChange).toHaveBeenCalledWith([]);
		expect(onTextChange).toHaveBeenCalledWith('');
	});

	it('a null count shows Clear without numbers', () => {
		setup({ suggestions: [], count: null });
		expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument();
		expect(screen.queryByText(/ of /)).not.toBeInTheDocument();
	});

	it('renders no count line or Clear without a count', () => {
		setup({ suggestions: [] });
		expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
	});

	it('uses a 16px input on phones', () => {
		setup();
		expect(screen.getByRole('combobox')).toHaveClass('text-body');
	});

	it('keeps the active option and closed state when re-rendered with an equal new suggestions array', async () => {
		const props = {
			label: 'Search jobs',
			chips: [],
			text: 'st',
			onChipsChange: vi.fn(),
			onTextChange: vi.fn(),
		};
		const { rerender } = render(
			<ChipSearch {...props} suggestions={[{ ...stripe }, { ...strike }]} />,
		);
		const input = screen.getByRole('combobox');
		await userEvent.type(input, '{ArrowDown}{ArrowDown}');
		const activeId = input.getAttribute('aria-activedescendant');
		expect(activeId).toBeTruthy();
		rerender(<ChipSearch {...props} suggestions={[{ ...stripe }, { ...strike }]} />);
		expect(input).toHaveAttribute('aria-activedescendant', activeId);
		await userEvent.type(input, '{Escape}');
		rerender(<ChipSearch {...props} suggestions={[{ ...stripe }, { ...strike }]} />);
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('ArrowDown wraps from the last option to the first; ArrowUp from nothing goes to the last', async () => {
		setup();
		const input = screen.getByRole('combobox');
		const ids = () => screen.getAllByRole('option').map((o) => o.id);
		await userEvent.type(input, '{ArrowUp}');
		expect(input).toHaveAttribute('aria-activedescendant', ids()[1]);
		await userEvent.type(input, '{ArrowDown}');
		expect(input).toHaveAttribute('aria-activedescendant', ids()[0]);
		await userEvent.type(input, '{ArrowUp}{ArrowUp}{ArrowDown}{ArrowDown}');
		expect(input).toHaveAttribute('aria-activedescendant', ids()[0]);
	});

	it('Escape closes the list and an arrow key opens it again', async () => {
		setup();
		const input = screen.getByRole('combobox');
		await userEvent.type(input, '{Escape}');
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
		await userEvent.type(input, '{ArrowDown}');
		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await userEvent.type(input, '{Escape}{ArrowUp}');
		expect(screen.getByRole('listbox')).toBeInTheDocument();
		expect(input).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[1]?.id);
	});

	it('Enter with nothing highlighted keeps the typed text', async () => {
		const { onTextChange } = setup();
		await userEvent.type(screen.getByRole('combobox'), '{Enter}');
		expect(onTextChange).not.toHaveBeenCalled();
	});

	it('does not add a chip that is already in the box', async () => {
		const { onChipsChange, onTextChange } = setup({ chips: [stripeChip] });
		await userEvent.click(screen.getByRole('option', { name: /Stripe/ }));
		expect(onChipsChange).not.toHaveBeenCalled();
		expect(onTextChange).toHaveBeenLastCalledWith('');
	});

	it('sets aria-controls only while the list is shown', async () => {
		setup();
		const input = screen.getByRole('combobox');
		expect(input).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
		await userEvent.type(input, '{Escape}');
		expect(input).not.toHaveAttribute('aria-controls');
	});

	it('never points aria-controls or aria-activedescendant at an element not in the page', async () => {
		broken.length = 0;
		const props = {
			label: 'Search jobs',
			chips: [],
			onChipsChange: vi.fn(),
			onTextChange: vi.fn(),
		};
		const view = (text: string, suggestions: Suggestion[]) => (
			<>
				<ChipSearch {...props} text={text} suggestions={suggestions} />
				<Probe />
			</>
		);
		const { rerender } = render(view('st', [stripe, strike]));
		await userEvent.type(screen.getByRole('combobox'), '{ArrowDown}{ArrowDown}');
		rerender(view('st', [stripe]));
		rerender(view('st', []));
		rerender(view('', []));
		expect(broken).toEqual([]);
	});
});
