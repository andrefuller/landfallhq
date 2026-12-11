import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ContactDetail } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { NORTHWIND_REVIEW } from '../threads/northwind-review';
import { ContactPanel } from './ContactPanel';

const detail = (extra: Partial<ContactDetail> = {}): ContactDetail => ({
	id: 1,
	name: 'Sam Lee',
	title: 'Recruiter',
	company: 'Acme',
	email: null,
	otherEmails: [],
	phone: null,
	linkedinUrl: null,
	bookingUrl: null,
	notes: null,
	companyId: 1,
	logoUrl: null,
	createdAt: 0,
	jobs: [],
	interactions: [],
	tasks: [],
	...extra,
});

function setup(contact: ContactDetail) {
	const calls = mockRoutes({
		'GET /api/contacts/1': () => contact,
		'PATCH /api/contacts/1': () => ({}),
	});
	render(
		<MemoryRouter>
			<ContactPanel
				contactId={1}
				timeZone="America/New_York"
				onClose={() => {}}
				onChanged={() => {}}
			/>
		</MemoryRouter>,
	);
	return calls;
}

describe('ContactPanel', () => {
	it('shows the company logo when there is one', async () => {
		setup(detail({ logoUrl: '/api/companies/1/logo?v=1' }));
		await screen.findByLabelText('Name');
		expect(document.querySelector('img[src="/api/companies/1/logo?v=1"]')).not.toBeNull();
	});

	it('shows initials when the contact has no logo', async () => {
		setup(detail());
		await screen.findByLabelText('Name');
		expect(document.querySelector('img')).toBeNull();
		expect(screen.getByText('SL')).toBeInTheDocument();
	});

	it('gives the booking link a 44px touch target below md', async () => {
		setup(detail());
		const field = await screen.findByLabelText('Booking link');
		expect(field).toHaveClass('h-11', 'md:h-9');
	});

	it('saves the booking link via PATCH', async () => {
		const calls = setup(detail());
		await userEvent.type(
			await screen.findByLabelText('Booking link'),
			'https://cal.example.com/sam',
		);
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(await screen.findByText('Saved')).toBeInTheDocument();
		expect(calls).toEqual([
			{
				method: 'PATCH',
				url: '/api/contacts/1',
				body: { bookingUrl: 'https://cal.example.com/sam' },
			},
		]);
	});
});

describe('ContactPanel: paste a thread', () => {
	it('opens the thread flow, and its read carries the contact', async () => {
		const calls = mockRoutes({
			'GET /api/contacts/1': () => detail(),
			'POST /api/paste/thread': () => NORTHWIND_REVIEW,
		});
		render(
			<MemoryRouter>
				<ContactPanel
					contactId={1}
					timeZone="America/New_York"
					onClose={() => {}}
					onChanged={() => {}}
				/>
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Paste a thread' }));
		const dialog = await screen.findByRole('dialog', { name: 'Paste a thread' });
		await userEvent.type(within(dialog).getByLabelText('Thread text'), 'Hi Sam, thanks!');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Read' }));
		await screen.findByDisplayValue('Jordan Lee');
		expect(calls[0]).toMatchObject({
			url: '/api/paste/thread',
			body: { text: 'Hi Sam, thanks!', contactId: 1 },
		});
	});

	it('Merge into… moves this one into the contact they pick, then opens that one', async () => {
		const onOpen = vi.fn();
		const onChanged = vi.fn();
		const contact = detail({
			name: 'Theo Marchetti',
			jobs: [{ id: 3, title: 'EM', company: 'Kestrel Ads', role: 'interviewer' }],
			tasks: [{ id: 1 } as ContactDetail['tasks'][number]],
		});
		const calls = mockRoutes({
			'GET /api/contacts/1': () => contact,
			'GET /api/contacts': () => ({
				contacts: [
					{ id: 1, name: 'Theo Marchetti', title: null, company: 'Kestrel Ads' },
					{ id: 5, name: 'Ann Other', title: null, company: null },
					{
						id: 2,
						name: 'Theo Marchetti',
						title: 'Engineering Manager II',
						company: 'Kestrel Ads',
					},
				],
			}),
			'POST /api/contacts/1/merge': () => ({ id: 2 }),
		});
		render(
			<MemoryRouter>
				<ContactPanel
					contactId={1}
					timeZone="America/New_York"
					onClose={() => {}}
					onChanged={onChanged}
					onOpen={onOpen}
				/>
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: /Merge into/ }));
		const dialog = await screen.findByRole('dialog', {
			name: 'Merge Theo Marchetti into another contact',
		});
		expect(within(dialog).getByText(/1 job and 1 task move to it/)).toBeInTheDocument();
		const keep = within(dialog).getByLabelText('Keep');
		// The other Theo Marchetti comes first, marked; this one isn't offered.
		await vi.waitFor(() =>
			expect([...keep.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
				'Choose a contact…',
				'Theo Marchetti, Engineering Manager II · Kestrel Ads (same name)',
				'Ann Other',
			]),
		);
		expect(within(dialog).getByRole('button', { name: 'Merge' })).toBeDisabled();
		await userEvent.selectOptions(keep, '2');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
		expect(calls).toContainEqual({
			method: 'POST',
			url: '/api/contacts/1/merge',
			body: { into: 2 },
		});
		expect(onChanged).toHaveBeenCalled();
		expect(onOpen).toHaveBeenCalledWith(2);
		// Opening it again starts clean, not stuck on "Merging…".
		await userEvent.click(screen.getByRole('button', { name: /Merge into/ }));
		const again = await screen.findByRole('dialog');
		expect(within(again).getByRole('button', { name: 'Merge' })).toBeDisabled();
		expect(within(again).getByRole('button', { name: 'Cancel' })).toBeEnabled();
		expect(within(again).getByLabelText('Keep')).toHaveValue('');
	});

	it('Delete contact asks first, says what loses its link, then closes', async () => {
		const onClose = vi.fn();
		const calls = mockRoutes({
			'GET /api/contacts/1': () =>
				detail({ jobs: [{ id: 3, title: 'EM', company: 'Acme', role: 'recruiter' }] }),
			'DELETE /api/contacts/1': () => json(204, null),
		});
		render(
			<MemoryRouter>
				<ContactPanel
					contactId={1}
					timeZone="America/New_York"
					onClose={onClose}
					onChanged={() => {}}
				/>
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Delete contact' }));
		const dialog = await screen.findByRole('dialog', { name: 'Delete Sam Lee?' });
		expect(within(dialog).getByText(/They come off 1 job\./)).toBeInTheDocument();
		expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete contact' }));
		expect(calls).toContainEqual({ method: 'DELETE', url: '/api/contacts/1', body: undefined });
		expect(onClose).toHaveBeenCalled();
	});
});

function Search() {
	return <output data-testid="search">{useLocation().search}</output>;
}

describe('ContactPanel: real-user fixes', () => {
	function mountAt(path: string, get: () => unknown) {
		const calls = mockRoutes({ 'GET /api/contacts/1': get, 'PATCH /api/contacts/1': () => ({}) });
		render(
			<MemoryRouter initialEntries={[path]}>
				<ContactPanel
					contactId={1}
					timeZone="America/New_York"
					onClose={() => {}}
					onChanged={() => {}}
				/>
				<Search />
			</MemoryRouter>,
		);
		return calls;
	}

	it('shows Loading… first, and a failed load offers Try again', async () => {
		let fail = true;
		mountAt('/', () => (fail ? json(500, { error: 'x' }) : detail()));
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		const retry = await screen.findByRole('button', { name: 'Try again' });
		expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load this contact.");
		fail = false;
		await userEvent.click(retry);
		expect(await screen.findByLabelText('Name')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
	});

	it('typed notes and Overview edits survive a tab switch', async () => {
		mountAt('/', () => detail());
		await userEvent.type(await screen.findByLabelText('Phone'), '555');
		await userEvent.click(screen.getByRole('tab', { name: 'Notes' }));
		await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), 'Prefers mornings');
		await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
		expect(screen.getByLabelText('Phone')).toHaveValue('555');
		await userEvent.click(screen.getByRole('tab', { name: 'Notes' }));
		expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Prefers mornings');
	});

	it('keeps the open tab in ?tab=', async () => {
		mountAt('/?contact=1&tab=notes', () => detail());
		expect(await screen.findByRole('tab', { name: 'Notes' })).toHaveAttribute(
			'aria-selected',
			'true',
		);
		await userEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
		expect(screen.getByTestId('search')).toHaveTextContent(/^\?contact=1&tab=tasks$/);
		await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
		expect(screen.getByTestId('search')).toHaveTextContent(/^\?contact=1$/);
	});

	it('Email is an email field and suggests a fix for a likely typo', async () => {
		const calls = mountAt('/', () => detail());
		const email = await screen.findByLabelText('Email');
		expect(email).toHaveAttribute('type', 'email');
		await userEvent.type(email, 'sam@gmial.con');
		await userEvent.click(screen.getByRole('button', { name: 'Did you mean sam@gmail.com?' }));
		expect(email).toHaveValue('sam@gmail.com');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: '/api/contacts/1',
				body: { email: 'sam@gmail.com' },
			}),
		);
	});

	it('Other emails saves one address per line', async () => {
		const calls = mountAt('/', () =>
			detail({ email: 'dan@new.test', otherEmails: ['dan@old.test'] }),
		);
		const box = await screen.findByLabelText('Other emails');
		expect(box).toHaveValue('dan@old.test');
		await userEvent.type(box, '{Enter} dan@third.test {Enter}');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: '/api/contacts/1',
				body: { otherEmails: ['dan@old.test', 'dan@third.test'] },
			}),
		);
	});

	it('Other emails names a line that is not an address and does not save', async () => {
		const calls = mountAt('/', () => detail());
		const box = await screen.findByLabelText('Other emails');
		await userEvent.type(box, 'dan@old.test{Enter}dan@');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(await screen.findByRole('alert')).toHaveTextContent('Not an email address: dan@');
		expect(box).toHaveAttribute('aria-invalid', 'true');
		expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
		await userEvent.type(box, 'x.test');
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('a long link in Activity wraps instead of widening the list', async () => {
		mountAt('/', () =>
			detail({
				interactions: [
					{
						id: 1,
						contactId: 1,
						jobId: null,
						kind: 'note',
						channel: null,
						direction: null,
						date: '2026-11-01',
						summary: `See https://example.com/${'a'.repeat(200)}`,
						nextSteps: null,
						createdAt: 1,
					},
				],
			}),
		);
		await userEvent.click(await screen.findByRole('tab', { name: 'Activity' }));
		const text = await screen.findByText(/^See https/);
		expect(text).toHaveClass('[overflow-wrap:anywhere]');
		expect(text.closest('li')).toHaveClass('min-w-0');
	});
});

describe('ContactPanel: saves respond and confirm', () => {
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
	function show(routes: Record<string, () => unknown>) {
		mockRoutes({ 'GET /api/contacts/1': () => detail(), ...routes });
		render(
			<MemoryRouter>
				<ContactPanel
					contactId={1}
					timeZone="America/New_York"
					onClose={() => {}}
					onChanged={() => {}}
				/>
			</MemoryRouter>,
		);
	}

	it('Save says Saving… while it saves, and Saved flashes once it lands', async () => {
		const save = held();
		show({ 'PATCH /api/contacts/1': save.route });
		await userEvent.type(await screen.findByLabelText('Phone'), '555 0100');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
		save.release();
		expect(await screen.findByText('Saved')).toHaveAttribute('data-pulse', 'ok');
	});

	it('Log activity says Logging… while it saves', async () => {
		const log = held(() => ({ dol: null, suggestedTask: null }));
		show({ 'POST /api/interactions': log.route });
		await userEvent.click(await screen.findByRole('tab', { name: 'Activity' }));
		await userEvent.type(screen.getByLabelText('Summary'), 'Intro call');
		await userEvent.click(screen.getByRole('button', { name: 'Log activity' }));
		expect(screen.getByRole('button', { name: 'Logging…' })).toBeDisabled();
		log.release();
		expect(await screen.findByRole('status')).toHaveAttribute('data-pulse', 'ok');
		expect(screen.getByRole('status')).toHaveTextContent('Logged');
	});
});

describe("ContactPanel: changing an activity entry's person or job", () => {
	const call = {
		id: 5,
		contactId: 1,
		jobId: null,
		kind: 'call' as const,
		channel: 'phone' as const,
		direction: 'inbound' as const,
		date: '2026-12-04',
		summary: 'Intro call with Steven',
		nextSteps: null,
		createdAt: 1,
	};
	function mount(patch: () => unknown = () => ({})) {
		let gets = 0;
		const calls = mockRoutes({
			'GET /api/contacts/1': () => {
				gets += 1;
				return detail({
					interactions: [
						call,
						{ ...call, id: 6, jobId: 21, date: '2026-12-10', summary: 'Thanks' },
					],
					jobs: [{ id: 21, title: 'SWE', company: 'Anthropic', role: 'recruiter' }],
				});
			},
			'GET /api/contacts': () => ({
				contacts: [
					{ id: 1, name: 'Sam Lee', company: 'Acme' },
					{ id: 2, name: 'Steven Henry', company: 'Massive' },
				],
			}),
			'GET /api/jobs': () => ({ jobs: [{ id: 21, title: 'SWE', company: { name: 'Anthropic' } }] }),
			'PATCH /api/interactions/5': patch,
		});
		render(
			<MemoryRouter initialEntries={['/?tab=activity']}>
				<ContactPanel
					contactId={1}
					timeZone="America/New_York"
					onClose={() => {}}
					onChanged={() => {}}
				/>
			</MemoryRouter>,
		);
		return { calls, gets: () => gets };
	}

	it("shows each entry's job, and saves a new person and job in place", async () => {
		const { calls, gets } = mount();
		expect(await screen.findByText('For SWE · Anthropic')).toBeInTheDocument();
		await userEvent.click(
			screen.getByRole('button', { name: /^Change person or job: Phone call · inbound, Dec 4/ }),
		);
		const dialog = await screen.findByRole('dialog', { name: /Change person or job/ });
		const person = await within(dialog).findByLabelText('Person');
		expect(person).toHaveValue('1');
		expect(within(dialog).getByLabelText('Job')).toHaveValue('');
		await userEvent.selectOptions(person, 'Steven Henry · Massive');
		await userEvent.selectOptions(within(dialog).getByLabelText('Job'), 'SWE · Anthropic');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: '/api/interactions/5',
				body: { contactId: 2, jobId: 21 },
			}),
		);
		await waitFor(() => expect(screen.queryByRole('dialog', { name: /Change person/ })).toBeNull());
		expect(gets()).toBe(2);
	});

	it('says why when the entry is tied to DOL, and needs a person or a job', async () => {
		const { calls } = mount(() => json(409, { error: 'dol_tied' }));
		await userEvent.click(
			await screen.findByRole('button', {
				name: /^Change person or job: Phone call · inbound, Dec 4/,
			}),
		);
		const dialog = await screen.findByRole('dialog', { name: /Change person or job/ });
		await userEvent.selectOptions(await within(dialog).findByLabelText('Person'), 'No person');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		expect(within(dialog).getByRole('alert')).toHaveTextContent('Pick a person or a job');
		expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
		await userEvent.selectOptions(within(dialog).getByLabelText('Job'), 'SWE · Anthropic');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		expect(await within(dialog).findByRole('alert')).toHaveTextContent(
			'This is tied to a DOL entry',
		);
	});
});
