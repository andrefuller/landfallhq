import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Segmented } from './segmented';

describe('Segmented', () => {
	it('is a radio group that moves with arrow keys', async () => {
		const onChange = vi.fn();
		render(
			<Segmented
				label="Provider"
				value="a"
				options={[
					{ value: 'a', label: 'A' },
					{ value: 'b', label: 'B' },
				]}
				onChange={onChange}
			/>,
		);
		expect(screen.getByRole('radio', { name: 'A' })).toHaveAttribute('aria-checked', 'true');
		screen.getByRole('radio', { name: 'A' }).focus();
		await userEvent.keyboard('{ArrowRight}');
		expect(onChange).toHaveBeenCalledWith('b');
	});

	const four = [
		{ value: 'a', label: 'A' },
		{ value: 'b', label: 'B', disabled: true },
		{ value: 'c', label: 'C' },
		{ value: 'd', label: 'D', disabled: true },
	];

	it('Home and End pick the first and last enabled option', async () => {
		const onChange = vi.fn();
		render(<Segmented label="X" value="c" options={four} onChange={onChange} />);
		screen.getByRole('radio', { name: 'C' }).focus();
		await userEvent.keyboard('{Home}');
		expect(onChange).toHaveBeenLastCalledWith('a');
		expect(screen.getByRole('radio', { name: 'A' })).toHaveFocus();
		await userEvent.keyboard('{End}');
		expect(onChange).toHaveBeenLastCalledWith('c');
		expect(screen.getByRole('radio', { name: 'C' })).toHaveFocus();
	});

	it('arrows skip a disabled option, and a click on one does nothing', async () => {
		const onChange = vi.fn();
		render(<Segmented label="X" value="a" options={four} onChange={onChange} />);
		const b = screen.getByRole('radio', { name: 'B' });
		expect(b).toBeDisabled();
		screen.getByRole('radio', { name: 'A' }).focus();
		await userEvent.keyboard('{ArrowRight}');
		expect(onChange).toHaveBeenLastCalledWith('c');
		// Wraps past the disabled last option back to A.
		await userEvent.keyboard('{ArrowRight}');
		expect(onChange).toHaveBeenLastCalledWith('a');
		await userEvent.keyboard('{ArrowLeft}');
		expect(onChange).toHaveBeenLastCalledWith('c');
		onChange.mockClear();
		await userEvent.click(b);
		expect(onChange).not.toHaveBeenCalled();
	});
});
