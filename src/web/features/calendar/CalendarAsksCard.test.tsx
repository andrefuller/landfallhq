import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CalendarAskItem } from '../../../shared/calendar';
import { json, mockRoutes } from '../../test-api';
import { CalendarAsksCard } from './CalendarAsksCard';

const TZ = 'America/New_York';
const job = { id: 4, title: 'Staff Engineer', company: 'Acme', logoUrl: null };
const addRound: CalendarAskItem = {
	id: 1,
	kind: 'add_round',
	job,
	title: 'Acme intro call',
	startsAt: '2026-11-12T19:00:00.000Z',
	durationMin: 30,
	round: null,
};
const cancelled: CalendarAskItem = { ...addRound, id: 2, kind: 'cancelled', round: 2 };

describe('CalendarAsksCard', () => {
	it('asks "Add round?" and "Was Round 2 cancelled?"; Yes and No answer and remove them', async () => {
		const calls = mockRoutes({
			'GET /api/calendar/asks': () => ({ asks: [addRound, cancelled] }),
			'POST /api/calendar/asks/1/confirm': () => ({ ok: true }),
			'POST /api/calendar/asks/2/dismiss': () => ({ ok: true }),
		});
		render(<CalendarAsksCard timeZone={TZ} />);
		expect(await screen.findByText('Add round on Thu 11/12 2:00 PM?')).toBeInTheDocument();
		expect(
			screen.getByText('You declined this invite. Was Round 2 cancelled?'),
		).toBeInTheDocument();
		expect(screen.getAllByText(/Acme intro call/)).toHaveLength(2);
		await userEvent.click(screen.getByRole('button', { name: 'Add round' }));
		await waitFor(() => expect(screen.queryByText(/Add round on/)).not.toBeInTheDocument());
		await userEvent.click(screen.getByRole('button', { name: 'No' }));
		await waitFor(() => expect(screen.queryByText(/Was Round 2/)).not.toBeInTheDocument());
		expect(calls.map((c) => c.url)).toEqual([
			'/api/calendar/asks/1/confirm',
			'/api/calendar/asks/2/dismiss',
		]);
	});

	it('shows nothing when there is nothing to ask', async () => {
		let loaded = false;
		mockRoutes({
			'GET /api/calendar/asks': () => {
				loaded = true;
				return { asks: [] };
			},
		});
		const { container } = render(<CalendarAsksCard timeZone={TZ} />);
		await waitFor(() => expect(loaded).toBe(true));
		expect(container).toBeEmptyDOMElement();
	});

	it('an answer that fails says so and keeps the question', async () => {
		mockRoutes({
			'GET /api/calendar/asks': () => ({ asks: [addRound] }),
			'POST /api/calendar/asks/1/confirm': () => json(500, { error: 'boom' }),
		});
		render(<CalendarAsksCard timeZone={TZ} />);
		await userEvent.click(await screen.findByRole('button', { name: 'Add round' }));
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save that. Try again.");
		expect(screen.getByText('Add round on Thu 11/12 2:00 PM?')).toBeInTheDocument();
	});

	it('an answer folds the question away before the server answers, and the count drops', async () => {
		const confirm = held();
		mockRoutes({
			'GET /api/calendar/asks': () => ({ asks: [addRound, cancelled] }),
			'POST /api/calendar/asks/1/confirm': confirm.route,
		});
		render(<CalendarAsksCard timeZone={TZ} />);
		await userEvent.click(await screen.findByRole('button', { name: 'Add round' }));
		expect(screen.getAllByRole('listitem')).toHaveLength(1);
		await waitFor(() => expect(screen.queryByText('2 to answer')).toBeNull());
		expect(screen.getByText('1 to answer')).toBeInTheDocument();
		await confirm.answer({ ok: true });
	});

	it('a failed answer grows the question back, ready to answer again', async () => {
		mockRoutes({
			'GET /api/calendar/asks': () => ({ asks: [addRound] }),
			'POST /api/calendar/asks/1/confirm': () => json(500, { error: 'boom' }),
		});
		render(<CalendarAsksCard timeZone={TZ} />);
		await userEvent.click(await screen.findByRole('button', { name: 'Add round' }));
		await screen.findByRole('alert');
		expect(screen.getAllByRole('listitem')).toHaveLength(1);
		expect(screen.getByRole('button', { name: 'Add round' })).toBeEnabled();
	});
});

/** A route held open until the test answers it. */
function held() {
	let answer: (r: unknown) => void = () => {};
	const route = () =>
		new Promise((r) => {
			answer = r;
		});
	return { route, answer: (r: unknown) => act(async () => answer(r)) };
}
