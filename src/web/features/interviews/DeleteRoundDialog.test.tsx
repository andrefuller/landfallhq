import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { InterviewRow } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { DeleteRoundDialog } from './DeleteRoundDialog';

const round: InterviewRow = {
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
};

function show(r: InterviewRow, routes: Parameters<typeof mockRoutes>[0] = {}) {
	const calls = mockRoutes({
		'DELETE /api/interviews/7': () => new Response(null, { status: 204 }),
		...routes,
	});
	const onDeleted = vi.fn();
	const onOpenChange = vi.fn();
	render(<DeleteRoundDialog open round={r} onOpenChange={onOpenChange} onDeleted={onDeleted} />);
	return { calls, onDeleted, onOpenChange };
}

describe('DeleteRoundDialog', () => {
	it('says what goes and what stays for a round the app put in Calendar', async () => {
		show({ ...round, calendarEventId: 'ev1', calendarOwned: true });
		expect(
			screen.getByRole('heading', { name: 'Delete round 2 · Technical?' }),
		).toBeInTheDocument();
		const gone = screen.getByRole('list', { name: 'Deleted' });
		expect(gone).toHaveTextContent('The round, with its prep notes and prep brief');
		expect(gone).toHaveTextContent(
			'The event the app added to Google Calendar, removed from Calendar',
		);
		expect(gone).toHaveTextContent("DOL suggestions for this round you haven't confirmed");
		expect(screen.getByText(/Logged DOL entries stay in your DOL log/)).toBeInTheDocument();
		expect(screen.getByText(/set it to Cancelled instead/)).toBeInTheDocument();
		expect(screen.queryByText(/recruiter's invite/)).not.toBeInTheDocument();
	});

	it("keeps a recruiter's invite, and lists no Calendar removal for it", () => {
		show({ ...round, calendarEventId: 'ev2', calendarOwned: false });
		expect(screen.getByRole('list', { name: 'Deleted' })).not.toHaveTextContent('Google Calendar');
		expect(screen.getByText(/The recruiter's invite stays in your calendar/)).toBeInTheDocument();
	});

	it('deletes on confirm and reports back', async () => {
		const { calls, onDeleted } = show(round);
		await userEvent.click(screen.getByRole('button', { name: 'Delete round' }));
		expect(calls).toContainEqual({ method: 'DELETE', url: '/api/interviews/7', body: undefined });
		expect(onDeleted).toHaveBeenCalledOnce();
	});

	it('shows an error and stays open when the delete fails', async () => {
		const { onDeleted } = show(round, { 'DELETE /api/interviews/7': () => json(500, {}) });
		await userEvent.click(screen.getByRole('button', { name: 'Delete round' }));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't delete this round. Try again.",
		);
		expect(onDeleted).not.toHaveBeenCalled();
		expect(screen.getByRole('button', { name: 'Delete round' })).toBeEnabled();
	});

	it('Cancel closes without deleting', async () => {
		const { calls, onOpenChange } = show(round);
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
	});
});
