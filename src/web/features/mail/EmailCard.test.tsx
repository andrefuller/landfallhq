import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EmailCard as Card } from '../../../shared/mail';
import { json, mockRoutes } from '../../test-api';
import { Announcer } from '../moments/announce';
import { OFFER_MS } from '../moments/FlagRaised';
import { EmailCard } from './EmailCard';
import { emailCard, proposal } from './fixtures';

const TZ = 'America/New_York';
const ROUND = { id: 5, round: 3, kind: 'technical', startsAt: '2026-11-13T16:00:00.000Z' };

const linkRound = proposal({
	id: 10,
	kind: 'link_round',
	state: 'applied',
	payload: { interviewId: 5, round: 3, startsAt: '2026-11-13T16:00:00.000Z' },
});
const person = proposal({
	id: 11,
	kind: 'person_round',
	state: 'applied',
	payload: { contactId: 2, name: 'Theo Marchetti', interviewId: 5, addToJob: false },
});
const prep = proposal({
	id: 20,
	kind: 'prep',
	payload: { interviewId: 5, tips: ['Practise React', 'Talk through choices', 'Have Vite ready'] },
});
const task = proposal({
	id: 21,
	kind: 'task',
	payload: { title: 'Prepare for the exercise', dueDate: '2026-11-13' },
});

const full = () => emailCard({ round: ROUND, done: [linkRound, person], ask: [prep, task] });

/** Holds the card the way Today does, so a change shows. */
function Harness({
	start,
	onChange = () => {},
}: {
	start: Card;
	onChange?: (c: Card | null, notice?: string) => void;
}) {
	const [card, setCard] = useState<Card | null>(start);
	if (!card) return <p>gone</p>;
	return (
		<EmailCard
			card={card}
			timeZone={TZ}
			onChange={(c, notice) => {
				onChange(c, notice);
				setCard(c);
			}}
			onStale={() => {}}
		/>
	);
}

describe('EmailCard', () => {
	it('shows Done for you with Undo and Your OK ticked; Confirm 2 sends both with edits', async () => {
		const calls = mockRoutes({ 'POST /api/mail/1/confirm': () => emailCard() });
		const onChange = vi.fn();
		render(<Harness start={full()} onChange={onChange} />);

		expect(screen.getByRole('heading', { name: 'Done for you' })).toBeInTheDocument();
		expect(screen.getByText(/Linked to round 3, Fri 11\/13 11:00 AM/)).toBeInTheDocument();
		expect(
			screen.getByText('That round is already scheduled, so no new interview is suggested.'),
		).toBeInTheDocument();
		expect(screen.getByText('Theo Marchetti added to round 3')).toBeInTheDocument();
		expect(screen.getAllByRole('button', { name: /^Undo/ })).toHaveLength(2);
		expect(screen.getByRole('button', { name: 'Not this job' })).toBeInTheDocument();
		expect(screen.getByRole('link', { name: /Open in Gmail/ })).toHaveAttribute(
			'href',
			'https://mail.google.com/mail/u/0/#all/thread-1',
		);
		expect(screen.getByText(/Round 3/)).toBeInTheDocument();

		expect(screen.getByRole('heading', { name: 'Your OK' })).toBeInTheDocument();
		expect(screen.getByRole('checkbox', { name: 'Save the prep tips' })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: 'Add task' })).toBeChecked();
		const confirm = screen.getByRole('button', { name: 'Confirm 2' });

		const title = screen.getByLabelText('Task title');
		await userEvent.clear(title);
		await userEvent.type(title, 'Prep the React exercise');
		await userEvent.click(confirm);

		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			method: 'POST',
			url: '/api/mail/1/confirm',
			body: {
				items: [{ id: 20 }, { id: 21, payload: { title: 'Prep the React exercise' } }],
			},
		});
		await waitFor(() => expect(onChange).toHaveBeenCalled());
	});

	it('unticking an item lowers the count and it is dismissed on confirm', async () => {
		const calls = mockRoutes({ 'POST /api/mail/1/confirm': () => emailCard() });
		render(<Harness start={full()} />);
		await userEvent.click(screen.getByRole('checkbox', { name: 'Save the prep tips' }));
		await userEvent.click(screen.getByRole('button', { name: 'Confirm 1' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		// Only the ticked item is sent; the server dismisses every other open one.
		expect(calls[0]?.body).toEqual({ items: [{ id: 21 }] });
	});

	it('Make this automatic calls the route and moves the item to Done for you', async () => {
		const after = emailCard({
			round: ROUND,
			done: [linkRound, person, { ...prep, state: 'applied' }],
			ask: [task],
		});
		const calls = mockRoutes({ 'POST /api/proposals/20/automatic': () => after });
		render(<Harness start={full()} />);
		expect(screen.getByText(/Always save prep tips without asking\?/)).toBeInTheDocument();
		await userEvent.click(
			screen.getAllByRole('button', { name: 'Make this automatic' })[0] as HTMLElement,
		);
		await waitFor(() =>
			expect(screen.getByText("Saved 3 prep tips to round 3's prep notes")).toBeInTheDocument(),
		);
		expect(calls).toContainEqual({
			method: 'POST',
			url: '/api/proposals/20/automatic',
			body: undefined,
		});
		expect(screen.getByRole('button', { name: 'Confirm 1' })).toBeInTheDocument();
	});

	it('Make this automatic sends their edit of the item', async () => {
		const calls = mockRoutes({ 'POST /api/proposals/21/automatic': () => emailCard() });
		render(<Harness start={full()} />);
		const title = screen.getByLabelText('Task title');
		await userEvent.clear(title);
		await userEvent.type(title, 'Prep the React exercise');
		await userEvent.click(
			screen.getAllByRole('button', { name: 'Make this automatic' })[1] as HTMLElement,
		);
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toEqual({ payload: { title: 'Prep the React exercise' } });
	});

	it('a round with no time cannot be made automatic until a time is set', async () => {
		const round = proposal({
			id: 30,
			kind: 'interview',
			payload: { kind: 'phone_screen', startsAt: 'Thursday afternoon' },
		});
		render(<Harness start={emailCard({ ask: [round] })} />);
		const button = screen.getByRole('button', { name: 'Make this automatic' });
		expect(button).toBeDisabled();
		await userEvent.type(screen.getByLabelText('Round date'), '2026-11-19');
		await userEvent.type(screen.getByLabelText('Round time'), '14:00');
		expect(button).toBeEnabled();
	});

	it('a known person has no name or role to edit', () => {
		const known = proposal({
			id: 40,
			kind: 'contact',
			payload: { name: 'Theo Marchetti', email: 'theo@x.example', existingContactId: 2 },
		});
		render(<Harness start={emailCard({ ask: [known] })} />);
		expect(screen.getByText('theo@x.example to Theo Marchetti')).toBeInTheDocument();
		expect(screen.queryByLabelText("Person's name")).not.toBeInTheDocument();
		expect(screen.queryByLabelText('Their role')).not.toBeInTheDocument();
	});

	it('an application confirmation asks to mark the job Applied on its day (phase 2 #2)', () => {
		const applied = proposal({
			id: 41,
			kind: 'status',
			payload: { statusRole: 'applied', fromStatusId: 1, date: '2026-11-12' },
		});
		render(<Harness start={emailCard({ ask: [applied] })} />);
		expect(screen.getByRole('checkbox', { name: 'Mark as Applied on Nov 12' })).toBeChecked();
	});

	it('a confirmed Applied item says so with its day (phase 2 #2)', () => {
		const applied = proposal({
			id: 42,
			kind: 'status',
			state: 'confirmed',
			payload: { statusRole: 'applied', date: '2026-11-12' },
		});
		render(<Harness start={emailCard({ done: [applied] })} />);
		expect(screen.getByText('Marked as Applied on Nov 12')).toBeInTheDocument();
	});

	it('long email addresses wrap instead of being clipped', () => {
		const long = 'talent-acquisition-coordinator@northwind-robotics.example';
		const known = proposal({
			id: 40,
			kind: 'contact',
			payload: { name: 'Theo Marchetti', email: long, existingContactId: 2 },
		});
		const fresh = proposal({
			id: 41,
			kind: 'contact',
			payload: { name: 'Kim Example', email: long },
		});
		const card = emailCard({ ask: [known, fresh] });
		render(<Harness start={{ ...card, mail: { ...card.mail, fromName: '', fromEmail: long } }} />);
		expect(screen.getByText(new RegExp(`^${long} · `))).toHaveClass('[overflow-wrap:anywhere]');
		expect(screen.getByText(`${long} to Theo Marchetti`)).toHaveClass('[overflow-wrap:anywhere]');
		expect(screen.getByText(long, { selector: 'p' })).toHaveClass('[overflow-wrap:anywhere]');
	});

	it('a card with only Done for you shows Got it', async () => {
		const calls = mockRoutes({ 'POST /api/mail/1/got-it': () => ({ ok: true }) });
		render(<Harness start={emailCard({ round: ROUND, done: [linkRound] })} />);
		expect(screen.queryByRole('heading', { name: 'Your OK' })).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
		await screen.findByText('gone');
		expect(calls).toContainEqual({ method: 'POST', url: '/api/mail/1/got-it', body: undefined });
	});

	it('a due date from a round at 00:30 UTC shows their own day, as it is saved (final M4)', () => {
		mockRoutes({});
		const late = proposal({
			id: 22,
			kind: 'task',
			payload: { title: 'Prepare', dueDate: '2026-11-14T00:30:00.000Z' },
		});
		render(<Harness start={emailCard({ ask: [late] })} />);
		// 00:30 UTC on the 14th is 7:30 PM on the 13th in New York, the day the task is saved with.
		expect(screen.getByLabelText('Due date')).toHaveValue('2026-11-13');
	});

	it('a logged-only card shows Logged the email with Not this job, and Got it (final I4)', async () => {
		mockRoutes({});
		render(<Harness start={emailCard({ done: [], ask: [] })} />);
		expect(screen.getByText(/^Logged the email on /)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Not this job' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Got it' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
	});

	it('undoing Linked to round 3 clears the round from the header (final M3)', async () => {
		mockRoutes({ 'POST /api/proposals/10/undo': () => proposal({ id: 10, state: 'undone' }) });
		const onChange = vi.fn();
		render(<Harness start={full()} onChange={onChange} />);
		expect(screen.getByText(/^Round 3 · /)).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /^Undo.*Linked to round 3/ }));
		await waitFor(() => expect(screen.queryByText(/^Round 3 · /)).not.toBeInTheDocument());
		expect(onChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				round: null,
				mail: expect.objectContaining({ interviewId: null }),
			}),
			undefined,
		);
	});

	it('Not this job asks first, then the card leaves', async () => {
		const calls = mockRoutes({
			'POST /api/mail/1/not-this-job': () => ({ ok: true, notUndone: [] }),
		});
		const onChange = vi.fn();
		render(<Harness start={full()} onChange={onChange} />);
		await userEvent.click(screen.getByRole('button', { name: 'Not this job' }));
		const dialog = await screen.findByRole('dialog');
		expect(calls).toHaveLength(0);
		expect(within(dialog).getByText(/undoes what the app did/)).toBeInTheDocument();
		await userEvent.click(
			within(dialog).getByRole('button', { name: 'Undo and move to Unmatched' }),
		);
		await screen.findByText('gone');
		expect(calls).toEqual([{ method: 'POST', url: '/api/mail/1/not-this-job', body: undefined }]);
		expect(onChange).toHaveBeenCalledWith(null, undefined);
	});

	it('Not this job says how many items could not be undone', async () => {
		mockRoutes({ 'POST /api/mail/1/not-this-job': () => ({ ok: true, notUndone: [10, 11] }) });
		const onChange = vi.fn();
		render(<Harness start={full()} onChange={onChange} />);
		await userEvent.click(screen.getByRole('button', { name: 'Not this job' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', {
				name: 'Undo and move to Unmatched',
			}),
		);
		await screen.findByText('gone');
		expect(onChange).toHaveBeenCalledWith(
			null,
			expect.stringMatching(/2 items couldn't be undone/),
		);
	});

	it('Undo removes the line; an item with no undo record says to change it by hand', async () => {
		mockRoutes({
			'POST /api/proposals/10/undo': () => proposal({ id: 10, state: 'undone' }),
			'POST /api/proposals/11/undo': () => json(409, { error: 'no_undo' }),
		});
		render(<Harness start={full()} />);
		await userEvent.click(screen.getByRole('button', { name: /^Undo.*Theo Marchetti/ }));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'This was confirmed before the app could undo it; change it by hand.',
		);
		expect(screen.getByText('Theo Marchetti added to round 3')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /^Undo.*Linked to round 3/ }));
		await waitFor(() => expect(screen.queryByText(/Linked to round 3/)).not.toBeInTheDocument());
	});

	it('a new round without a time cannot be confirmed until a time is set', async () => {
		const calls = mockRoutes({ 'POST /api/mail/1/confirm': () => emailCard() });
		const round = proposal({
			id: 30,
			kind: 'interview',
			payload: { kind: 'phone_screen', startsAt: 'Thursday afternoon' },
		});
		render(<Harness start={emailCard({ ask: [round] })} />);
		const confirm = screen.getByRole('button', { name: 'Confirm 1' });
		expect(confirm).toBeDisabled();
		expect(screen.getByText('Set a time for the new round first.')).toBeInTheDocument();
		await userEvent.type(screen.getByLabelText('Round date'), '2026-11-19');
		await userEvent.type(screen.getByLabelText('Round time'), '14:00');
		expect(confirm).toBeEnabled();
		await userEvent.click(confirm);
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toEqual({
			items: [{ id: 30, payload: { startsAt: '2026-11-19T19:00:00.000Z' } }],
		});
	});

	it('Not now keeps the card and tucks the questions away', async () => {
		render(<Harness start={full()} />);
		await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
		expect(screen.queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument();
		expect(screen.getByText('2 waiting for your OK')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Review' }));
		expect(screen.getByRole('button', { name: 'Confirm 2' })).toBeInTheDocument();
	});

	it('Nothing else to do with this email dismisses what waits and the card leaves', async () => {
		const calls = mockRoutes({ 'POST /api/mail/1/done': () => ({ ok: true }) });
		render(<Harness start={full()} />);
		await userEvent.click(
			screen.getByRole('button', { name: 'Nothing else to do with this email' }),
		);
		await screen.findByText('gone');
		expect(calls).toContainEqual({ method: 'POST', url: '/api/mail/1/done', body: undefined });
	});

	describe('the offer moment', () => {
		afterEach(() => {
			vi.useRealTimers();
		});
		/** Fake timers that still let userEvent and findBy run: the moment is timed, not waited for. */
		function fakeTime() {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		}
		const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
		const FOLLOW = 'Offer from Acme. Add the numbers to compare it.';
		const withStatus = (statusRole: 'offer' | 'rejected') =>
			emailCard({
				job: { id: 7, title: 'Staff Engineer', company: 'Acme', logoUrl: null },
				ask: [
					proposal({
						id: 30,
						jobId: 7,
						payload: { statusRole },
						job: { title: 'Staff Engineer', company: 'Acme' },
					}),
					task,
				],
			});

		it('confirming Mark as Offer plays Flag raised, announces it, and offers the next step', async () => {
			const user = fakeTime();
			const calls = mockRoutes({ 'POST /api/mail/1/confirm': () => ({ ok: true }) });
			const onChange = vi.fn();
			render(
				<Announcer>
					<Harness start={withStatus('offer')} onChange={onChange} />
				</Announcer>,
			);
			await user.click(screen.getByRole('button', { name: 'Confirm 2' }));
			expect(calls).toEqual([
				{ method: 'POST', url: '/api/mail/1/confirm', body: { items: [{ id: 30 }, { id: 21 }] } },
			]);
			// The live region is there first, empty, and its text follows in an effect: wait for the
			// text itself, not just the region (a busy machine can see the region before the text).
			await waitFor(() =>
				expect(screen.getByTestId('offer-announce')).toHaveTextContent(
					'Offer: Staff Engineer at Acme',
				),
			);
			// The planted l's flag runs up in the Offer badge.
			expect(document.querySelector('[data-slot="badge"] svg[data-raised]')).not.toBeNull();
			await wait(OFFER_MS.done);
			expect(screen.getByText(FOLLOW)).toBeInTheDocument();
			expect(onChange).not.toHaveBeenCalled();
			await user.click(screen.getByRole('button', { name: 'Add offer details' }));
			expect(await screen.findByText('Staff Engineer at Acme')).toBeInTheDocument();
			await user.click(screen.getByRole('button', { name: 'Cancel' }));
			await user.click(screen.getByRole('button', { name: 'Later' }));
			expect(onChange).toHaveBeenCalledWith(null, undefined);
			expect(screen.getByText('gone')).toBeInTheDocument();
		});

		it('a rejected status plays nothing', async () => {
			const user = fakeTime();
			mockRoutes({ 'POST /api/mail/1/confirm': () => ({ ok: true }) });
			render(
				<Announcer>
					<Harness start={withStatus('rejected')} />
				</Announcer>,
			);
			await user.click(screen.getByRole('button', { name: 'Confirm 2' }));
			expect(await screen.findByText('gone')).toBeInTheDocument();
			// Well past where an offer would have spoken and shown its next step.
			await wait(OFFER_MS.done + 500);
			expect(screen.queryByText(FOLLOW)).toBeNull();
			expect(screen.queryByTestId('offer-announce')).toBeNull();
			expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
		});

		it('an offer left unticked plays nothing', async () => {
			const user = fakeTime();
			mockRoutes({ 'POST /api/mail/1/confirm': () => ({ ok: true }) });
			render(
				<Announcer>
					<Harness start={withStatus('offer')} />
				</Announcer>,
			);
			await user.click(screen.getByRole('checkbox', { name: 'Mark as Offer' }));
			await user.click(screen.getByRole('button', { name: 'Confirm 1' }));
			expect(await screen.findByText('gone')).toBeInTheDocument();
			await wait(OFFER_MS.done + 500);
			expect(screen.queryByTestId('offer-announce')).toBeNull();
			expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
		});
	});
});
