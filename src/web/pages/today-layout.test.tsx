import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobListItem, TodayResponse } from '../../shared/api';
import type { CalendarAskItem } from '../../shared/calendar';
import { thankYou } from '../features/drafts/fixtures';
import { emailCard, idleProgress, mailRef, proposal } from '../features/mail/fixtures';
import { matchesResponse, matchItem } from '../features/matches/fixtures';
import { wrapUpItem } from '../features/wrapup/fixtures';
import { mockRoutes } from '../test-api';
import { filledPrimaries, interactive, isTouchSized } from '../test-pages';
import { Today } from './Today';

/**
 * Today keeps to the same laws as Pipeline and the job page: one loud thing in view (Hick) and
 * every control 44px on a phone (Fitts), with every card on it holding something.
 */

type Round = TodayResponse['interviews'][number];
const round = (o: Partial<Round>): Round => ({
	id: 1,
	jobId: 1,
	round: 1,
	kind: 'phone_screen',
	startsAt: '2026-11-05T18:30:00Z',
	durationMin: 60,
	location: null,
	people: null,
	prepNotes: null,
	outcome: 'pending',
	createdAt: 0,
	thankYou: null,
	job: { title: 'Senior Engineer', company: 'Larkspur', logoUrl: null },
	...o,
});

const quiet = (id: number, daysQuiet: number) =>
	({
		id,
		title: 'Senior Software Engineer',
		company: { id, name: `Company ${id}`, logoUrl: null },
		status: { id: 2, label: 'Applied', role: 'applied', position: 2, isEnd: false, hidden: false },
		lastContact: '2026-10-01',
		daysQuiet,
		nextStep: null,
	}) as JobListItem;

const ask: CalendarAskItem = {
	id: 1,
	kind: 'add_round',
	job: { id: 4, title: 'Staff Engineer', company: 'Acme', logoUrl: null },
	title: 'Acme intro call',
	startsAt: '2026-11-12T19:00:00.000Z',
	durationMin: 30,
	round: null,
};

/** Something in every part of Today: rounds ahead, over and tomorrow, both kinds of task, … */
const full: TodayResponse = {
	today: '2026-11-05',
	timeZone: 'America/New_York',
	greetingName: 'casey',
	interviews: [
		round({ id: 1 }),
		// Over, with its thank-you waiting in Gmail: the line's Open link.
		round({
			id: 2,
			startsAt: '2026-11-05T11:00:00Z',
			durationMin: 30,
			thankYou: {
				draftId: 8,
				state: 'in_gmail',
				gmailUrl: 'https://mail.google.com/x',
				gone: false,
				confirmOwn: null,
			},
		}),
	],
	tomorrow: [round({ id: 3, startsAt: '2026-11-06T15:00:00Z' })],
	tasks: [
		{
			id: 1,
			title: 'Send portfolio',
			dueDate: '2026-11-05',
			overdue: false,
			jobId: 1,
			contactId: null,
			job: { title: 'Senior Engineer' },
			contact: null,
		},
		{
			id: 2,
			title: 'Loose task',
			dueDate: '2026-11-01',
			overdue: true,
			jobId: null,
			contactId: null,
			job: null,
			contact: null,
		},
	] as TodayResponse['tasks'],
	dol: {
		count: 1,
		required: 3,
		met: false,
		sameDay: false,
		deadline: 'ok',
		weekEnd: '2026-11-08',
		weekStart: '2026-11-02',
		earlier: { count: 2, latest: '2026-10-28' },
		run: { weeks: [], inARow: 0 },
	},
	quiet: [quiet(4, 12), quiet(5, 30)],
	withdrawStatusId: 8,
	pastRounds: [round({ id: 9, startsAt: '2026-11-03T15:00:00Z' })],
	hasJobs: true,
};

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-11-05T12:00:00Z') });
});
afterEach(() => vi.useRealTimers());

/** Today with every card holding something, two emails to confirm among them. */
async function fullToday() {
	mockRoutes({
		'GET /api/today': () => full,
		'POST /api/mail/sync-sent': () => ({ skipped: 'recent' }),
		'GET /api/matches?limit=200': () => matchesResponse([matchItem({ id: 1, title: 'Chef' })]),
		'GET /api/mail/cards': () => ({
			cards: [
				emailCard({ ask: [proposal()] }),
				emailCard({
					mail: { ...mailRef({ id: 2, gmailId: 'g2' }), interviewId: null },
					ask: [proposal({ id: 2, mail: mailRef({ id: 2, gmailId: 'g2' }) })],
				}),
			],
		}),
		'GET /api/mail/pending': () => ({ messages: [] }),
		'GET /api/mail/progress': () => idleProgress,
		'GET /api/drafts?open=1': () => ({
			drafts: [thankYou({ gmailUrl: 'https://mail.google.com/y' })],
		}),
		'GET /api/wrapup': () => ({ items: [wrapUpItem()] }),
		'GET /api/calendar/asks': () => ({ asks: [ask] }),
	});
	render(
		<MemoryRouter>
			<Today />
		</MemoryRouter>,
	);
	// Every card has drawn.
	await screen.findByText(/Acme intro call/);
	const email = await screen.findByRole('region', { name: 'From your email' });
	expect(await within(email).findAllByRole('button', { name: /^Confirm/ })).toHaveLength(2);
	await within(await screen.findByRole('region', { name: /Drafts to send/ })).findByRole('link', {
		name: /Open in Gmail/,
	});
	await screen.findByRole('button', { name: 'Wrap up' });
	await screen.findByRole('link', { name: /Chef/ });
	return document.body;
}

describe('Today with every card full', () => {
	it('fills only the thank-you and calendar buttons; Confirm and Wrap up are outlined', async () => {
		const page = await fullToday();
		const drafts = screen.getByRole('region', { name: /Drafts to send/ });
		const calendar = screen.getByRole('region', { name: 'From your calendar' });
		// What matters most on Today: sending a thank-you, and answering an invite.
		expect(filledPrimaries(page).map((el) => el.textContent?.trim())).toEqual([
			'Open in Gmail',
			'Add round',
		]);
		expect(within(drafts).getByRole('link', { name: /Open in Gmail/ })).not.toHaveAttribute(
			'data-variant',
			'outline',
		);
		expect(within(calendar).getByRole('button', { name: 'Add round' })).not.toHaveAttribute(
			'data-variant',
			'outline',
		);
		const email = screen.getByRole('region', { name: 'From your email' });
		for (const el of [
			...within(email).getAllByRole('button', { name: /^Confirm/ }),
			screen.getByRole('button', { name: 'Wrap up' }),
		])
			expect(el).toHaveAttribute('data-variant', 'outline');
	});

	it('every control is at least 44px tall on a phone', async () => {
		const page = await fullToday();
		// The thank-you line's Open link and Withdraw are among them.
		expect(screen.getByRole('link', { name: 'Open' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Withdraw/ })).toBeInTheDocument();
		const small = interactive(page)
			.filter((el) => !isTouchSized(el))
			.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim());
		expect(small).toEqual([]);
	});
});
