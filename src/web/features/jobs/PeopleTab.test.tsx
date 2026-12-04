import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ContactListItem, JobDetail } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { People } from './PeopleTab';

const priya = { id: 4, name: 'Priya Shah', title: 'Recruiter', role: 'recruiter' as const };
const job = { id: 12, contacts: [priya] } as unknown as JobDetail;
const sam = { id: 5, name: 'Sam Lee', company: 'Linear' } as ContactListItem;

/** A route that answers only when `release` is called. */
function held(answer: () => unknown = () => ({})) {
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
const rowOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

describe('People responds at once and confirms', () => {
	it('a new role shows at once, and the row flashes when it is saved', async () => {
		const save = held();
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: [priya, sam] }),
			'PUT /api/jobs/12/contacts/4': save.route,
		});
		const onChange = vi.fn(async () => {});
		render(<People job={job} onChange={onChange} />);
		const role = screen.getByLabelText('Role for Priya Shah');
		fireEvent.change(role, { target: { value: 'hiring_manager' } });
		expect(role).toHaveValue('hiring_manager');
		save.release();
		await waitFor(() => expect(rowOf('Priya Shah')).toHaveAttribute('data-pulse', 'ok'));
		expect(onChange).toHaveBeenCalled();
	});

	it('a role that fails to save goes back and says so', async () => {
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: [priya, sam] }),
			'PUT /api/jobs/12/contacts/4': () => json(500, { error: 'internal' }),
		});
		render(<People job={job} onChange={async () => {}} />);
		const role = screen.getByLabelText('Role for Priya Shah');
		fireEvent.change(role, { target: { value: 'hiring_manager' } });
		expect(await screen.findByRole('alert')).toBeInTheDocument();
		expect(role).toHaveValue('recruiter');
	});

	it('Unlink folds the row away at once, out of reach, and it comes back if that fails', async () => {
		const unlink = held(() => json(500, { error: 'internal' }));
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: [priya, sam] }),
			'DELETE /api/jobs/12/contacts/4': unlink.route,
		});
		render(<People job={job} onChange={async () => {}} />);
		fireEvent.click(screen.getByRole('button', { name: 'Unlink Priya Shah' }));
		const row = rowOf('Priya Shah');
		expect(row).toHaveAttribute('aria-hidden', 'true');
		expect(within(row).getByLabelText('Role for Priya Shah')).toBeDisabled();
		unlink.release();
		expect(await screen.findByRole('alert')).toBeInTheDocument();
		expect(rowOf('Priya Shah')).not.toHaveAttribute('aria-hidden');
	});

	it('someone just linked flashes when they show up', async () => {
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: [priya, sam] }),
			'PUT /api/jobs/12/contacts/5': () => ({}),
		});
		const { rerender } = render(<People job={job} onChange={async () => {}} />, {
			wrapper: MemoryRouter,
		});
		fireEvent.change(await screen.findByLabelText('Link contact'), { target: { value: '5' } });
		fireEvent.click(screen.getByRole('button', { name: 'Link' }));
		await waitFor(() => expect(screen.getByLabelText('Link contact')).toHaveValue(''));
		const linked = { ...job, contacts: [priya, { ...sam, title: null, role: 'recruiter' }] };
		rerender(<People job={linked as unknown as JobDetail} onChange={async () => {}} />);
		await waitFor(() => expect(rowOf('Sam Lee')).toHaveAttribute('data-pulse', 'ok'));
		expect(rowOf('Priya Shah')).not.toHaveAttribute('data-pulse');
	});
});
