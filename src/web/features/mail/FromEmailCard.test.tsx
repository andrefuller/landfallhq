import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EmailCard, MailProgressResponse } from '../../../shared/mail';
import { json, mockRoutes } from '../../test-api';
import { FromEmailCard } from './FromEmailCard';
import { emailCard, googleStatus, idleProgress, pendingItem, proposal, running } from './fixtures';
import { POLL_MS } from './MailProgress';

const TZ = 'America/New_York';

function mount(
	opts: {
		cards?: EmailCard[];
		pending?: ReturnType<typeof pendingItem>[];
		ollamaReady?: boolean | null;
		progress?: () => MailProgressResponse;
		routes?: Parameters<typeof mockRoutes>[0];
	} = {},
) {
	const calls = mockRoutes({
		'GET /api/mail/cards': () => ({ cards: opts.cards ?? [] }),
		'GET /api/mail/pending': () => ({ messages: opts.pending ?? [] }),
		'GET /api/google/status': () =>
			googleStatus({ ollamaReady: opts.ollamaReady === undefined ? true : opts.ollamaReady }),
		'GET /api/mail/progress': opts.progress ?? (() => idleProgress),
		'POST /api/mail/1/got-it': () => ({ ok: true }),
		'POST /api/mail/9/got-it': () => ({ ok: true }),
		'POST /api/mail/2/not-this-job': () => ({ ok: true, notUndone: [5] }),
		...opts.routes,
	});
	const view = render(
		<MemoryRouter>
			<FromEmailCard timeZone={TZ} />
		</MemoryRouter>,
	);
	return { calls, view };
}

afterEach(() => {
	vi.useRealTimers();
});

describe('FromEmailCard', () => {
	it('a failed load says so quietly, and Try again loads the cards', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/mail/cards': () =>
				fails ? json(500, { error: 'boom' }) : { cards: [emailCard()] },
			'GET /api/mail/pending': () => ({ messages: [] }),
			'GET /api/google/status': () => googleStatus({ ollamaReady: true }),
			'GET /api/mail/progress': () => idleProgress,
		});
		render(
			<MemoryRouter>
				<FromEmailCard timeZone={TZ} />
			</MemoryRouter>,
		);
		expect(await screen.findByText("Couldn't load replies from your email.")).toBeInTheDocument();
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('region', { name: 'From your email' })).toBeInTheDocument();
		expect(screen.queryByText("Couldn't load replies from your email.")).not.toBeInTheDocument();
	});

	it('shows one card per email, with its job, Done for you and Your OK', async () => {
		const linked = proposal({
			id: 5,
			kind: 'link_round',
			state: 'applied',
			payload: { interviewId: 3, round: 2, startsAt: null },
		});
		mount({
			cards: [
				emailCard({
					mail: { ...emailCard().mail, id: 1 },
					done: [linked],
					ask: [proposal({ id: 1, kind: 'task', payload: { title: 'Send availability' } })],
				}),
				emailCard({
					mail: { ...emailCard().mail, id: 2, subject: 'Your application' },
					job: {
						id: 8,
						title: 'Senior Frontend Engineer',
						company: 'Lumen Analytics',
						logoUrl: null,
					},
					ask: [proposal({ id: 2, kind: 'status', payload: { statusRole: 'rejected' } })],
				}),
			],
		});
		const section = await screen.findByRole('region', { name: 'From your email' });
		expect(within(section).getByText('2 to confirm')).toBeInTheDocument();
		expect(await within(section).findAllByRole('heading', { name: 'Your OK' })).toHaveLength(2);
		expect(within(section).getByText('Lumen Analytics')).toBeInTheDocument();
		expect(within(section).getByText('Linked to round 2')).toBeInTheDocument();
	});

	it('a card leaves when Got it is pressed, and says so when items could not be undone', async () => {
		mount({
			cards: [
				emailCard({
					mail: { ...emailCard().mail, id: 1 },
					done: [
						proposal({
							id: 5,
							kind: 'link_round',
							state: 'applied',
							payload: { interviewId: 3, round: 2, startsAt: null },
						}),
					],
				}),
				emailCard({
					mail: { ...emailCard().mail, id: 2, subject: 'Wrong job' },
					done: [
						proposal({
							id: 6,
							kind: 'link_round',
							state: 'applied',
							payload: { interviewId: 3, round: 2, startsAt: null },
						}),
					],
				}),
			],
		});
		await screen.findAllByRole('button', { name: 'Got it' });
		await userEvent.click(screen.getAllByRole('button', { name: 'Got it' })[0] as HTMLElement);
		await waitFor(() => expect(screen.getAllByRole('button', { name: 'Got it' })).toHaveLength(1));

		await userEvent.click(screen.getByRole('button', { name: 'Not this job' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', {
				name: 'Undo and move to Unmatched',
			}),
		);
		expect(await screen.findByRole('status')).toHaveTextContent(/1 item couldn't be undone/);
		await userEvent.click(screen.getByRole('button', { name: 'Dismiss this message' }));
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});

	it('shows Needs Ollama on a reply waiting for Ollama, with no Confirm or Dismiss', async () => {
		mount({ pending: [pendingItem()], ollamaReady: false });
		const card = await screen.findByRole('region', { name: 'From your email' });
		const item = await within(card).findByRole('listitem');
		expect(within(item).getByText('Needs Ollama')).toBeInTheDocument();
		expect(within(item).getByText('Kestrel Ads')).toBeInTheDocument();
		expect(within(item).getByText('Re: Following up on my application')).toBeInTheDocument();
		expect(within(item).queryByRole('button')).not.toBeInTheDocument();
	});

	it("a reply it couldn't read says so, with Open in Gmail and Got it, never Needs Ollama (final I2)", async () => {
		const { calls } = mount({ pending: [pendingItem({ failed: true })], ollamaReady: false });
		const item = await screen.findByRole('listitem');
		expect(within(item).getByText("Couldn't read this email")).toBeInTheDocument();
		expect(within(item).getByText('Re: Following up on my application')).toBeInTheDocument();
		expect(within(item).queryByText('Needs Ollama')).not.toBeInTheDocument();
		expect(within(item).getByRole('link', { name: /Open in Gmail/ })).toHaveAttribute(
			'href',
			expect.stringContaining('mail.google.com'),
		);
		await userEvent.click(within(item).getByRole('button', { name: 'Got it' }));
		await waitFor(() => expect(screen.queryByRole('listitem')).not.toBeInTheDocument());
		expect(calls).toContainEqual(
			expect.objectContaining({ method: 'POST', url: '/api/mail/9/got-it' }),
		);
	});

	it('a waiting reply says nothing about Ollama when Ollama is ready', async () => {
		mount({ pending: [pendingItem()], ollamaReady: true });
		const item = await screen.findByRole('listitem');
		expect(within(item).getByText('Re: Following up on my application')).toBeInTheDocument();
		expect(screen.queryByText('Needs Ollama')).not.toBeInTheDocument();
	});

	it('says nothing about Ollama while its state is not known yet (final review C)', async () => {
		mount({ pending: [pendingItem()], ollamaReady: null });
		const item = await screen.findByRole('listitem');
		expect(within(item).getByText('Re: Following up on my application')).toBeInTheDocument();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(screen.queryByText('Needs Ollama')).not.toBeInTheDocument();
	});

	it('is hidden with nothing to confirm and no check running', async () => {
		const { view } = mount();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(view.container).toBeEmptyDOMElement();
	});

	it('shows the mail check as it runs, polled every 2 seconds, and stops when it finishes', async () => {
		vi.useFakeTimers();
		const answers = [running(3, 12, 7), running(9, 12, 7), idleProgress];
		let asked = 0;
		let proposalsAsked = 0;
		mockRoutes({
			'GET /api/mail/cards': () => {
				proposalsAsked++;
				return { cards: [] };
			},
			'GET /api/mail/pending': () => ({ messages: [] }),
			'GET /api/google/status': () => googleStatus(),
			'GET /api/mail/progress': () => {
				asked++;
				return answers[Math.min(asked, answers.length) - 1];
			},
		});
		render(
			<MemoryRouter>
				<FromEmailCard timeZone={TZ} />
			</MemoryRouter>,
		);
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(screen.getByText('Checking mail: 3 of 12 · 7 skipped')).toBeInTheDocument();
		expect(asked).toBe(1);

		await act(() => vi.advanceTimersByTimeAsync(1999));
		expect(asked).toBe(1);
		await act(() => vi.advanceTimersByTimeAsync(1));
		expect(asked).toBe(2);
		expect(screen.getByText('Checking mail: 9 of 12 · 7 skipped')).toBeInTheDocument();

		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(asked).toBe(3);
		expect(screen.queryByText(/Checking mail/)).not.toBeInTheDocument();
		// The finished check's proposals are loaded.
		expect(proposalsAsked).toBe(2);

		await act(() => vi.advanceTimersByTimeAsync(10_000));
		expect(asked).toBe(3);
	});

	it('stops polling when it unmounts', async () => {
		vi.useFakeTimers();
		let asked = 0;
		const { view } = mount({
			progress: () => {
				asked++;
				return running(1, 4, 0);
			},
		});
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(asked).toBe(1);
		view.unmount();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(asked).toBe(1);
	});

	it('a finished mail check mid-moment keeps the offer card until Later', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const offer = emailCard({
			job: { id: 7, title: 'Staff Engineer', company: 'Acme', logoUrl: null },
			ask: [proposal({ id: 30, payload: { statusRole: 'offer' } })],
		});
		let confirmed = false;
		let checking = true;
		mockRoutes({
			// Confirming handles the email, so the list no longer has its card.
			'GET /api/mail/cards': () => ({ cards: confirmed ? [] : [offer] }),
			'GET /api/mail/pending': () => ({ messages: [] }),
			'GET /api/google/status': () => googleStatus(),
			'GET /api/mail/progress': () => (checking ? running(1, 4, 0) : idleProgress),
			'POST /api/mail/1/confirm': () => {
				confirmed = true;
				return { ok: true };
			},
		});
		render(
			<MemoryRouter>
				<FromEmailCard timeZone={TZ} />
			</MemoryRouter>,
		);
		await user.click(await screen.findByRole('button', { name: 'Confirm 1' }));
		expect(await screen.findByText('Marking as Offer')).toBeInTheDocument();
		// The check finishes while the flag runs up: the list reloads without the card.
		checking = false;
		await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
		expect(screen.getByText('Offer from Acme. Add the numbers to compare it.')).toBeInTheDocument();
		await user.click(screen.getByRole('button', { name: 'Later' }));
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'From your email' })).not.toBeInTheDocument(),
		);
	});

	it('Got it folds the card away before the server answers', async () => {
		const gotIt = held();
		mount({
			cards: [
				emailCard({ mail: { ...emailCard().mail, id: 1 } }),
				emailCard({ mail: { ...emailCard().mail, id: 2, subject: 'Another' } }),
			],
			routes: { 'POST /api/mail/1/got-it': gotIt.route },
		});
		const [first] = await screen.findAllByRole('button', { name: 'Got it' });
		await userEvent.click(first as HTMLElement);
		expect(screen.getAllByRole('button', { name: 'Got it' })).toHaveLength(1);
		await gotIt.answer({ ok: true });
	});

	it('a failed Got it grows the card back and says so', async () => {
		mount({
			cards: [emailCard({ mail: { ...emailCard().mail, id: 1 } })],
			routes: { 'POST /api/mail/1/got-it': () => json(500, { error: 'boom' }) },
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Got it' }));
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't close it. Try again.");
		expect(screen.getByRole('button', { name: 'Got it' })).toBeEnabled();
	});

	it('an undo that lands flashes the card', async () => {
		mount({
			cards: [
				emailCard({
					mail: { ...emailCard().mail, id: 1 },
					done: [
						proposal({
							id: 5,
							kind: 'link_round',
							state: 'applied',
							payload: { interviewId: 3, round: 2, startsAt: null },
						}),
					],
				}),
			],
			routes: { 'POST /api/proposals/5/undo': () => ({ ok: true }) },
		});
		await userEvent.click(await screen.findByRole('button', { name: /^Undo:/ }));
		const card = screen.getByRole('button', { name: 'Got it' }).closest('li');
		await waitFor(() => expect(card).toHaveAttribute('data-pulse', 'ok'));
	});

	it("Got it on an email the app couldn't read folds it away at once", async () => {
		const gotIt = held();
		mount({
			pending: [pendingItem({ failed: true })],
			routes: { 'POST /api/mail/9/got-it': gotIt.route },
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Got it' }));
		expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
		await gotIt.answer({ ok: true });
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
