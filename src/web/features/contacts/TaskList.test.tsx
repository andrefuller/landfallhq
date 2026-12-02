import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ContactListItem, JobListItem, TaskRow } from '../../../shared/api';
import { mockRoutes } from '../../test-api';
import { TaskList } from './TaskList';

const task: TaskRow = {
	id: 7,
	jobId: 12,
	contactId: null,
	title: 'Send portfolio',
	dueDate: '2026-11-05',
	doneAt: null,
	createdAt: 0,
};

const jobs = [
	{ id: 12, title: 'Staff Engineer', company: { name: 'Datadog' } },
	{ id: 13, title: 'Platform Lead', company: { name: 'Linear' } },
] as JobListItem[];
const people = [{ id: 4, name: 'Priya Shah', company: 'Linear' }] as ContactListItem[];

function setup() {
	const onChange = vi.fn();
	const calls = mockRoutes({
		'GET /api/jobs': () => ({ jobs }),
		'GET /api/contacts': () => ({ contacts: people }),
		'PATCH /api/tasks/7': () => task,
		'DELETE /api/tasks/7': () => new Response(null, { status: 204 }),
	});
	render(<TaskList tasks={[task]} jobId={12} onChange={onChange} />);
	return { calls, onChange, user: userEvent.setup() };
}

describe('TaskList', () => {
	it('a double-submitted Add task posts once', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const calls = mockRoutes({
			'POST /api/tasks': async () => {
				await held;
				return { id: 8 };
			},
		});
		render(<TaskList tasks={[]} jobId={12} onChange={() => {}} />);
		await userEvent.type(screen.getByLabelText('New task'), 'Follow up');
		const add = screen.getByRole('button', { name: 'Add task' });
		fireEvent.click(add);
		fireEvent.click(add);
		release();
		await waitFor(() => expect(screen.getByLabelText('New task')).toHaveValue(''));
		expect(calls).toHaveLength(1);
	});

	it('moves a task to a person: search, pick, and the job link is cleared', async () => {
		const { calls, onChange, user } = setup();
		await user.click(screen.getByRole('button', { name: 'Actions for Send portfolio' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
		const dialog = await screen.findByRole('dialog');
		await user.type(within(dialog).getByLabelText('Search jobs and people'), 'linear');
		// Both the Linear job and the person at Linear match; the task's own job doesn't show.
		expect(within(dialog).getByRole('button', { name: /Platform Lead/ })).toBeInTheDocument();
		expect(within(dialog).queryByRole('button', { name: /Staff Engineer/ })).toBeNull();
		await user.click(within(dialog).getByRole('button', { name: /Priya Shah/ }));
		expect(calls).toEqual([
			{ method: 'PATCH', url: '/api/tasks/7', body: { jobId: null, contactId: 4 } },
		]);
		expect(onChange).toHaveBeenCalled();
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('moves a task to another job', async () => {
		const { calls, user } = setup();
		await user.click(screen.getByRole('button', { name: 'Actions for Send portfolio' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
		const dialog = await screen.findByRole('dialog');
		await user.type(within(dialog).getByLabelText('Search jobs and people'), 'platform');
		await user.click(within(dialog).getByRole('button', { name: /Platform Lead/ }));
		expect(calls).toEqual([
			{ method: 'PATCH', url: '/api/tasks/7', body: { jobId: 13, contactId: null } },
		]);
	});

	it('edits the title and clears the due date in place', async () => {
		const { calls, onChange, user } = setup();
		await user.click(screen.getByRole('button', { name: 'Actions for Send portfolio' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
		const title = screen.getByLabelText('Edit title');
		expect(title).toHaveValue('Send portfolio');
		expect(screen.getByLabelText('Edit due date')).toHaveValue('2026-11-05');
		await user.clear(title);
		await user.type(title, 'Send portfolio link');
		await user.clear(screen.getByLabelText('Edit due date'));
		await user.click(screen.getByRole('button', { name: 'Save' }));
		expect(calls).toEqual([
			{
				method: 'PATCH',
				url: '/api/tasks/7',
				body: { title: 'Send portfolio link', dueDate: null },
			},
		]);
		expect(onChange).toHaveBeenCalled();
		expect(screen.queryByLabelText('Edit title')).toBeNull();
	});

	it('Cancel leaves the task as it was, and an empty title cannot be saved', async () => {
		const { calls, user } = setup();
		await user.click(screen.getByRole('button', { name: 'Actions for Send portfolio' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
		await user.clear(screen.getByLabelText('Edit title'));
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
		await user.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(calls).toEqual([]);
		expect(screen.getByText('Send portfolio')).toBeInTheDocument();
	});

	it('deletes a task only after confirming', async () => {
		const { calls, onChange, user } = setup();
		await user.click(screen.getByRole('button', { name: 'Actions for Send portfolio' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		const dialog = await screen.findByRole('dialog', { name: 'Delete "Send portfolio"?' });
		await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(calls).toEqual([]);

		await user.click(screen.getByRole('button', { name: 'Actions for Send portfolio' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		await user.click(
			within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete task' }),
		);
		expect(calls).toEqual([{ method: 'DELETE', url: '/api/tasks/7', body: undefined }]);
		expect(onChange).toHaveBeenCalled();
	});
});
