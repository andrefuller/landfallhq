import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import type { GoogleStatus } from '../../../shared/google';
import type { MailProgressResponse } from '../../../shared/mail';
import { json, mockRoutes } from '../../test-api';
import { DolOff } from '../../test-dol';
import { idleProgress, running } from '../mail/fixtures';
import { GoogleSettings } from './GoogleSettings';

let hidden = { total: 0, items: [] as unknown[] };

const REDIRECT = 'http://localhost:8090/api/google/callback';

const base: GoogleStatus = {
	configured: false,
	connected: false,
	needsReconnect: false,
	email: null,
	redirectUri: REDIRECT,
	scopes: [],
	lastRuns: [],
	ollamaReady: true,
};

function setup(
	status: Partial<GoogleStatus>,
	path = '/settings/google',
	progress: () => MailProgressResponse = () => idleProgress,
	wrap: (n: ReactNode) => ReactNode = (n) => n,
) {
	const calls = mockRoutes({
		'GET /api/mail/progress': progress,
		'POST /api/google/run/mail': () => new Response('{"started":true}', { status: 202 }),
		'GET /api/google/status': () => ({ ...base, ...status }),
		'GET /api/settings': () => ({
			...DEFAULT_SETTINGS,
			google: { ...DEFAULT_SETTINGS.google, clientId: status.configured ? 'cid' : '' },
		}),
		'GET /api/google/send-as': () => ({ addresses: ['renee@gmail.com', 'renee@ellis.example'] }),
		'PUT /api/google/client': () => new Response(null, { status: 204 }),
		'PUT /api/settings': () => DEFAULT_SETTINGS,
		'POST /api/google/disconnect': () => new Response(null, { status: 204 }),
		'GET /api/mail/hidden': () => hidden,
	});
	render(
		wrap(
			<MemoryRouter initialEntries={[path]}>
				<GoogleSettings />
			</MemoryRouter>,
		),
	);
	return calls;
}

describe('GoogleSettings', () => {
	afterEach(() => {
		hidden = { total: 0, items: [] };
	});

	it('says Loading… until the settings arrive', async () => {
		setup({});
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
		expect(screen.getByRole('button', { name: /Copy/ })).toBeInTheDocument();
	});

	it('a failed load offers Try again, which loads the settings', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/google/status': () => (fails ? json(500, { error: 'boom' }) : base),
			'GET /api/settings': () => DEFAULT_SETTINGS,
		});
		render(
			<MemoryRouter>
				<GoogleSettings />
			</MemoryRouter>,
		);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load Google settings.");
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
		expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
	});

	it('shows the setup steps and the redirect address with a Copy button', async () => {
		setup({});
		expect(await screen.findByText(REDIRECT)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Copy redirect address' })).toBeInTheDocument();
		const steps = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
		expect(steps).toHaveLength(6);
		expect(steps[1]).toMatch(/Gmail API.*Calendar API/);
		expect(steps[3]).toMatch(/Testing.*Add users/);
		expect(screen.queryByRole('button', { name: 'Connect Google account' })).toBeNull();
	});

	it('saves the client ID and secret', async () => {
		const calls = setup({});
		await userEvent.type(await screen.findByLabelText('Client ID'), 'cid');
		await userEvent.type(screen.getByLabelText('Client secret'), 'shh');
		await userEvent.click(screen.getByRole('button', { name: 'Save client' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			method: 'PUT',
			url: '/api/google/client',
			body: { clientId: 'cid', clientSecret: 'shh' },
		});
	});

	it('offers Connect Google account when configured but not connected', async () => {
		setup({ configured: true });
		expect(
			await screen.findByRole('button', { name: 'Connect Google account' }),
		).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
	});

	it('shows the email, Disconnect and the From picker when connected', async () => {
		const calls = setup({ configured: true, connected: true, email: 'renee@gmail.com' });
		expect(await screen.findByText('renee@gmail.com')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Connect Google account' })).toBeNull();
		const from = await screen.findByLabelText('From address');
		expect(await screen.findByRole('option', { name: 'renee@ellis.example' })).toBeInTheDocument();
		await userEvent.selectOptions(from, 'renee@ellis.example');
		await userEvent.clear(screen.getByLabelText('Calendar ID'));
		await userEvent.type(screen.getByLabelText('Calendar ID'), 'work');
		await userEvent.click(
			within(screen.getByRole('region', { name: 'Drafts and calendar' })).getByRole('button', {
				name: 'Save',
			}),
		);
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			method: 'PUT',
			url: '/api/settings',
			body: { google: { fromAddress: 'renee@ellis.example', calendarId: 'work' } },
		});
		await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
		await waitFor(() => expect(calls).toHaveLength(2));
		expect(calls[1]).toMatchObject({ method: 'POST', url: '/api/google/disconnect' });
	});

	it('shows Hidden mail behind a count when connected and some is hidden', async () => {
		hidden = { total: 2, items: [] };
		setup({ configured: true, connected: true, email: 'renee@gmail.com' });
		expect(await screen.findByText('Hidden mail (2): not about jobs')).toBeInTheDocument();
	});

	it('shows Reconnect Google when the connection needs reconnecting', async () => {
		setup({ configured: true, connected: true, needsReconnect: true, email: 'renee@gmail.com' });
		expect(await screen.findByRole('button', { name: 'Reconnect Google' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Connect Google account' })).toBeNull();
	});

	it('explains a failed connection from ?error=', async () => {
		setup({ configured: true }, '/settings/google?error=scopes');
		expect(await screen.findByRole('alert')).toHaveTextContent(/both Gmail and Calendar/);
	});

	it('explains a logged-out return from ?error=logged_out', async () => {
		setup({ configured: true }, '/settings/google?error=logged_out');
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'You were logged out. Log in, then press Connect again.',
		);
	});

	// Ruling 10: only our own codes are looked up.
	it.each(['__proto__', 'constructor', 'toString'])('ignores ?error=%s', async (code) => {
		setup({ configured: true }, `/settings/google?error=${code}`);
		expect(
			await screen.findByRole('button', { name: 'Connect Google account' }),
		).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	describe('job alerts card', () => {
		const connected = { configured: true, connected: true, email: 'renee@gmail.com' };
		const card = async () => within(await screen.findByRole('region', { name: 'Job alerts' }));

		it('shows the current senders as chips', async () => {
			setup(connected);
			const c = await card();
			expect(c.getByText('jobalerts-noreply@linkedin.com')).toBeInTheDocument();
			expect(
				c.getByRole('button', { name: 'Remove jobalerts-noreply@linkedin.com' }),
			).toBeVisible();
			expect(c.getByLabelText('Daily list at')).toHaveValue('07:00');
			expect(c.getByText(/America\/New_York\. Makes the Matches list/)).toBeInTheDocument();
		});

		it('Add appends a lowercase address and rejects a non-address', async () => {
			setup(connected);
			const c = await card();
			const input = c.getByPlaceholderText('alerts@example.com');
			await userEvent.type(input, 'Jobs@Example.COM');
			await userEvent.click(c.getByRole('button', { name: 'Add' }));
			expect(c.getByText('jobs@example.com')).toBeInTheDocument();
			expect(input).toHaveValue('');
			await userEvent.type(input, 'not-an-address');
			await userEvent.click(c.getByRole('button', { name: 'Add' }));
			expect(c.getByRole('alert')).toHaveTextContent(/email address/);
			expect(c.queryByText('not-an-address')).toBeNull();
			await userEvent.clear(input);
			await userEvent.type(input, 'JOBS@example.com');
			await userEvent.click(c.getByRole('button', { name: 'Add' }));
			expect(c.getAllByText('jobs@example.com')).toHaveLength(1);
		});

		it('remove drops one', async () => {
			setup(connected);
			const c = await card();
			await userEvent.click(
				c.getByRole('button', { name: 'Remove jobalerts-noreply@linkedin.com' }),
			);
			expect(c.queryByText('jobalerts-noreply@linkedin.com')).toBeNull();
		});

		it('Save sends the whole google object with the new values', async () => {
			const calls = setup(connected);
			const c = await card();
			await userEvent.type(c.getByPlaceholderText('alerts@example.com'), 'A@b.co');
			await userEvent.click(c.getByRole('button', { name: 'Add' }));
			await userEvent.type(c.getByLabelText('Gmail label (optional)'), 'Job alerts');
			await userEvent.clear(c.getByLabelText('Daily list at'));
			await userEvent.type(c.getByLabelText('Daily list at'), '06:30');
			await userEvent.click(c.getByRole('button', { name: 'Save' }));
			await waitFor(() => expect(calls).toHaveLength(1));
			expect(calls[0]).toMatchObject({
				method: 'PUT',
				url: '/api/settings',
				body: {
					google: {
						...DEFAULT_SETTINGS.google,
						clientId: 'cid',
						alertSenders: ['jobalerts-noreply@linkedin.com', 'a@b.co'],
						alertLabel: 'Job alerts',
						dailyTime: '06:30',
					},
				},
			});
		});

		it('Save includes a typed sender that was not Added, and refuses a bad one', async () => {
			const calls = setup(connected);
			const c = await card();
			const input = c.getByPlaceholderText('alerts@example.com');
			await userEvent.type(input, 'not-an-address');
			await userEvent.click(c.getByRole('button', { name: 'Save' }));
			expect(c.getByRole('alert')).toHaveTextContent(/email address/);
			expect(calls).toHaveLength(0);
			await userEvent.clear(input);
			await userEvent.type(input, 'New@Jobs.co');
			await userEvent.click(c.getByRole('button', { name: 'Save' }));
			await waitFor(() => expect(calls).toHaveLength(1));
			expect(calls[0]).toMatchObject({
				body: {
					google: { alertSenders: ['jobalerts-noreply@linkedin.com', 'new@jobs.co'] },
				},
			});
			expect(c.getByText('new@jobs.co')).toBeInTheDocument();
			expect(input).toHaveValue('');
		});

		it('blocks Save with no senders and no label', async () => {
			const calls = setup(connected);
			const c = await card();
			await userEvent.click(
				c.getByRole('button', { name: 'Remove jobalerts-noreply@linkedin.com' }),
			);
			await userEvent.click(c.getByRole('button', { name: 'Save' }));
			expect(c.getByRole('alert')).toHaveTextContent(/at least one sender or a Gmail label/);
			expect(calls).toHaveLength(0);
		});

		it('blocks Save with a bad time', async () => {
			const calls = setup(connected);
			const c = await card();
			await userEvent.clear(c.getByLabelText('Daily list at'));
			await userEvent.type(c.getByLabelText('Daily list at'), '25:00');
			await userEvent.click(c.getByRole('button', { name: 'Save' }));
			expect(c.getByRole('alert')).toHaveTextContent(/HH:MM/);
			expect(calls).toHaveLength(0);
		});

		it('is hidden when not connected or needing reconnect', async () => {
			setup({ configured: true });
			await screen.findByRole('region', { name: 'Set up your Google client' });
			expect(screen.queryByRole('region', { name: 'Job alerts' })).toBeNull();
		});

		it('is hidden when the connection needs reconnecting', async () => {
			setup({ ...connected, needsReconnect: true });
			await screen.findByRole('button', { name: 'Reconnect Google' });
			expect(screen.queryByRole('region', { name: 'Job alerts' })).toBeNull();
		});
	});

	describe('background runs', () => {
		afterEach(() => {
			vi.useRealTimers();
		});
		const connected = {
			configured: true,
			connected: true,
			email: 'renee@gmail.com',
			lastRuns: [
				{
					job: 'mail',
					lastRunAt: Date.UTC(2026, 10, 9, 12, 52),
					outcome: 'ok' as const,
					counts: {
						replies: 12,
						triaged: 4,
						skipped: 45,
						skipped_promotions: 14,
						skipped_unknown_sender: 31,
					},
					error: null,
					lastFound: null,
				},
			],
		};

		it("shows run times in the DOL time zone, not the browser's", async () => {
			mockRoutes({
				'GET /api/mail/progress': () => idleProgress,
				'GET /api/google/status': () => ({
					...base,
					lastRuns: [{ ...connected.lastRuns[0], job: 'backup', counts: {} }],
				}),
				'GET /api/settings': () => ({
					...DEFAULT_SETTINGS,
					dol: { ...DEFAULT_SETTINGS.dol, timeZone: 'Pacific/Honolulu' },
				}),
			});
			render(
				<MemoryRouter>
					<GoogleSettings />
				</MemoryRouter>,
			);
			const card = await screen.findByRole('region', { name: 'Background runs' });
			// 12:52 UTC is 2:52 AM in Honolulu.
			expect(within(card).getByText(/^Nov 9, 2:52\sAM · OK/)).toBeInTheDocument();
		});

		it('shows backup and reminder errors even while Google is disconnected', async () => {
			setup({
				lastRuns: [
					{
						job: 'backup',
						lastRunAt: Date.UTC(2026, 10, 11, 7),
						outcome: 'error',
						counts: {},
						error: 'BACKUP_DIR is not set, so there is nowhere to write the backup',
						lastFound: null,
					},
				],
			});
			const card = await screen.findByRole('region', { name: 'Background runs' });
			expect(within(card).getByText('Nightly backup')).toBeInTheDocument();
			expect(within(card).getByText(/Failed · BACKUP_DIR is not set/)).toBeInTheDocument();
		});

		it('lists the last mail check with its skip reasons in words, and Run now starts one', async () => {
			const calls = setup(connected);
			const card = await screen.findByRole('region', { name: 'Background runs' });
			expect(within(card).getByText('Mail check')).toBeInTheDocument();
			expect(
				within(card).getByText('Skipped 31 from unknown senders, 14 promotions'),
			).toBeInTheDocument();
			await userEvent.click(within(card).getByRole('button', { name: 'Run now' }));
			await waitFor(() =>
				expect(calls).toContainEqual({
					method: 'POST',
					url: '/api/google/run/mail',
					body: undefined,
				}),
			);
		});

		it('lists the reminder, DOL shortfall and backup jobs with their errors', async () => {
			const run = (job: string, error: string) => ({
				job,
				lastRunAt: Date.UTC(2026, 10, 10, 9, 30),
				outcome: 'error' as const,
				counts: {},
				error,
				lastFound: null,
			});
			setup({
				...connected,
				lastRuns: [
					run('reminders', 'ntfy rejected'),
					run('dol_shortfall', 'ntfy unreachable'),
					run('backup', 'a backup is already running'),
				],
			});
			const card = await screen.findByRole('region', { name: 'Background runs' });
			for (const [label, error] of [
				['Interview reminders', 'ntfy rejected'],
				['DOL shortfall check', 'ntfy unreachable'],
				['Nightly backup', 'a backup is already running'],
			] as const) {
				const row = within(card).getByText(label).closest('div.flex') as HTMLElement;
				expect(within(row).getByText(new RegExp(`· Failed · ${error}$`))).toBeInTheDocument();
			}
		});

		it('leaves the DOL shortfall check out while DOL is off', async () => {
			const run = (job: string) => ({
				job,
				lastRunAt: Date.UTC(2026, 10, 10, 9, 30),
				outcome: 'skipped' as const,
				counts: {},
				error: null,
				lastFound: null,
			});
			setup(
				{ ...connected, lastRuns: [run('dol_shortfall'), run('backup')] },
				'/settings/google',
				() => idleProgress,
				(n) => <DolOff>{n}</DolOff>,
			);
			const card = await screen.findByRole('region', { name: 'Background runs' });
			expect(within(card).getByText('Nightly backup')).toBeInTheDocument();
			expect(within(card).queryByText('DOL shortfall check')).not.toBeInTheDocument();
		});

		it('says "nothing new" for an empty run and keeps the last run that found something', async () => {
			setup({
				...connected,
				lastRuns: [
					{
						job: 'mail',
						lastRunAt: Date.UTC(2026, 10, 10, 9, 30),
						outcome: 'ok' as const,
						counts: { parsed: 0, archived: 0, replies: 0, skipped: 2, skipped_newsletter: 2 },
						error: null,
						lastFound: {
							at: Date.UTC(2026, 10, 10, 9, 29),
							counts: { parsed: 5, archived: 5, replies: 0 },
						},
					},
				],
			});
			const card = await screen.findByRole('region', { name: 'Background runs' });
			expect(within(card).getByText(/· OK · nothing new$/)).toBeInTheDocument();
			expect(within(card).getByText(/^Last found something .* · 5 .*, 5 .*$/)).toBeInTheDocument();
		});

		it('shows no "last found" line when the last run is the one that found something', async () => {
			const [last] = connected.lastRuns;
			if (!last) throw new Error('fixture');
			setup({
				...connected,
				lastRuns: [{ ...last, lastFound: { at: last.lastRunAt, counts: last.counts } }],
			});
			const card = await screen.findByRole('region', { name: 'Background runs' });
			expect(within(card).queryByText(/Last found something/)).not.toBeInTheDocument();
			expect(within(card).queryByText(/nothing new/)).not.toBeInTheDocument();
		});

		it('shows the running mail check, polled every 2 seconds until it finishes', async () => {
			vi.useFakeTimers();
			const answers = [running(3, 12, 7), idleProgress];
			let asked = 0;
			setup(connected, '/settings/google', () => {
				asked++;
				return answers[Math.min(asked, answers.length) - 1] as MailProgressResponse;
			});
			await act(() => vi.advanceTimersByTimeAsync(0));
			expect(screen.getByText('Checking mail: 3 of 12 · 7 skipped')).toBeInTheDocument();
			await act(() => vi.advanceTimersByTimeAsync(2000));
			expect(screen.queryByText(/Checking mail/)).not.toBeInTheDocument();
			await act(() => vi.advanceTimersByTimeAsync(10_000));
			expect(asked).toBe(2);
		});
	});

	it('When an email arrives saves each kind and shows status as always asking', async () => {
		const calls = setup({ configured: true, connected: true, email: 'renee@gmail.com' });
		const section = await screen.findByRole('region', { name: 'When an email arrives' });
		for (const name of ['New people', 'New rounds', 'Tasks', 'Prep tips'])
			expect(within(section).getByLabelText(name)).toHaveValue('ask');
		expect(within(section).getByText(/always asks first/i)).toHaveTextContent(
			/Status changes \(Rejected, Offer\): always asks first/,
		);
		expect(within(section).queryByLabelText(/Status/)).toBeNull();
		expect(
			within(section).getByText(
				"Interview advice, saved to the round's notes, or to the job's notes when there's no round.",
			),
		).toBeInTheDocument();

		await userEvent.selectOptions(within(section).getByLabelText('New people'), 'auto');
		await userEvent.selectOptions(within(section).getByLabelText('Prep tips'), 'auto');
		await userEvent.click(within(section).getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			method: 'PUT',
			url: '/api/settings',
			body: {
				google: {
					whenEmailArrives: { contact: 'auto', interview: 'ask', task: 'ask', prep: 'auto' },
				},
			},
		});
		expect(await within(section).findByText('Saved.')).toBeInTheDocument();
	});
});
