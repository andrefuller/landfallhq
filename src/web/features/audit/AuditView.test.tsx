import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DolRow } from '../../../shared/api';
import type { AuditCandidate, AuditScanStatus, AuditWeek } from '../../../shared/audit';
import { json, mockRoutes } from '../../test-api';
import { AuditView } from './AuditView';

function dolRow(id: number, date: string, employer: string): DolRow {
	return {
		id,
		type: 'employer_contact',
		state: 'logged',
		date,
		position: 'Staff Software Engineer',
		employer,
		employerAddress: '',
		personNameTitle: '',
		method: 'Email',
		contactInfo: '',
		result: '',
		activity: '',
		choice: '',
		testActivity: '',
		section: null,
		origin: 'email',
		originId: null,
		sourceMessageId: 'x',
		jobId: null,
		loggedAt: 0,
		createdAt: 0,
		updatedAt: 0,
	};
}

function cand(id: number, extra: Partial<AuditCandidate> = {}): AuditCandidate {
	return {
		id,
		gmailId: `g${id}`,
		kind: 'sent',
		date: '2026-10-14',
		weekStart: '2026-10-12',
		subject: 'Re: Principal Engineer role: portfolio link',
		fromName: 'Renée',
		fromEmail: 'me@example.com',
		employer: 'Halcyon Pay',
		position: 'Principal Engineer, Payments',
		method: 'Email',
		contactInfo: 'kim@halcyon.example',
		knownCompany: true,
		addable: true,
		maxDate: '2026-11-15',
		sameEmployerThisWeek: false,
		...extra,
	};
}

function week(start: string, end: string, extra: Partial<AuditWeek> = {}): AuditWeek {
	return {
		start,
		end,
		required: 3,
		logged: [],
		count: 0,
		candidates: [],
		met: false,
		sameDay: false,
		short: false,
		current: false,
		...extra,
	};
}

const WEEKS: AuditWeek[] = [
	week('2026-08-31', '2026-09-06', {
		count: 3,
		met: true,
		logged: [
			dolRow(1, '2026-09-01', 'A'),
			dolRow(2, '2026-09-02', 'B'),
			dolRow(3, '2026-09-03', 'C'),
		],
	}),
	week('2026-10-12', '2026-10-18', {
		count: 1,
		met: false,
		sameDay: false,
		short: true,
		logged: [dolRow(4, '2026-10-13', 'Northwind Robotics')],
		candidates: [
			cand(1),
			cand(2, {
				kind: 'interview',
				date: '2026-10-16',
				employer: 'Northwind Robotics',
				subject: 'Interview confirmed: Thursday, Oct 16 at 11:00 AM',
				sameEmployerThisWeek: true,
			}),
			cand(3, {
				kind: 'confirmation',
				date: '2026-10-17',
				employer: 'Corvid Labs',
				position: 'Platform Engineer',
				method: 'Web site',
				contactInfo: '',
				subject: 'Thank you for applying to Corvid Labs',
				knownCompany: false,
				addable: false,
			}),
		],
	}),
	week('2026-11-09', '2026-11-15', { current: true }),
];

const idle: AuditScanStatus = {
	running: false,
	start: '2026-09-01',
	total: 340,
	scanned: 340,
	skipped: 210,
	read: 130,
	found: 18,
	current: null,
};

function mount(scan: () => AuditScanStatus = () => idle) {
	const calls = mockRoutes({
		'GET /api/audit/weeks': () => WEEKS,
		'GET /api/audit/scan': scan,
		'POST /api/audit/scan': () => ({ ...idle, running: true, scanned: 0 }),
		'POST /api/audit/candidates/1/add': () => ({ dolActivityId: 9 }),
		'POST /api/audit/candidates/3/add': () => ({ dolActivityId: 10 }),
		'POST /api/audit/candidates/1/dismiss': () => new Response(null, { status: 204 }),
		'POST /api/audit/weeks/2026-10-12/add-all': () => ({ added: 3, skipped: 0 }),
	});
	render(<AuditView />);
	return calls;
}

afterEach(() => {
	vi.useRealTimers();
});

describe('AuditView', () => {
	it('a failed load offers Try again, which loads the weeks', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/audit/weeks': () => (fails ? json(500, { error: 'internal' }) : WEEKS),
			'GET /api/audit/scan': () => idle,
		});
		render(<AuditView />);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the audit.");
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText(/required a week/)).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('shows each week as logged/required, with short weeks highlighted', async () => {
		mount();
		const first = await screen.findByRole('button', { name: /Aug 31 – Sep 6/ });
		expect(within(first).getByText('3/3')).toBeInTheDocument();
		expect(within(first).getByText('· audit start')).toBeInTheDocument();
		expect(first).toHaveAttribute('data-short', 'false');
		const short = screen.getByRole('button', { name: /Oct 12 – 18/ });
		expect(within(short).getByText('1/3')).toBeInTheDocument();
		expect(within(short).getByText('+3 found')).toBeInTheDocument();
		expect(short).toHaveAttribute('data-short', 'true');
		const now = screen.getByRole('button', { name: /Nov 9 – 15/ });
		expect(within(now).getByText('· this week')).toBeInTheDocument();
		expect(screen.getByText('3 required a week · 1 short')).toBeInTheDocument();
	});

	it('the open week lists logged rows and candidates with their subject, Add to log and Not an activity', async () => {
		mount();
		const short = await screen.findByRole('button', { name: /Oct 12 – 18/ });
		expect(short).toHaveAttribute('aria-expanded', 'true');
		const items = screen.getAllByRole('article');
		expect(items).toHaveLength(3);
		const first = items[0] as HTMLElement;
		expect(within(first).getByText('Sent email')).toBeInTheDocument();
		expect(
			within(first).getByText('"Re: Principal Engineer role: portfolio link"'),
		).toBeInTheDocument();
		expect(within(first).getByRole('button', { name: 'Add to log' })).toBeInTheDocument();
		expect(within(first).getByRole('button', { name: 'Not an activity' })).toBeInTheDocument();
		expect(
			within(items[1] as HTMLElement).getByText('Same employer already logged this week'),
		).toBeInTheDocument();
		expect(screen.getByText('Logged · 1')).toBeInTheDocument();
		expect(screen.getByText('Found in Gmail · 3')).toBeInTheDocument();
	});

	it('Add to log and Not an activity post for that candidate', async () => {
		const calls = mount();
		const first = (await screen.findAllByRole('article'))[0] as HTMLElement;
		await userEvent.click(within(first).getByRole('button', { name: 'Add to log' }));
		expect(calls[0]).toMatchObject({
			method: 'POST',
			url: '/api/audit/candidates/1/add',
			body: { date: '2026-10-14' },
		});
	});

	it('each card has an editable date, sent with Add to log', async () => {
		const calls = mount();
		const item = (await screen.findAllByRole('article'))[1] as HTMLElement;
		const date = within(item).getByLabelText('Date');
		expect(date).toHaveValue('2026-10-16');
		await userEvent.clear(date);
		await userEvent.type(date, '2026-10-15');
		await userEvent.click(within(item).getByRole('button', { name: 'Add to log' }));
		expect(calls[0]).toMatchObject({
			url: '/api/audit/candidates/2/add',
			body: { date: '2026-10-15' },
		});
	});

	it('an unknown employer shows the prefilled company and job form', async () => {
		const calls = mount();
		const item = (await screen.findAllByRole('article'))[2] as HTMLElement;
		expect(within(item).getByText('New employer')).toBeInTheDocument();
		expect(within(item).getByLabelText('Company')).toHaveValue('Corvid Labs');
		expect(within(item).getByLabelText('Position')).toHaveValue('Platform Engineer');
		expect(within(item).getByLabelText('Method')).toHaveValue('Web site');
		const create = within(item).getByRole('checkbox', {
			name: 'Create company and job (status Applied)',
		});
		expect(create).toBeChecked();
		await userEvent.type(within(item).getByLabelText('Contact info'), 'corvid.example/careers');
		await userEvent.click(within(item).getByRole('button', { name: 'Add to log' }));
		expect(calls[0]).toMatchObject({
			url: '/api/audit/candidates/3/add',
			body: {
				date: '2026-10-17',
				employer: 'Corvid Labs',
				position: 'Platform Engineer',
				method: 'Web site',
				contactInfo: 'corvid.example/careers',
				createJob: true,
			},
		});
	});

	it('Add all covers the open week only, and only known employers', async () => {
		const calls = mount();
		await screen.findAllByRole('article');
		expect(screen.queryByRole('button', { name: 'Add all 3 to this week' })).toBeNull();
		expect(
			screen.getByText('1 needs a closer look: its employer is new, so add it from its card.'),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Add all 2 to this week' }));
		expect(calls[0]).toMatchObject({ url: '/api/audit/weeks/2026-10-12/add-all' });
		expect(calls).toHaveLength(1);
	});

	it('Add all counts only what the server will add; the date input stops at the latest date', async () => {
		const weeks = [
			week('2026-11-09', '2026-11-15', {
				current: true,
				candidates: [
					cand(5, { date: '2026-11-09', weekStart: '2026-11-09' }),
					cand(6, {
						kind: 'interview',
						date: '2026-11-09',
						weekStart: '2026-11-09',
						addable: false,
						maxDate: '2026-11-08',
					}),
				],
			}),
		];
		mockRoutes({ 'GET /api/audit/weeks': () => weeks, 'GET /api/audit/scan': () => idle });
		render(<AuditView />);
		// The first week with candidates opens by itself.
		expect(await screen.findByRole('button', { name: 'Add all 1 to this week' })).toBeEnabled();
		const items = screen.getAllByRole('article');
		expect(within(items[1] as HTMLElement).getByLabelText('Date')).toHaveAttribute(
			'max',
			'2026-11-08',
		);
		expect(screen.queryByText(/employer is new/)).toBeNull();
	});

	it('names the week by its first day: Sunday–Saturday when weeks start on Sunday', async () => {
		mockRoutes({
			'GET /api/audit/weeks': () => [week('2026-11-08', '2026-11-14', { current: true })],
			'GET /api/audit/scan': () => idle,
		});
		render(<AuditView />);
		await userEvent.click(await screen.findByRole('button', { name: 'About weeks' }));
		expect((await screen.findAllByText(/Sunday–Saturday weeks/)).length).toBeGreaterThan(0);
		expect(screen.queryByText(/Monday–Sunday/)).toBeNull();
	});

	it('Not an activity dismisses it', async () => {
		const calls = mount();
		const first = (await screen.findAllByRole('article'))[0] as HTMLElement;
		await userEvent.click(within(first).getByRole('button', { name: 'Not an activity' }));
		expect(calls[0]).toMatchObject({ url: '/api/audit/candidates/1/dismiss' });
		expect(screen.getAllByRole('article')).toHaveLength(2);
	});

	it('shows the scan progress, polled every 2 seconds while it runs', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const answers: AuditScanStatus[] = [
			{ ...idle, running: true, scanned: 320, skipped: 210, read: 110, found: 18 },
			{ ...idle, running: true, scanned: 330, skipped: 215, read: 115, found: 18 },
			idle,
		];
		let asked = 0;
		mount(() => answers[Math.min(asked++, answers.length - 1)] as AuditScanStatus);
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(
			await screen.findByText('Scanned 320 of 340 · 210 skipped · 110 read by AI · 18 found'),
		).toBeInTheDocument();
		expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '320');
		expect(screen.getByRole('button', { name: 'Rescan' })).toBeDisabled();
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(
			screen.getByText('Scanned 330 of 340 · 215 skipped · 115 read by AI · 18 found'),
		).toBeInTheDocument();
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Rescan' })).toBeEnabled();
	});

	it('one failed progress read mid-scan does not stop the polling', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const answers: (AuditScanStatus | Response)[] = [
			{ ...idle, running: true, scanned: 320, skipped: 210, read: 110, found: 18 },
			json(500, { error: 'internal' }),
			{ ...idle, running: true, scanned: 330, skipped: 215, read: 115, found: 18 },
		];
		let asked = 0;
		mount(() => answers[Math.min(asked++, answers.length - 1)] as AuditScanStatus);
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(
			await screen.findByText('Scanned 320 of 340 · 210 skipped · 110 read by AI · 18 found'),
		).toBeInTheDocument();
		await act(() => vi.advanceTimersByTimeAsync(2000)); // the failed read
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(
			screen.getByText('Scanned 330 of 340 · 215 skipped · 115 read by AI · 18 found'),
		).toBeInTheDocument();
	});
});
