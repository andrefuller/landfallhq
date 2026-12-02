import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactDetail, InterviewRow, JobListItem, TodayResponse } from '../shared/api';
import { DEFAULT_SETTINGS } from '../shared/api';
import { analyticsResponse } from './features/analytics/fixtures';
import { ChatView } from './features/ask/ChatView';
import { settings } from './features/ask/fixtures';
import { DeleteContactDialog } from './features/contacts/ContactActions';
import { InteractionForm } from './features/contacts/InteractionForm';
import { DeleteRoundDialog } from './features/interviews/DeleteRoundDialog';
import { AppliedDialog } from './features/jobs/AppliedDialog';
import { DeleteJobDialog } from './features/jobs/DeleteJobDialog';
import { Announcer } from './features/moments/announce';
import { NotifySettings } from './features/notify/NotifySettings';
import { settings as aiSettings } from './features/settings/ai/ai-settings-fixtures';
import { TaskModels } from './features/settings/ai/TaskModels';
import { NORTHWIND_WITH_DOL } from './features/threads/northwind-review';
import { ThreadReviewSheet } from './features/threads/ThreadReview';
import { wrapUpItem } from './features/wrapup/fixtures';
import { WrapUpList } from './features/wrapup/WrapUpList';
import { Analytics } from './pages/Analytics';
import { Contacts } from './pages/Contacts';
import { Today } from './pages/Today';
import { json, mockRoutes } from './test-api';
import { DolOff } from './test-dol';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('while DOL is off', () => {
	it('Today has no DOL tile', async () => {
		const body: TodayResponse = {
			today: '2026-11-05',
			timeZone: 'America/New_York',
			greetingName: 'casey',
			interviews: [],
			tomorrow: [],
			tasks: [],
			dol: null,
			quiet: [],
			withdrawStatusId: 8,
			pastRounds: [],
			hasJobs: true,
		};
		mockRoutes({
			'GET /api/today': () => body,
			'POST /api/mail/sync-sent': () => ({ skipped: 'recent' }),
		});
		render(
			<MemoryRouter>
				<Today />
			</MemoryRouter>,
		);
		await screen.findByRole('region', { name: 'Tasks due' });
		expect(screen.queryByText('DOL work search')).not.toBeInTheDocument();
		expect(screen.queryByText('Open DOL log')).not.toBeInTheDocument();
	});

	it('Analytics has no activity tiles, no weekly activity chart and no Since layoff range', async () => {
		localStorage.setItem('landfallhq.filters.analytics.range', '"layoff"');
		mockRoutes({
			'GET /api/analytics?range=layoff': () => analyticsResponse({ dolOn: false, range: '8w' }),
			'GET /api/analytics?range=8w': () => analyticsResponse({ dolOn: false, range: '8w' }),
		});
		render(<Analytics />);
		await screen.findByText('How far jobs get');
		expect(screen.queryByText('DOL activities this week')).not.toBeInTheDocument();
		expect(screen.queryByText('DOL weeks met')).not.toBeInTheDocument();
		expect(screen.queryByText('DOL activities per week')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Since layoff' })).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: '8 weeks' })).toHaveAttribute('aria-pressed', 'true');
		expect(screen.getByText('Response rate')).toBeInTheDocument();
	});

	it('the applied dialog does not say it logged for DOL', async () => {
		mockRoutes({ 'POST /api/jobs/5/applied': () => json(201, {}) });
		const job = {
			id: 5,
			title: 'Engineer',
			applyMethod: null,
			applyTarget: null,
			company: { id: 1, name: 'Acme', logoUrl: null },
		} as unknown as JobListItem;
		render(
			<DolOff>
				<MemoryRouter>
					<AppliedDialog
						job={job}
						timeZone="America/New_York"
						onClose={() => {}}
						onDone={() => {}}
					/>
				</MemoryRouter>
			</DolOff>,
		);
		await userEvent.click(screen.getByRole('button', { name: 'I applied' }));
		expect(await screen.findByRole('status')).toHaveTextContent('Marked as applied');
		expect(screen.queryByText(/DOL/)).not.toBeInTheDocument();
	});

	it('the interaction form has no Counts for DOL box or result, and never asks for DOL', async () => {
		const calls = mockRoutes({ 'POST /api/interactions': () => json(201, { dol: null }) });
		render(
			<DolOff>
				<MemoryRouter>
					<InteractionForm jobId={1} timeZone="America/New_York" onLogged={() => {}} />
				</MemoryRouter>
			</DolOff>,
		);
		expect(screen.queryByLabelText('Counts for DOL')).not.toBeInTheDocument();
		expect(screen.queryByLabelText('Result')).not.toBeInTheDocument();
		await userEvent.type(screen.getByLabelText('Summary'), 'Spoke');
		await userEvent.click(screen.getByRole('button', { name: 'Log activity' }));
		expect(await screen.findByRole('status')).toHaveTextContent('Logged');
		expect(screen.queryByText(/DOL/)).not.toBeInTheDocument();
		expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ countsForDol: false });
	});

	it('Delete contact does not talk about DOL entries', () => {
		const contact = {
			id: 1,
			name: 'Sam Lee',
			jobs: [],
			interactions: [],
			tasks: [],
		} as unknown as ContactDetail;
		render(
			<DolOff>
				<DeleteContactDialog contact={contact} open onOpenChange={() => {}} onDeleted={() => {}} />
			</DolOff>,
		);
		expect(screen.getByRole('dialog')).not.toHaveTextContent('DOL');
	});

	it('Delete job leaves out the DOL suggestion and DOL log lines', async () => {
		mockRoutes({
			'GET /api/jobs/1/deletion': () => ({
				interviews: 0,
				calendarEvents: 0,
				applications: 1,
				documents: 0,
				pdfs: 0,
				gmailDrafts: 0,
				drafts: 0,
				dolSuggested: 2,
				dolKept: 3,
				offer: false,
			}),
		});
		render(
			<DolOff>
				<DeleteJobDialog
					open
					jobId={1}
					name="Staff Engineer at Acme"
					onOpenChange={() => {}}
					onDeleted={() => {}}
				/>
			</DolOff>,
		);
		await screen.findByText('1 application');
		expect(screen.getByRole('dialog')).not.toHaveTextContent('DOL');
	});

	it('Delete round leaves out the DOL lines', () => {
		const round = {
			id: 7,
			jobId: 1,
			round: 2,
			kind: 'technical',
			startsAt: '2026-11-12T15:00:00Z',
			durationMin: 45,
			location: null,
			people: null,
			prepNotes: null,
			outcome: 'pending',
			createdAt: 0,
		} as InterviewRow;
		render(
			<DolOff>
				<DeleteRoundDialog open round={round} onOpenChange={() => {}} onDeleted={() => {}} />
			</DolOff>,
		);
		expect(screen.getByRole('dialog')).not.toHaveTextContent('DOL');
	});

	it('the wrap-up list has no DOL form item', () => {
		render(
			<DolOff>
				<h2 id="wrap">To wrap up your search</h2>
				<WrapUpList item={wrapUpItem()} labelledBy="wrap" />
			</DolOff>,
		);
		expect(screen.getByRole('checkbox', { name: 'Pause new matches' })).toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /DOL form/ })).not.toBeInTheDocument();
	});

	it('Ask has no DOL chip or DOL in its footer', async () => {
		mockRoutes({ 'GET /api/settings': () => settings });
		render(
			<DolOff>
				<MemoryRouter>
					<Announcer>
						<ChatView chatId={null} onChatId={() => {}} suggestions />
					</Announcer>
				</MemoryRouter>
			</DolOff>,
		);
		expect(await screen.findByText(/Answers use your jobs/)).not.toHaveTextContent('DOL');
		expect(screen.queryByRole('button', { name: 'DOL left this week?' })).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Quiet 2+ weeks?' })).toBeInTheDocument();
	});

	it('notification settings have no DOL shortfall fields', async () => {
		mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'GET /api/settings/secrets': () => ({ secrets: [] }),
		});
		render(
			<DolOff>
				<NotifySettings />
			</DolOff>,
		);
		await screen.findByText('Interview reminders');
		expect(screen.queryByText('DOL shortfall')).not.toBeInTheDocument();
		expect(screen.queryByLabelText('Check on')).not.toBeInTheDocument();
	});

	it('the thread review has no DOL section', () => {
		render(
			<DolOff>
				<ThreadReviewSheet review={NORTHWIND_WITH_DOL} onApplied={() => {}} onClose={() => {}} />
			</DolOff>,
		);
		expect(screen.queryByRole('region', { name: 'DOL' })).not.toBeInTheDocument();
		expect(screen.queryByText(/Log for DOL/)).not.toBeInTheDocument();
	});

	it('the Contacts empty state does not mention DOL', async () => {
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: [] }),
			'GET /api/settings': () => DEFAULT_SETTINGS,
		});
		render(
			<DolOff>
				<MemoryRouter>
					<Contacts />
				</MemoryRouter>
			</DolOff>,
		);
		expect(await screen.findByText(/No contacts yet/)).not.toHaveTextContent('DOL');
	});

	it('Settings → AI leaves out the DOL audit scan task', () => {
		const props = {
			ai: aiSettings.ai,
			models: {},
			dirty: 0,
			state: 'idle' as const,
			busy: false,
			refreshing: false,
			open: null,
			onOpenChange: () => {},
			error: '',
			onChangeTask: () => {},
			onRefresh: () => {},
			onDiscard: () => {},
			onSave: () => {},
		};
		const { unmount } = render(
			<DolOff>
				<TaskModels {...props} />
			</DolOff>,
		);
		expect(screen.queryByText(/DOL/)).not.toBeInTheDocument();
		unmount();
		render(<TaskModels {...props} />);
		expect(screen.getByText('Scan old mail for the DOL audit')).toBeInTheDocument();
	});
});
