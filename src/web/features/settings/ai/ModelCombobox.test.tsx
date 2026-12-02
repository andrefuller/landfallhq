import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ModelInfo } from '../../../../shared/ai';
import { ModelCombobox } from './ModelCombobox';

const models: ModelInfo[] = [
	{ id: 'claude-sonnet-5-5', inputPerMTok: 3, outputPerMTok: 15 },
	{ id: 'claude-haiku-5' },
	{ id: 'claude-opus-5-5', inputPerMTok: 15, outputPerMTok: 75 },
];

function Harness({
	list = models,
	onChange,
}: {
	list?: ModelInfo[];
	onChange: (id: string) => void;
}) {
	const [value, setValue] = useState('');
	return (
		<ModelCombobox
			id="m"
			label="Model"
			value={value}
			models={list}
			onChange={(v) => {
				setValue(v);
				onChange(v);
			}}
		/>
	);
}

describe('ModelCombobox', () => {
	it('filters, shows prices, and always offers the typed text last', async () => {
		render(<Harness onChange={() => {}} />);
		const input = screen.getByRole('combobox', { name: 'Model' });
		expect(input).toHaveAttribute('aria-autocomplete', 'list');
		expect(input).toHaveAttribute('aria-expanded', 'false');
		await userEvent.type(input, 'SON');
		expect(input).toHaveAttribute('aria-expanded', 'true');
		const listbox = screen.getByRole('listbox');
		expect(input).toHaveAttribute('aria-controls', listbox.id);
		const options = within(listbox).getAllByRole('option');
		expect(options).toHaveLength(2);
		expect(options[0]).toHaveTextContent('claude-sonnet-5-5');
		expect(options[0]).toHaveTextContent('$3.00 · $15.00 per M tokens');
		expect(within(options[0] as HTMLElement).getByText('claude-sonnet-5-5')).toHaveClass(
			'font-mono',
		);
		expect(options[1]).toHaveTextContent("Use 'SON' as typed");
	});

	it('offers no "as typed" option for an exact id', async () => {
		render(<Harness onChange={() => {}} />);
		await userEvent.type(screen.getByRole('combobox', { name: 'Model' }), 'claude-haiku-5');
		const options = screen.getAllByRole('option');
		expect(options.map((o) => o.textContent)).toEqual(['claude-haiku-5']);
	});

	it('picks with arrow keys and Enter, and Escape closes', async () => {
		const onChange = vi.fn();
		render(<Harness onChange={onChange} />);
		const input = screen.getByRole('combobox', { name: 'Model' });
		await userEvent.type(input, 'claude');
		await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}');
		const active = input.getAttribute('aria-activedescendant');
		expect(document.getElementById(active as string)).toHaveTextContent('claude-haiku-5');
		await userEvent.keyboard('{Enter}');
		expect(onChange).toHaveBeenLastCalledWith('claude-haiku-5');
		expect(input).toHaveValue('claude-haiku-5');
		expect(input).toHaveAttribute('aria-expanded', 'false');
		await userEvent.keyboard('{ArrowDown}');
		expect(input).toHaveAttribute('aria-expanded', 'true');
		await userEvent.keyboard('{Escape}');
		expect(input).toHaveAttribute('aria-expanded', 'false');
		expect(screen.queryByRole('listbox')).toBeNull();
	});

	it('picks by click', async () => {
		const onChange = vi.fn();
		render(<Harness onChange={onChange} />);
		await userEvent.type(screen.getByRole('combobox', { name: 'Model' }), 'opus');
		await userEvent.click(screen.getByRole('option', { name: /claude-opus-5-5/ }));
		expect(onChange).toHaveBeenLastCalledWith('claude-opus-5-5');
	});

	it('works with an empty model list (no key) by typing', async () => {
		const onChange = vi.fn();
		render(<Harness list={[]} onChange={onChange} />);
		const input = screen.getByRole('combobox', { name: 'Model' });
		await userEvent.type(input, 'gpt-5');
		expect(onChange).toHaveBeenLastCalledWith('gpt-5');
		expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
			"Use 'gpt-5' as typed",
		]);
		await userEvent.keyboard('{ArrowDown}{Enter}');
		expect(onChange).toHaveBeenLastCalledWith('gpt-5');
		expect(input).toHaveValue('gpt-5');
	});

	it('pressing on the list itself (its scrollbar) keeps focus in the input, so the list stays open', async () => {
		render(<Harness onChange={vi.fn()} />);
		await userEvent.type(screen.getByRole('combobox', { name: 'Model' }), 'claude');
		const listbox = screen.getByRole('listbox');
		// fireEvent returns false when a handler called preventDefault (the blur that closes it never happens).
		expect(fireEvent.mouseDown(listbox)).toBe(false);
	});
});
