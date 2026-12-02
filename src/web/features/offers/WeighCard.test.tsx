import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { WeighResult } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { northwind, ridgeline } from './fixtures';
import { WeighCard } from './WeighCard';

const AT = new Date(2026, 10, 12, 9, 30).getTime();
const result = (over: Partial<WeighResult> = {}): WeighResult => ({
	at: AT,
	points: [
		{ text: 'Ridgeline pays more in base.', offerIds: [2] },
		{ text: 'Both are close on first-year total.', offerIds: [1, 2] },
	],
	dropped: 0,
	stale: false,
	...over,
});

function show(weigh: WeighResult | null, onDone = vi.fn()) {
	render(
		<MemoryRouter>
			<WeighCard
				weigh={weigh}
				offers={[northwind, ridgeline]}
				timeZone="Pacific/Kiritimati"
				onDone={onDone}
			/>
		</MemoryRouter>,
	);
	return onDone;
}

describe('WeighCard', () => {
	it('runs Things to weigh and shows the points with their companies', async () => {
		const calls = mockRoutes({ 'POST /api/offers/weigh': () => result() });
		const onDone = show(null);
		await userEvent.click(screen.getByRole('button', { name: 'Things to weigh' }));
		expect(await screen.findByText(/Ridgeline pays more in base\./)).toBeInTheDocument();
		expect(screen.getByText('Northwind, Ridgeline')).toBeInTheDocument();
		expect(screen.getByText(/^Made /)).toBeInTheDocument();
		expect(calls).toHaveLength(1);
		expect(onDone).toHaveBeenCalledTimes(1);
	});

	it('says when it was made in the DOL time zone, not the browser one', () => {
		mockRoutes({});
		show(result({ at: Date.parse('2026-11-12T14:30:00Z') }));
		// UTC+14: already the 13th there, whatever zone the test machine is in.
		expect(screen.getByText(/^Made Nov 13, 4:30\sAM$/)).toBeInTheDocument();
	});

	it('disables the button while it runs', async () => {
		let finish: (r: Response) => void = () => {};
		const calls = mockRoutes({
			'POST /api/offers/weigh': () =>
				new Promise<Response>((r) => {
					finish = r;
				}),
		});
		show(null);
		await userEvent.click(screen.getByRole('button', { name: 'Things to weigh' }));
		expect(screen.getByRole('button', { name: /Working/ })).toBeDisabled();
		finish(json(200, result()));
		await screen.findByText(/Ridgeline pays more/);
		expect(calls).toHaveLength(1);
	});

	it('says how many points were left out', () => {
		mockRoutes({});
		show(result({ dropped: 2 }));
		expect(
			screen.getByText("2 points were left out because they didn't stick to your numbers."),
		).toBeInTheDocument();
	});

	it('says it for a single point', () => {
		mockRoutes({});
		show(result({ dropped: 1 }));
		expect(
			screen.getByText("1 point was left out because it didn't stick to your numbers."),
		).toBeInTheDocument();
	});

	it('stale result offers Again', async () => {
		const calls = mockRoutes({ 'POST /api/offers/weigh': () => result({ dropped: 0 }) });
		show(result({ stale: true }));
		expect(screen.getByText('Your numbers changed since this was made')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Again' }));
		expect(await screen.findByText(/Made /)).toBeInTheDocument();
		expect(calls).toHaveLength(1);
	});

	it('a fresh result can be run again, with no stale warning', async () => {
		const calls = mockRoutes({
			'POST /api/offers/weigh': () =>
				result({ points: [{ text: 'Northwind starts sooner.', offerIds: [1] }] }),
		});
		const onDone = show(result());
		expect(screen.queryByText('Your numbers changed since this was made')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Again' }));
		expect(await screen.findByText(/Northwind starts sooner\./)).toBeInTheDocument();
		expect(calls).toHaveLength(1);
		expect(onDone).toHaveBeenCalledTimes(1);
	});

	it('no key shows the settings hint', async () => {
		mockRoutes({
			'POST /api/offers/weigh': () => json(409, { error: 'ai_no_key', provider: 'anthropic' }),
		});
		show(null);
		await userEvent.click(screen.getByRole('button', { name: 'Things to weigh' }));
		const link = await screen.findByRole('link', { name: 'Add your Claude key in Settings' });
		expect(link).toHaveAttribute('href', '/settings/ai');
	});
});
