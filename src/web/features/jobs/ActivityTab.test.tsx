import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractionRow, JobDetail } from '../../../shared/api';
import type { ProposalItem } from '../../../shared/mail';
import { json, mockRoutes } from '../../test-api';
import { Activity } from './ActivityTab';

const call: InteractionRow = {
	id: 3,
	contactId: null,
	jobId: 1,
	kind: 'call',
	channel: null,
	direction: null,
	date: '2026-12-01',
	summary: 'Talked about the team',
	nextSteps: null,
	createdAt: 0,
};
const job = { id: 1, contacts: [], history: [], interactions: [call] } as unknown as JobDetail;
const now = Date.now();
const task = {
	id: 6,
	kind: 'task',
	payload: { title: 'Send availability' },
	state: 'applied',
	jobId: 1,
	job: { title: 'Staff Engineer', company: 'Acme' },
	mail: {
		id: 1,
		gmailId: 'g',
		threadId: 't',
		fromName: 'Pat',
		fromEmail: 'pat@acme.example',
		subject: 'Prep',
		date: now,
		summary: null,
	},
	createdAt: now,
	decidedAt: now,
} as unknown as ProposalItem;

/** A route that answers only when `release` is called. */
function held(answer: () => unknown) {
	let release: () => void = () => {};
	const gate = new Promise<void>((r) => {
		release = r;
	});
	return {
		route: async () => {
			await gate;
			return answer();
		},
		release: () => release(),
	};
}

function show(handlers: { onDeleted?: () => void; onUndone?: () => void } = {}) {
	render(
		<Activity
			job={job}
			statuses={[]}
			timeZone="UTC"
			recent={[task]}
			interviews={[]}
			onDeleted={handlers.onDeleted ?? (() => {})}
			onUndone={handlers.onUndone ?? (() => {})}
		/>,
	);
}
const entry = (name: RegExp) =>
	screen.getByRole('button', { name, hidden: true }).closest('li') as HTMLElement;

describe('Activity responds at once', () => {
	beforeEach(() => {
		vi.spyOn(window, 'confirm').mockReturnValue(true);
	});
	afterEach(() => vi.restoreAllMocks());

	it('a confirmed delete folds the entry away at once, and a second click sends nothing', async () => {
		const gone = held(() => new Response(null, { status: 204 }));
		const calls = mockRoutes({ 'DELETE /api/interactions/3': gone.route });
		const onDeleted = vi.fn();
		show({ onDeleted });
		const button = screen.getByRole('button', { name: /^Delete: Call/ });
		fireEvent.click(button);
		const li = entry(/^Delete: Call/);
		expect(li).toHaveAttribute('aria-hidden', 'true');
		expect(within(li).getByRole('button', { name: /^Delete: Call/, hidden: true })).toBeDisabled();
		fireEvent.click(button);
		gone.release();
		await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
		expect(calls).toHaveLength(1);
	});

	it('a delete that fails brings the entry back and says why', async () => {
		mockRoutes({ 'DELETE /api/interactions/3': () => json(409, { error: 'dol_logged' }) });
		show();
		fireEvent.click(screen.getByRole('button', { name: /^Delete: Call/ }));
		expect(await screen.findByRole('alert')).toHaveTextContent('This is logged for DOL.');
		expect(entry(/^Delete: Call/)).not.toHaveAttribute('aria-hidden');
	});

	it('Undo folds the entry away at once', async () => {
		const undo = held(() => ({}));
		mockRoutes({ 'POST /api/proposals/6/undo': undo.route });
		const onUndone = vi.fn();
		show({ onUndone });
		fireEvent.click(screen.getByRole('button', { name: /^Undo: Added task/ }));
		expect(entry(/^Undo: Added task/)).toHaveAttribute('aria-hidden', 'true');
		undo.release();
		await waitFor(() => expect(onUndone).toHaveBeenCalled());
	});
});
