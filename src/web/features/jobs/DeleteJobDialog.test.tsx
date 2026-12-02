import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { JobDeletion } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { DeleteJobDialog } from './DeleteJobDialog';

const none: JobDeletion = {
	interviews: 0,
	calendarEvents: 0,
	applications: 0,
	documents: 0,
	pdfs: 0,
	gmailDrafts: 0,
	drafts: 0,
	dolSuggested: 0,
	dolKept: 0,
	offer: false,
};

function mount(what: JobDeletion | (() => unknown), del: () => unknown = () => json(204, null)) {
	const onDeleted = vi.fn();
	const onOpenChange = vi.fn();
	const calls = mockRoutes({
		'GET /api/jobs/1/deletion': typeof what === 'function' ? what : () => what,
		'DELETE /api/jobs/1': del,
	});
	render(
		<DeleteJobDialog
			open
			jobId={1}
			name="Staff Engineer at Acme"
			onOpenChange={onOpenChange}
			onDeleted={onDeleted}
		/>,
	);
	return { calls, onDeleted, onOpenChange };
}

describe('DeleteJobDialog', () => {
	it('lists the offer details when the job has an offer', async () => {
		mount({ ...none, offer: true });
		expect(await screen.findByText('Its offer details')).toBeInTheDocument();
	});

	it('lists what goes and what stays, then deletes', async () => {
		const { calls, onDeleted } = mount({
			interviews: 2,
			calendarEvents: 1,
			applications: 1,
			documents: 3,
			pdfs: 1,
			gmailDrafts: 2,
			drafts: 3,
			dolSuggested: 2,
			dolKept: 1,
			offer: false,
		});
		const dialog = await screen.findByRole('dialog', { name: 'Delete Staff Engineer at Acme?' });
		const gone = await within(dialog).findByRole('list', { name: 'Deleted' });
		expect(
			within(gone)
				.getAllByRole('listitem')
				.map((li) => li.textContent),
		).toEqual([
			'The job, with its notes, fit score, status history and contact links',
			'2 interviews',
			'1 event the app added to Google Calendar, removed from Calendar',
			'1 application',
			'3 tailored documents, every version',
			'1 PDF',
			'2 Gmail drafts the app made, deleted from Gmail',
			'1 other follow-up or thank-you draft kept only in the app',
			"2 DOL suggestions you haven't confirmed",
		]);
		expect(
			within(dialog).getByText(/1 logged DOL entry stays in your DOL log/),
		).toBeInTheDocument();
		expect(
			within(dialog).getByText(/Contacts, their emails and calls, tasks and mail stay/),
		).toBeInTheDocument();
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete job' }));
		expect(calls).toContainEqual({ method: 'DELETE', url: '/api/jobs/1', body: undefined });
		expect(onDeleted).toHaveBeenCalledOnce();
	});

	it('a job with nothing attached lists only the job itself', async () => {
		mount(none);
		const gone = await screen.findByRole('list', { name: 'Deleted' });
		expect(within(gone).getAllByRole('listitem')).toHaveLength(1);
		expect(screen.queryByText(/DOL log/)).not.toBeInTheDocument();
	});

	it("won't delete when it can't tell what goes", async () => {
		const { calls } = mount(() => json(500, { error: 'x' }));
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't check what this deletes");
		expect(screen.getByRole('button', { name: 'Delete job' })).toBeDisabled();
		expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
	});

	it('a failed delete says so and keeps the dialog open', async () => {
		const { onDeleted, onOpenChange } = mount(none, () => json(500, { error: 'x' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Delete job' }));
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't delete this job");
		expect(onDeleted).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it('Cancel closes without deleting', async () => {
		const { calls, onOpenChange } = mount(none);
		await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
	});
});
