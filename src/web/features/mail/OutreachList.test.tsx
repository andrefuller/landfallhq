import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type JobListItem } from '../../../shared/api';
import type { OutreachItem, OutreachResponse } from '../../../shared/mail';
import { json, mockRoutes } from '../../test-api';
import { idleProgress, mailRef, running } from './fixtures';
import { OutreachList } from './OutreachList';

const inmail = (over: Partial<OutreachItem> = {}): OutreachItem => {
	const ref = mailRef({
		id: 5,
		fromName: 'Kim Example',
		fromEmail: 'inmail-hit-reply@linkedin.com',
		subject: 'Full Time Full Stack Developer',
		summary: 'Asks about a frontend-leaning Senior Full Stack Engineer role, hybrid in New York.',
	});
	return {
		...ref,
		via: 'linkedin',
		link: 'https://www.linkedin.com/messaging/thread/2-X/',
		company: '',
		role: 'Senior Full Stack Engineer',
		agency: 'Example Staffing',
		recruiterTitle: 'Senior Recruiter',
		count: 1,
		lastDate: ref.date,
		...over,
	};
};

const job = (id: number, title: string, company: string) =>
	({
		id,
		title,
		company: { id, name: company, logoUrl: null },
		status: { id: 1, label: 'Applied', role: 'applied', position: 1, isEnd: false, hidden: false },
	}) as JobListItem;

const answer = (o: Partial<OutreachResponse> = {}): OutreachResponse => ({
	messages: [inmail()],
	rejected: [],
	lookback: { at: Date.UTC(2026, 10, 10, 12), days: 60, running: false },
	waiting: 0,
	...o,
});

function mount(first: OutreachResponse = answer(), extra: Record<string, () => unknown> = {}) {
	let current = first;
	const calls = mockRoutes({
		'GET /api/mail/outreach': () => current,
		'GET /api/mail/progress': () => idleProgress,
		'GET /api/jobs': () => ({ jobs: [job(7, 'Staff Software Engineer', 'Northwind Robotics')] }),
		'POST /api/mail/outreach/5/add': () => ({ jobId: 42, contactId: 9 }),
		'POST /api/mail/outreach/6/dismiss': () => ({ ok: true }),
		'POST /api/mail/5/assign': () => mailRef({ id: 5 }),
		...extra,
	});
	render(
		<MemoryRouter>
			<OutreachList />
		</MemoryRouter>,
	);
	return { calls, next: (r: OutreachResponse) => (current = r) };
}

describe('OutreachList', () => {
	it('says Loading… until the list arrives', async () => {
		mount();
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByRole('region', { name: 'New outreach' })).toBeInTheDocument();
	});

	it('a failed load says so quietly, and Try again loads the list', async () => {
		let fails = true;
		mount(answer(), {
			'GET /api/mail/outreach': () => (fails ? json(500, { error: 'boom' }) : answer()),
		});
		expect(await screen.findByText("Couldn't load recruiter messages.")).toBeInTheDocument();
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('region', { name: 'New outreach' })).toBeInTheDocument();
	});

	it("dates messages in the DOL time zone, not the browser's", async () => {
		mount(answer({ messages: [inmail({ lastDate: Date.UTC(2026, 10, 9, 15) })] }), {
			'GET /api/settings': () => ({
				...DEFAULT_SETTINGS,
				dol: { ...DEFAULT_SETTINGS.dol, timeZone: 'Pacific/Kiritimati' },
			}),
		});
		// 15:00 UTC on Nov 9 is already Nov 10 at UTC+14.
		expect(await screen.findByText(/· Nov 10$/)).toBeInTheDocument();
	});

	it('wraps a long sender address instead of clipping it', async () => {
		mount(answer({ messages: [inmail({ via: 'email', fromName: '' })] }));
		const line = await screen.findByText(/^inmail-hit-reply@linkedin\.com/);
		expect(line).toHaveClass('[overflow-wrap:anywhere]');
	});

	it('shows who wrote, how many messages, what they want and the LinkedIn link', async () => {
		mount(answer({ messages: [inmail({ count: 2, lastDate: Date.UTC(2026, 10, 9, 15) })] }));
		const card = await screen.findByRole('region', { name: 'New outreach' });
		expect(within(card).getByText('1 conversation')).toBeInTheDocument();
		expect(
			within(card).getByText(
				'Kim Example · Senior Recruiter, Example Staffing · LinkedIn · 2 messages · Nov 9',
			),
		).toBeInTheDocument();
		expect(within(card).getByRole('link', { name: /Open in LinkedIn/ })).toHaveAttribute(
			'href',
			'https://www.linkedin.com/messaging/thread/2-X/',
		);
		expect(within(card).getByLabelText('Role')).toHaveValue('Senior Full Stack Engineer');
		// The hiring company wasn't named: Add waits until they type one.
		expect(within(card).getByLabelText('Company')).toHaveValue('');
		expect(within(card).getByRole('button', { name: 'Add job' })).toBeDisabled();
	});

	it('says how many recruiter messages still wait for the AI to read them', async () => {
		mount(answer({ messages: [], waiting: 2 }));
		const card = await screen.findByRole('region', { name: 'New outreach' });
		expect(
			await within(card).findByText(
				'2 more recruiter messages wait for the AI to read them (Needs Ollama when it is down). They show here once read.',
			),
		).toBeInTheDocument();
	});

	it('Add sends the company and role as edited, then links to the new job', async () => {
		const { calls } = mount();
		const card = await screen.findByRole('region', { name: 'New outreach' });
		await userEvent.type(within(card).getByLabelText('Company'), '  Dental Co ');
		await userEvent.click(within(card).getByRole('button', { name: 'Add job' }));
		expect(calls).toContainEqual({
			method: 'POST',
			url: '/api/mail/outreach/5/add',
			body: { company: 'Dental Co', title: 'Senior Full Stack Engineer' },
		});
		expect(
			await within(card).findByText(/Added Senior Full Stack Engineer at Dental Co/),
		).toBeInTheDocument();
		expect(within(card).getByRole('link', { name: 'Open job' })).toHaveAttribute(
			'href',
			'/pipeline?job=42',
		);
	});

	it('Add folds the card away and drops the count at once, then the Added line flashes', async () => {
		let reply: (r: Response) => void = () => {};
		mount(answer(), {
			'POST /api/mail/outreach/5/add': () => new Promise<Response>((r) => (reply = r)),
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		const row = within(card)
			.getByText('Full Time Full Stack Developer')
			.closest('li') as HTMLElement;
		await userEvent.type(within(card).getByLabelText('Company'), 'Dental Co');
		const add = within(card).getByRole('button', { name: 'Add job' });
		await userEvent.click(add);
		expect(row).toHaveAttribute('aria-hidden', 'true');
		expect(add).toBeDisabled();
		expect(within(card).getByText('none to decide')).toBeInTheDocument();
		await act(async () => reply(json(200, { jobId: 42, contactId: 9 })));
		const line = (
			await within(card).findByText(/Added Senior Full Stack Engineer at Dental Co/)
		).closest('li') as HTMLElement;
		expect(line).toHaveAttribute('data-pulse', 'ok');
	});

	it("Dismiss brings the card back with a note if it can't be saved", async () => {
		let reply: (r: Response) => void = () => {};
		mount(answer(), {
			'POST /api/mail/outreach/5/dismiss': () => new Promise<Response>((r) => (reply = r)),
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		const row = within(card)
			.getByText('Full Time Full Stack Developer')
			.closest('li') as HTMLElement;
		await userEvent.click(within(row).getByRole('button', { name: 'Dismiss' }));
		expect(row).toHaveAttribute('aria-hidden', 'true');
		await act(async () => reply(json(500, { error: 'boom' })));
		expect(await within(row).findByRole('alert')).toHaveTextContent("Couldn't dismiss it.");
		expect(row).not.toHaveAttribute('aria-hidden');
		expect(within(card).getByText('1 conversation')).toBeInTheDocument();
	});

	it('Attach sends the picked job; Dismiss removes the row', async () => {
		const second = inmail({ id: 6, subject: 'Second' });
		const { calls, next } = mount(answer({ messages: [inmail(), second] }));
		const card = await screen.findByRole('region', { name: 'New outreach' });
		next(answer({ messages: [second] }));
		const first = within(card)
			.getByText('Full Time Full Stack Developer')
			.closest('li') as HTMLElement;
		await userEvent.selectOptions(
			within(first).getByRole('combobox', { name: 'Attach to job' }),
			'7',
		);
		await userEvent.click(within(first).getByRole('button', { name: 'Attach' }));
		expect(calls).toContainEqual({ method: 'POST', url: '/api/mail/5/assign', body: { jobId: 7 } });
		expect(await within(card).findByText('1 conversation')).toBeInTheDocument();
		next(answer({ messages: [] }));
		await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
		expect(calls).toContainEqual({
			method: 'POST',
			url: '/api/mail/outreach/6/dismiss',
			body: undefined,
		});
		expect(await within(card).findByText('none to decide')).toBeInTheDocument();
	});

	it('after Add or Attach the card reloads: the count drops and the new job is pickable', async () => {
		let jobs = [job(7, 'Staff Software Engineer', 'Northwind Robotics')];
		const { next } = mount(answer({ messages: [inmail(), inmail({ id: 6, subject: 'Second' })] }), {
			'GET /api/jobs': () => ({ jobs }),
			'POST /api/mail/outreach/6/add': () => ({ jobId: 42, contactId: 9 }),
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		expect(within(card).getByText('2 conversations')).toBeInTheDocument();
		jobs = [...jobs, job(42, 'Platform Engineer', 'Dental Co')];
		next(answer({ messages: [inmail()] }));
		const second = within(card).getByText('Second').closest('li') as HTMLElement;
		await userEvent.type(within(second).getByLabelText('Company'), 'Dental Co');
		await userEvent.click(within(second).getByRole('button', { name: 'Add job' }));
		expect(await within(card).findByText('1 conversation')).toBeInTheDocument();
		expect(
			await within(card).findByRole('option', { name: 'Dental Co · Platform Engineer' }),
		).toBeInTheDocument();
		expect(within(card).getByRole('link', { name: 'Open job' })).toHaveAttribute(
			'href',
			'/pipeline?job=42',
		);
	});

	it('one already handled elsewhere (409) just leaves the list', async () => {
		const { next } = mount(answer(), {
			'POST /api/mail/outreach/5/add': () =>
				new Response(JSON.stringify({ error: 'conflict' }), { status: 409 }),
		});
		next(answer({ messages: [] }));
		const card = await screen.findByRole('region', { name: 'New outreach' });
		await userEvent.type(within(card).getByLabelText('Company'), 'Dental Co');
		await userEvent.click(within(card).getByRole('button', { name: 'Add job' }));
		expect(await within(card).findByText('none to decide')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('Dismiss and a 409 reload the list but not the jobs (no job changed)', async () => {
		let jobReads = 0;
		const { next } = mount(answer({ messages: [inmail(), inmail({ id: 6, subject: 'Second' })] }), {
			'GET /api/jobs': () => {
				jobReads++;
				return { jobs: [job(7, 'Staff Software Engineer', 'Northwind Robotics')] };
			},
			'POST /api/mail/outreach/5/dismiss': () =>
				new Response(JSON.stringify({ error: 'conflict' }), { status: 409 }),
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		await waitFor(() => expect(jobReads).toBe(1));
		next(answer({ messages: [inmail()] }));
		const second = within(card).getByText('Second').closest('li') as HTMLElement;
		await userEvent.click(within(second).getByRole('button', { name: 'Dismiss' }));
		expect(await within(card).findByText('1 conversation')).toBeInTheDocument();
		next(answer({ messages: [] }));
		await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
		expect(await within(card).findByText('none to decide')).toBeInTheDocument();
		expect(jobReads).toBe(1);
	});

	it('Look back sends the chosen days and reloads the list when the check finishes', async () => {
		let progress = [idleProgress];
		const { calls, next } = mount(answer({ messages: [] }), {
			'POST /api/mail/outreach/lookback': () => new Response('{"started":true}', { status: 202 }),
			'GET /api/mail/progress': () => progress.shift() ?? idleProgress,
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		expect(within(card).getByText(/Last looked back 60 days on Nov 10/)).toBeInTheDocument();
		await userEvent.selectOptions(
			within(card).getByRole('combobox', { name: 'Look back for recruiter messages' }),
			'180',
		);
		next(answer({ lookback: { at: Date.UTC(2026, 10, 11, 12), days: 180, running: false } }));
		progress = [running(1, 3, 0), idleProgress];
		await userEvent.click(within(card).getByRole('button', { name: 'Look back' }));
		expect(calls).toContainEqual({
			method: 'POST',
			url: '/api/mail/outreach/lookback',
			body: { days: 180 },
		});
		expect(
			await within(card).findByText('1 conversation', {}, { timeout: 4000 }),
		).toBeInTheDocument();
	});

	it('lists what the AI turned down under Not outreach, with Move to outreach', async () => {
		const turned = inmail({ id: 8, subject: 'Join our webinar', summary: 'A webinar invite.' });
		const { calls, next } = mount(answer({ messages: [], rejected: [turned] }), {
			'POST /api/mail/outreach/8/restore': () => ({ ok: true }),
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		await userEvent.click(within(card).getByText('Not outreach (1): messages the AI turned down'));
		next(answer({ messages: [{ ...turned }], rejected: [] }));
		await userEvent.click(within(card).getByRole('button', { name: 'Move to outreach' }));
		expect(calls).toContainEqual({
			method: 'POST',
			url: '/api/mail/outreach/8/restore',
			body: undefined,
		});
		await waitFor(() => expect(within(card).getByText('1 conversation')).toBeInTheDocument());
		expect(within(card).queryByText(/Not outreach/)).not.toBeInTheDocument();
	});

	it('Move to outreach folds the row away at once, and the message flashes as it lands in the outreach', async () => {
		const turned = inmail({ id: 8, subject: 'Join our webinar', summary: 'A webinar invite.' });
		let reply: (r: Response) => void = () => {};
		const { next } = mount(answer({ messages: [], rejected: [turned] }), {
			'POST /api/mail/outreach/8/restore': () => new Promise<Response>((r) => (reply = r)),
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		await userEvent.click(within(card).getByText('Not outreach (1): messages the AI turned down'));
		const move = within(card).getByRole('button', { name: 'Move to outreach' });
		const row = move.closest('li') as HTMLElement;
		await userEvent.click(move);
		expect(row).toHaveAttribute('aria-hidden', 'true');
		expect(move).toBeDisabled();
		next(answer({ messages: [turned], rejected: [] }));
		await act(async () => reply(json(200, { ok: true })));
		// Once the fold has played it shows with the outreach, with the outreach's buttons.
		const dismiss = await within(card).findByRole('button', { name: 'Dismiss' });
		const landed = dismiss.closest('li') as HTMLElement;
		expect(within(landed).getByText('Join our webinar')).toBeInTheDocument();
		expect(landed).toHaveAttribute('data-pulse', 'ok');
	});

	it("Move to outreach brings the row back with a note if it can't be moved", async () => {
		const turned = inmail({ id: 8, subject: 'Join our webinar', summary: 'A webinar invite.' });
		mount(answer({ messages: [], rejected: [turned] }), {
			'POST /api/mail/outreach/8/restore': () => json(500, { error: 'boom' }),
		});
		const card = await screen.findByRole('region', { name: 'New outreach' });
		await userEvent.click(within(card).getByText('Not outreach (1): messages the AI turned down'));
		const move = within(card).getByRole('button', { name: 'Move to outreach' });
		const row = move.closest('li') as HTMLElement;
		await userEvent.click(move);
		expect(await within(row).findByRole('alert')).toHaveTextContent("Couldn't move it. Try again.");
		expect(row).not.toHaveAttribute('aria-hidden');
		expect(move).toBeEnabled();
	});
});
