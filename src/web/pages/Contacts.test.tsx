import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { ContactDetail, ContactListItem } from '../../shared/api';
import { json, mockRoutes } from '../test-api';
import { Contacts } from './Contacts';

const pat: ContactListItem = {
	id: 1,
	name: 'Pat Lee',
	title: 'Recruiter',
	company: 'Acme',
	email: 'pat@acme.test',
	otherEmails: [],
	phone: null,
	linkedinUrl: null,
	bookingUrl: null,
	companyId: null,
	logoUrl: null,
	notes: 'Prefers email',
	createdAt: 0,
	jobs: [
		{ id: 4, title: 'Staff Engineer', company: 'Acme', role: 'recruiter', closed: false },
		{ id: 5, title: 'Platform Lead', company: 'Acme', role: 'other', closed: false },
	],
	lastInteractionDate: '2026-11-01',
};

function setup() {
	const { lastInteractionDate: _, ...rest } = pat;
	const detail: ContactDetail = { ...rest, interactions: [], tasks: [] };
	const calls = mockRoutes({
		'POST /api/interactions': () => ({ interaction: { id: 1 }, dol: { id: 1 } }),
		'GET /api/contacts': () => ({ contacts: [pat] }),
		'GET /api/contacts/1': () => detail,
		'GET /api/settings': () => ({ dol: { timeZone: 'America/New_York' } }),
	});
	render(
		<MemoryRouter>
			<Contacts />
			<Search />
		</MemoryRouter>,
	);
	return calls;
}

describe('Contacts', () => {
	it('contacts list shows linked job titles', async () => {
		setup();
		const row = (await screen.findByText('Pat Lee')).closest('li') as HTMLElement;
		expect(within(row).getByText(/Acme/)).toBeInTheDocument();
		expect(within(row).getByText(/Staff Engineer/)).toBeInTheDocument();
		expect(within(row).getByText(/Platform Lead/)).toBeInTheDocument();
		expect(within(row).getByText(/Nov 1/)).toBeInTheDocument();
	});

	it('clicking a contact opens its panel with notes', async () => {
		setup();
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		await userEvent.click(within(panel).getByRole('tab', { name: 'Notes' }));
		expect(within(panel).getByRole('textbox', { name: 'Notes' })).toHaveValue('Prefers email');
	});

	it('logging from a contact can pick which job it was about', async () => {
		const calls = setup();
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		await userEvent.click(within(panel).getByRole('tab', { name: 'Activity' }));
		const forJob = within(panel).getByLabelText('For job');
		expect(forJob).toHaveValue('');
		await userEvent.selectOptions(forJob, 'Platform Lead · Acme');
		await userEvent.type(within(panel).getByLabelText('Summary'), 'Email');
		await userEvent.click(within(panel).getByRole('button', { name: 'Log activity' }));
		await within(panel).findByText('Logged for DOL');
		expect(calls[0]?.body).toMatchObject({ contactId: 1, jobId: 5 });
	});

	it('/contacts?contact=3 opens contact 3', async () => {
		const { lastInteractionDate: _, ...rest } = pat;
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: [pat] }),
			'GET /api/contacts/3': () => ({
				...rest,
				id: 3,
				name: 'Jordan Lee',
				interactions: [],
				tasks: [],
			}),
			'GET /api/settings': () => ({ dol: { timeZone: 'America/New_York' } }),
		});
		render(
			<MemoryRouter initialEntries={['/contacts?contact=3']}>
				<Contacts />
			</MemoryRouter>,
		);
		const panel = await screen.findByRole('dialog');
		expect(await within(panel).findByLabelText('Name')).toHaveValue('Jordan Lee');
	});

	it('closing a contact drops its tab from the URL', async () => {
		setup();
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		await userEvent.click(within(panel).getByRole('tab', { name: 'Notes' }));
		expect(screen.getByTestId('search')).toHaveTextContent(/^\?contact=1&tab=notes$/);
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.getByTestId('search')).toBeEmptyDOMElement());
	});
});

function Search() {
	return <output data-testid="search">{useLocation().search}</output>;
}

describe('Contacts: people from closed jobs', () => {
	const job = (id: number, closed: boolean) => ({
		id,
		title: `Job ${id}`,
		company: 'Acme',
		role: 'recruiter' as const,
		closed,
	});
	const mk = (id: number, name: string, jobs: ContactListItem['jobs']): ContactListItem => ({
		...pat,
		id,
		name,
		jobs,
	});
	const contacts = [
		mk(1, 'Open Olive', [job(1, false), job(2, true)]),
		mk(2, 'Closed Carl', [job(2, true)]),
		mk(3, 'Closed Cora', [job(2, true), job(3, true)]),
		mk(4, 'Jobless Jo', []),
	];
	function mount(url = '/contacts', list = contacts) {
		const { lastInteractionDate: _, ...rest } = pat;
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: list }),
			'GET /api/contacts/2': () => ({
				...rest,
				id: 2,
				name: 'Closed Carl',
				interactions: [],
				tasks: [],
			}),
			'GET /api/settings': () => ({ dol: { timeZone: 'America/New_York' } }),
		});
		render(
			<MemoryRouter initialEntries={[url]}>
				<Contacts />
			</MemoryRouter>,
		);
	}

	it('hides people whose jobs are all closed behind a remembered 44px switch', async () => {
		mount();
		await screen.findByText('Open Olive');
		expect(screen.getByText('Jobless Jo')).toBeInTheDocument();
		expect(screen.queryByText('Closed Carl')).toBeNull();
		expect(screen.queryByText('Closed Cora')).toBeNull();
		const sw = screen.getByRole('switch', { name: 'Show people from closed jobs (2)' });
		expect(sw).not.toBeChecked();
		expect(sw.closest('label')).toHaveClass('min-h-11');
		await userEvent.click(sw);
		expect(screen.getByText('Closed Carl')).toBeInTheDocument();
		expect(JSON.parse(localStorage.getItem('landfallhq.filters.contacts') ?? '{}').closed).toBe(
			true,
		);
	});

	it('says why the list is empty when everyone is from closed jobs', async () => {
		mount(
			'/contacts',
			[contacts[1], contacts[2]].filter((c) => c !== undefined),
		);
		expect(
			await screen.findByText(
				'Everyone here is from closed jobs. Turn on the switch above to see them.',
			),
		).toBeInTheDocument();
		expect(screen.queryByText(/No contacts yet/)).toBeNull();
	});

	it('brings the switch back on after a remount', async () => {
		localStorage.setItem(
			'landfallhq.filters.contacts',
			JSON.stringify({ chips: [], closed: true }),
		);
		mount();
		expect(await screen.findByText('Closed Cora')).toBeInTheDocument();
		expect(screen.getByRole('switch', { name: /^Show people from closed jobs/ })).toBeChecked();
	});

	it('?contact= still opens someone from a closed job', async () => {
		mount('/contacts?contact=2');
		const panel = await screen.findByRole('dialog');
		expect(await within(panel).findByLabelText('Name')).toHaveValue('Closed Carl');
	});
});

describe('Contacts search', () => {
	const mk = (
		id: number,
		name: string,
		company: string,
		jobs: ContactListItem['jobs'],
	): ContactListItem => ({ ...pat, id, name, company, notes: null, jobs });
	const rob = mk(1, 'Rob Kim', 'Robert Half', [
		{ id: 4, title: 'Staff Engineer', company: 'Acme', role: 'recruiter', closed: false },
	]);
	const dana = mk(2, 'Dana Fox', 'ROBERT HALF', [
		{ id: 5, title: 'Platform Lead', company: 'Acme', role: 'recruiter', closed: false },
	]);
	const lee = mk(3, 'Pat Lee', 'Acme', [
		{ id: 6, title: 'Designer', company: 'Acme', role: 'interviewer', closed: false },
	]);

	function mount() {
		mockRoutes({
			'GET /api/contacts': () => ({ contacts: [rob, dana, lee] }),
			'GET /api/contacts/1': () => ({ ...rob, interactions: [], tasks: [] }),
			'GET /api/settings': () => ({ dol: { timeZone: 'America/New_York' } }),
		});
		render(
			<MemoryRouter initialEntries={['/contacts']}>
				<Contacts />
				<Search />
			</MemoryRouter>,
		);
	}
	const box = () => screen.getByRole('combobox', { name: 'Search contacts' });

	it('picking a Person suggestion opens that contact and adds no chip', async () => {
		mount();
		await screen.findByText('Dana Fox');
		await userEvent.type(box(), 'rob');
		expect(screen.getByRole('option', { name: /Company.*Robert Half/ })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('option', { name: /Person.*Rob Kim/ }));
		expect(screen.getByTestId('search')).toHaveTextContent('contact=1');
		expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
	});

	it('Company and Role chips narrow the list and show the count', async () => {
		mount();
		await screen.findByText('Dana Fox');
		await userEvent.type(box(), 'robert');
		await userEvent.click(await screen.findByRole('option', { name: /Company.*Robert Half/ }));
		await userEvent.type(box(), 'recr');
		await userEvent.click(await screen.findByRole('option', { name: /Role.*Recruiter/ }));
		expect(screen.getByText('2 of 3 contacts')).toBeInTheDocument();
		expect(screen.queryByText('Pat Lee')).toBeNull();
	});

	it('a company chip matches regardless of case', async () => {
		mount();
		await screen.findByText('Dana Fox');
		await userEvent.type(box(), 'robert');
		await userEvent.click(await screen.findByRole('option', { name: /Company.*Robert Half/ }));
		expect(screen.getByText('Rob Kim')).toBeInTheDocument();
		expect(screen.getByText('Dana Fox')).toBeInTheDocument();
		expect(screen.queryByText('Pat Lee')).toBeNull();
	});

	it('shows Nothing matches for text that matches nothing', async () => {
		mount();
		await screen.findByText('Dana Fox');
		await userEvent.type(box(), 'zzz');
		expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
		// Only the box's own Clear: Nothing matches has none of its own.
		await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
		expect(screen.getByText('Dana Fox')).toBeInTheDocument();
	});

	it('drops remembered chips for a person or company that is gone', async () => {
		localStorage.setItem(
			'landfallhq.filters.contacts',
			JSON.stringify({
				chips: [
					{ kind: 'person', kindLabel: 'Person', value: '99', label: 'Gone' },
					{ kind: 'company', kindLabel: 'Company', value: 'acme', label: 'Acme' },
				],
			}),
		);
		mount();
		await screen.findByText('Pat Lee');
		expect(screen.getByRole('button', { name: 'Remove Company: Acme' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Remove Person: Gone' })).toBeNull();
		expect(screen.getByText('1 of 3 contacts')).toBeInTheDocument();
	});

	it('drops a remembered Role chip that no contact has any more', async () => {
		localStorage.setItem(
			'landfallhq.filters.contacts',
			JSON.stringify({
				chips: [
					{ kind: 'role', kindLabel: 'Role', value: 'hiring_manager', label: 'Hiring manager' },
					{ kind: 'role', kindLabel: 'Role', value: 'interviewer', label: 'Interviewer' },
				],
			}),
		);
		mount();
		await screen.findByText('Pat Lee');
		// The prune is an effect after the list renders: wait for it, so a busy machine can't check
		// in between.
		await waitFor(() =>
			expect(screen.queryByRole('button', { name: /^Remove Role: Hiring/ })).toBeNull(),
		);
		expect(screen.getByRole('button', { name: 'Remove Role: Interviewer' })).toBeInTheDocument();
		await waitFor(() => expect(screen.getByText('1 of 3 contacts')).toBeInTheDocument());
		await waitFor(() =>
			expect(
				JSON.parse(localStorage.getItem('landfallhq.filters.contacts') ?? '{}').chips,
			).toHaveLength(1),
		);
	});
});

describe('Contacts loading', () => {
	it('shows Loading… until the list arrives', async () => {
		mockRoutes({ 'GET /api/contacts': () => ({ contacts: [pat] }) });
		render(
			<MemoryRouter>
				<Contacts />
			</MemoryRouter>,
		);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await screen.findByText('Pat Lee');
		expect(screen.queryByText('Loading…')).toBeNull();
	});

	it('a failed load offers Try again, which loads the list', async () => {
		let fail = true;
		mockRoutes({
			'GET /api/contacts': () => (fail ? json(500, {}) : { contacts: [pat] }),
		});
		render(
			<MemoryRouter>
				<Contacts />
			</MemoryRouter>,
		);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your contacts.");
		expect(screen.queryByText('Loading…')).toBeNull();
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('Pat Lee')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});
});
