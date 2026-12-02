import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { currentJob, northwind } from './fixtures';
import { OfferForm } from './OfferForm';

function mount(props: Partial<React.ComponentProps<typeof OfferForm>> = {}) {
	const onSave = vi.fn(async () => {});
	const onCancel = vi.fn();
	render(<OfferForm mode="offer" onSave={onSave} onCancel={onCancel} {...props} />);
	return { onSave, onCancel };
}

const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));

describe('OfferForm', () => {
	it('saves typed money and percents as numbers', async () => {
		const { onSave } = mount();
		await userEvent.type(screen.getByLabelText('Base salary, per year'), '$210k');
		await userEvent.type(screen.getByLabelText('Bonus target, % of base'), '15%');
		await save();
		expect(onSave).toHaveBeenCalledWith({
			baseSalary: 210000,
			bonusTargetPct: 15,
			vestYears: 4,
			cliffMonths: 12,
		});
	});

	it('refuses junk with an inline message and does not save', async () => {
		const { onSave } = mount();
		await userEvent.type(screen.getByLabelText('Base salary, per year'), 'abc');
		await userEvent.type(screen.getByLabelText('Bonus target, % of base'), '120%');
		await save();
		expect(screen.getByText('Enter an amount like 210,000 or $210k')).toBeInTheDocument();
		expect(screen.getByText('Enter a percent from 0 to 100')).toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it('baseline mode asks for a label and hides start date and answer-by', async () => {
		const { onSave } = mount({ mode: 'baseline' });
		expect(screen.getByLabelText('Label')).toBeInTheDocument();
		expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument();
		expect(screen.queryByLabelText('Answer by')).not.toBeInTheDocument();
		expect(screen.getByText('For unemployment, the yearly equivalent.')).toBeInTheDocument();
		await save();
		expect(screen.getByText('Give the baseline a name')).toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
		await userEvent.type(screen.getByLabelText('Label'), 'Current job');
		await save();
		expect(onSave).toHaveBeenCalledWith({ label: 'Current job', vestYears: 4, cliffMonths: 12 });
	});

	it('clearing a field sends null and nothing else', async () => {
		const { onSave } = mount({ initial: northwind });
		await userEvent.clear(screen.getByLabelText('Signing bonus'));
		await save();
		expect(onSave).toHaveBeenCalledWith({ signingBonus: null });
	});

	it('editing the baseline sends a changed label', async () => {
		const { onSave } = mount({ mode: 'baseline', initial: currentJob });
		await userEvent.clear(screen.getByLabelText('Label'));
		await userEvent.type(screen.getByLabelText('Label'), 'Acme');
		await save();
		expect(onSave).toHaveBeenCalledWith({ label: 'Acme' });
	});

	it('shows the message of a failed save', async () => {
		const { onSave } = mount();
		onSave.mockRejectedValueOnce(new Error('That job already has an offer.'));
		await save();
		expect(await screen.findByRole('alert')).toHaveTextContent('That job already has an offer.');
	});
});
