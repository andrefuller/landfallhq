import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OffersResponse } from '../../shared/api';
import {
	currentJob,
	initech,
	northwind,
	response,
	ridgeline,
	TODAY,
} from '../features/offers/fixtures';
import { OfferCards } from '../features/offers/OfferCards';
import { json, mockRoutes } from '../test-api';
import { Offers } from './Offers';

beforeEach(() => localStorage.clear());

const inRouter = (url = '/offers') => ({
	wrapper: ({ children }: { children: ReactNode }) => (
		<MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
	),
});

async function mount(body: OffersResponse = response(), url = '/offers') {
	mockRoutes({ 'GET /api/offers': () => body });
	render(<Offers />, inRouter(url));
	await screen.findByRole('table');
}

/** The table's cells for the row with this label, in column order. */
function cells(label: string | RegExp) {
	const header = within(screen.getByRole('table')).getByRole('rowheader', { name: label });
	const row = header.closest('tr') as HTMLElement;
	return within(row).getAllByRole('cell');
}

describe('Offers page', () => {
	it('shows both totals with the leader green and its margin', async () => {
		await mount();
		const [nw, rl] = cells(/^First year$/);
		expect(nw).toHaveTextContent('$352,740');
		expect(rl).toHaveTextContent('$319,860');
		expect(nw).toHaveAttribute('data-tone', 'good');
		expect(within(nw as HTMLElement).getByText('+$32,880')).toBeInTheDocument();
		expect(rl).not.toHaveAttribute('data-tone');
		expect(cells('Average year')[0]).toHaveTextContent('+$17,880');
	});

	it('greens the better value per line; health premium lower wins', async () => {
		await mount();
		const tone = (label: string | RegExp) => cells(label).map((c) => c.getAttribute('data-tone'));
		expect(tone('Base salary')).toEqual([null, 'good']);
		expect(tone(/^Signing bonus/)).toEqual(['good', null]);
		expect(tone('Bonus target')).toEqual(['good', null]);
		expect(tone('401(k) match')).toEqual([null, 'good']);
		expect(tone(/^Health premium/)).toEqual([null, 'good']);
		expect(tone('PTO')).toEqual([null, 'good']);
		expect(tone('Where')).toEqual([null, null]);
		expect(tone('Start date')).toEqual([null, null]);
		expect(cells(/^Health premium/)[1]).toHaveTextContent('−$95/mo · −$1,140');
		expect(cells('Equity grant')[0]).toHaveTextContent('4 years, 12-month cliff');
	});

	it('answer-by shows days left, the nearest amber, a passed one "Passed"', async () => {
		await mount(
			response({
				offers: [northwind, ridgeline, { ...ridgeline, id: 9, answerBy: '2026-11-10' }],
			}),
		);
		const [nw, rl, gone] = cells('Answer by');
		expect(nw).toHaveTextContent('Nov 20 · 8 days');
		expect(nw).toHaveAttribute('data-tone', 'warn');
		expect(rl).toHaveTextContent('Nov 25 · 13 days');
		expect(rl).not.toHaveAttribute('data-tone');
		expect(gone).toHaveTextContent('Nov 10 · Passed');
		expect(gone).not.toHaveAttribute('data-tone');
	});

	it('a baseline column is first and never green, and offers show "vs" lines', async () => {
		await mount(response({ baseline: currentJob }));
		const heads = within(screen.getByRole('table')).getAllByRole('columnheader');
		expect(heads[0]).toHaveTextContent('Current job');
		const [base, nw, rl] = cells(/^First year$/);
		expect(base).not.toHaveAttribute('data-tone');
		expect(base).toHaveTextContent('$216,000');
		expect(nw).toHaveTextContent('+$136,740 vs Current job');
		expect(rl).toHaveTextContent('+$103,860 vs Current job');
		expect(base).not.toHaveTextContent('vs Current job');
		// The baseline has the most PTO of all, yet it is not judged: never green.
		expect(cells('PTO').map((c) => c.getAttribute('data-tone'))).toEqual([null, null, 'good']);
		expect(cells('Answer by')[0]).toHaveTextContent('—');
	});

	it('past offers are hidden until Show past offers, then shown greyed and never green', async () => {
		await mount(response({ offers: [northwind, ridgeline, initech] }));
		const table = screen.getByRole('table');
		expect(within(table).queryByText('Initech')).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole('checkbox', { name: 'Show past offers' }));
		expect(within(table).getByText('Initech')).toBeInTheDocument();
		const [nw, rl, ini] = cells(/^First year$/);
		expect(ini).not.toHaveAttribute('data-tone');
		expect(ini).toHaveClass('text-muted-foreground');
		expect(nw).toHaveAttribute('data-tone', 'good');
		expect(rl).not.toHaveAttribute('data-tone');
		expect(cells('Base salary')[2]).not.toHaveAttribute('data-tone');
		expect(localStorage.getItem('landfallhq.filters.offers.past')).toBe('true');
	});

	it('remembers the past toggle', async () => {
		localStorage.setItem('landfallhq.filters.offers.past', 'true');
		await mount(response({ offers: [northwind, initech] }));
		expect(within(screen.getByRole('table')).getByText('Initech')).toBeInTheDocument();
		expect(screen.getByRole('checkbox', { name: 'Show past offers' })).toBeChecked();
	});

	it('an offer without a base says "Add the base salary"', async () => {
		await mount(response({ offers: [northwind, { ...ridgeline, baseSalary: null }] }));
		const [nw, rl] = cells(/^First year$/);
		expect(rl).toHaveTextContent('Add the base salary');
		expect(cells('Average year')[1]).toHaveTextContent('Add the base salary');
		// One total only: nobody leads.
		expect(nw).not.toHaveAttribute('data-tone');
	});

	it('an exact tie has no leader', async () => {
		await mount(response({ offers: [northwind, { ...northwind, id: 7 }] }));
		for (const c of cells(/^First year$/)) {
			expect(c).not.toHaveAttribute('data-tone');
			expect(c).not.toHaveTextContent('+$');
		}
	});

	it('shows Notes only when some offer has them', async () => {
		await mount();
		expect(screen.queryByRole('rowheader', { name: 'Notes' })).not.toBeInTheDocument();
	});

	it('shows Notes, never green, when an offer has them', async () => {
		await mount(response({ offers: [{ ...northwind, notes: 'Negotiable' }, ridgeline] }));
		const [a, b] = cells('Notes');
		expect(a).toHaveTextContent('Negotiable');
		expect(b).toHaveTextContent('—');
		expect(a).not.toHaveAttribute('data-tone');
	});

	it('empty states', async () => {
		mockRoutes({ 'GET /api/offers': () => response({ offers: [] }) });
		const { unmount } = render(<Offers />, inRouter());
		expect(await screen.findByText('No offers yet.')).toBeInTheDocument();
		expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
		unmount();

		mockRoutes({ 'GET /api/offers': () => response({ offers: [initech] }) });
		render(<Offers />, inRouter());
		expect(await screen.findByText('No current offers.')).toBeInTheDocument();
		expect(screen.queryByRole('table')).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole('checkbox', { name: 'Show past offers' }));
		expect(screen.getByRole('table')).toBeInTheDocument();
	});

	it('a baseline with no offers still shows, with its menu', async () => {
		mockRoutes({ 'GET /api/offers': () => response({ offers: [], baseline: currentJob }) });
		render(<Offers />, inRouter());
		expect(await screen.findByText('No offers yet.')).toBeInTheDocument();
		expect(screen.getByText('Current job')).toBeInTheDocument();
		expect(screen.queryByRole('table')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Set baseline' })).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Actions for Current job' }));
		expect(await screen.findByRole('menuitem', { name: 'Remove' })).toBeInTheDocument();
		expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
	});

	it('a baseline with only hidden past offers still shows', async () => {
		mockRoutes({ 'GET /api/offers': () => response({ offers: [initech], baseline: currentJob }) });
		render(<Offers />, inRouter());
		expect(await screen.findByText('No current offers.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Actions for Current job' })).toBeInTheDocument();
	});

	it('?past=1 shows past offers without saving the toggle', async () => {
		await mount(response({ offers: [northwind, initech] }), '/offers?past=1');
		expect(within(screen.getByRole('table')).getByText('Initech')).toBeInTheDocument();
		expect(localStorage.getItem('landfallhq.filters.offers.past')).toBeNull();
	});

	it('the table scrolls sideways inside its card at any width', async () => {
		await mount();
		expect(screen.getByRole('table').parentElement).toHaveClass('overflow-x-auto');
	});

	it('answer-by on the day itself says "0 days", amber when nearest', async () => {
		await mount(response({ offers: [{ ...northwind, answerBy: TODAY }, ridgeline] }));
		const [nw] = cells('Answer by');
		expect(nw).toHaveTextContent('Nov 12 · 0 days');
		expect(nw).toHaveAttribute('data-tone', 'warn');
	});
});

describe('OfferCards (phone)', () => {
	it('shows short values, the green winner and the amber nearest deadline', () => {
		const { container } = render(
			<OfferCards
				current={[northwind, ridgeline]}
				past={[]}
				baseline={null}
				today={TODAY}
				menu={() => null}
			/>,
		);
		const phone = within(container);
		const green = [...container.querySelectorAll('[data-tone="good"]')].map((e) => e.textContent);
		expect(green).toContain('$352,740+$32,880');
		expect(green).toContain('$225k');
		expect(green).toContain('−$95/mo');
		expect(green).toContain('25 days');
		expect(green).toContain('15%');
		expect(phone.getByText('Answer by Nov 20 · 8 days')).toHaveAttribute('data-tone', 'warn');
		expect(phone.getByText('Answer by Nov 25 · 13 days')).not.toHaveAttribute('data-tone');
	});

	it('two columns keep the label and values on one row', () => {
		const { container } = render(
			<OfferCards
				current={[northwind, ridgeline]}
				past={[]}
				baseline={null}
				today={TODAY}
				menu={() => null}
			/>,
		);
		const values = container.querySelector('[data-line="Base salary"] [data-values]');
		expect(values).toHaveAttribute('data-values', 'row');
	});

	it('three columns put the label above one cell per value, so none wraps alone', () => {
		const { container } = render(
			<OfferCards
				current={[northwind, ridgeline]}
				past={[]}
				baseline={currentJob}
				today={TODAY}
				menu={() => null}
			/>,
		);
		const lines = [...container.querySelectorAll('[data-line]')];
		expect(lines.length).toBeGreaterThan(5);
		for (const line of lines) {
			const values = line.querySelector('[data-values]') as HTMLElement;
			expect(values).toHaveAttribute('data-values', 'grid');
			expect(values.className).not.toMatch(/flex-wrap/);
			expect(values.style.gridTemplateColumns).toMatch(/^repeat\(3, /);
			expect(values.children).toHaveLength(3);
		}
	});
});

describe('Offers page editing', () => {
	const jobs = {
		jobs: [
			{ id: 1, title: 'Staff Engineer', company: { id: 1, name: 'Northwind' } },
			{ id: 7, title: 'Staff Designer', company: { id: 7, name: 'Fabrikam' } },
		],
	};

	it('Add offer picks a job (not one that has an offer) then saves', async () => {
		const calls = mockRoutes({
			'GET /api/offers': () => response(),
			'GET /api/jobs': () => jobs,
			'POST /api/offers': () => json(201, { id: 9 }),
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		await userEvent.click(screen.getByRole('button', { name: 'Add offer' }));
		await userEvent.type(await screen.findByLabelText('Search jobs'), 'staff');
		const dialog = within(screen.getByRole('dialog'));
		expect(await dialog.findByText('Fabrikam')).toBeInTheDocument();
		expect(dialog.queryByText('Northwind')).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /Staff Designer/ }));
		await userEvent.type(screen.getByLabelText('Base salary, per year'), '180000');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await screen.findByRole('table');
		expect(calls).toEqual([
			{
				method: 'POST',
				url: '/api/offers',
				body: { kind: 'offer', jobId: 7, baseSalary: 180000, vestYears: 4, cliffMonths: 12 },
			},
		]);
	});

	it('Add offer shows an inline message on a 409', async () => {
		mockRoutes({
			'GET /api/offers': () => response({ offers: [] }),
			'GET /api/jobs': () => jobs,
			'POST /api/offers': () => json(409, { error: 'exists' }),
		});
		render(<Offers />, inRouter());
		await userEvent.click(await screen.findByRole('button', { name: 'Add offer' }));
		await userEvent.type(await screen.findByLabelText('Search jobs'), 'fabrikam');
		await userEvent.click(await screen.findByRole('button', { name: /Staff Designer/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(await screen.findByText('That job already has an offer.')).toBeInTheDocument();
	});

	it('Set baseline saves a baseline', async () => {
		const calls = mockRoutes({
			'GET /api/offers': () => response({ offers: [] }),
			'POST /api/offers': () => json(201, { id: 9 }),
		});
		render(<Offers />, inRouter());
		await userEvent.click(await screen.findByRole('button', { name: 'Set baseline' }));
		await userEvent.type(screen.getByLabelText('Label'), 'Current job');
		await userEvent.type(screen.getByLabelText('Base salary, per year'), '200k');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await screen.findByText('No offers yet.');
		expect(calls).toEqual([
			{
				method: 'POST',
				url: '/api/offers',
				body: {
					kind: 'baseline',
					label: 'Current job',
					baseSalary: 200000,
					vestYears: 4,
					cliffMonths: 12,
				},
			},
		]);
	});

	it('Edit sends only what changed', async () => {
		const calls = mockRoutes({
			'GET /api/offers': () => response(),
			'PATCH /api/offers/1': () => ({}),
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		const table = within(screen.getByRole('table'));
		await userEvent.click(table.getByRole('button', { name: 'Actions for Northwind' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
		await userEvent.clear(screen.getByLabelText('PTO (days)'));
		await userEvent.type(screen.getByLabelText('PTO (days)'), '22');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await screen.findByRole('table');
		expect(calls).toEqual([{ method: 'PATCH', url: '/api/offers/1', body: { ptoDays: 22 } }]);
	});

	it('Delete asks first', async () => {
		const calls = mockRoutes({
			'GET /api/offers': () => response(),
			'DELETE /api/offers/1': () => json(204, null),
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		const table = within(screen.getByRole('table'));
		await userEvent.click(table.getByRole('button', { name: 'Actions for Northwind' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		const dialog = await screen.findByRole('dialog', { name: 'Delete the offer from Northwind?' });
		expect(within(dialog).getByText("This can't be undone.")).toBeInTheDocument();
		expect(calls).toEqual([]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete offer' }));
		await screen.findByRole('table');
		expect(calls).toEqual([{ method: 'DELETE', url: '/api/offers/1', body: undefined }]);
	});

	it('a failed refresh keeps the table and shows a small alert', async () => {
		let fail = false;
		mockRoutes({
			'GET /api/offers': () => (fail ? json(500, { error: 'internal' }) : response()),
			'DELETE /api/offers/1': () => {
				fail = true;
				return json(204, null);
			},
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		const table = within(screen.getByRole('table'));
		await userEvent.click(table.getByRole('button', { name: 'Actions for Northwind' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		const dialog = await screen.findByRole('dialog', { name: 'Delete the offer from Northwind?' });
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete offer' }));
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the latest offers.");
		expect(screen.getByRole('table')).toBeInTheDocument();
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
	});

	it('shows the full-page error when the first load fails, with Try again', async () => {
		let fail = true;
		mockRoutes({
			'GET /api/offers': () => (fail ? json(500, { error: 'internal' }) : response()),
		});
		render(<Offers />, inRouter());
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your offers.");
		expect(screen.queryByRole('table')).toBeNull();
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('table')).toBeInTheDocument();
	});

	it('shows Loading… until the offers arrive', async () => {
		mockRoutes({ 'GET /api/offers': () => response() });
		render(<Offers />, inRouter());
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await screen.findByRole('table');
		expect(screen.queryByText('Loading…')).toBeNull();
	});

	it('the baseline menu says Remove', async () => {
		mockRoutes({ 'GET /api/offers': () => response({ baseline: currentJob }) });
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		const table = within(screen.getByRole('table'));
		await userEvent.click(table.getByRole('button', { name: 'Actions for Current job' }));
		expect(await screen.findByRole('menuitem', { name: 'Remove' })).toBeInTheDocument();
	});
});

describe('Offers page responds and confirms', () => {
	const header = (name: RegExp) =>
		within(screen.getByRole('table')).getByRole('columnheader', { name });

	it("an edited offer's column flashes once the save lands", async () => {
		mockRoutes({
			'GET /api/offers': () => response(),
			'PATCH /api/offers/1': () => ({}),
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		expect(header(/Northwind/)).not.toHaveAttribute('data-pulse');
		await userEvent.click(
			within(screen.getByRole('table')).getByRole('button', { name: 'Actions for Northwind' }),
		);
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
		await userEvent.clear(screen.getByLabelText('PTO (days)'));
		await userEvent.type(screen.getByLabelText('PTO (days)'), '22');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(header(/Northwind/)).toHaveAttribute('data-pulse', 'ok'));
		expect(header(/Ridgeline/)).not.toHaveAttribute('data-pulse');
	});

	it("a new offer's column flashes when it arrives", async () => {
		let added = false;
		const fabrikam = {
			...ridgeline,
			id: 9,
			jobId: 7,
			job: { ...ridgeline.job, id: 7, company: 'Fabrikam' },
		} as typeof ridgeline;
		mockRoutes({
			'GET /api/offers': () =>
				response(added ? { offers: [northwind, ridgeline, fabrikam] } : undefined),
			'GET /api/jobs': () => ({
				jobs: [{ id: 7, title: 'Staff Designer', company: { id: 7, name: 'Fabrikam' } }],
			}),
			'POST /api/offers': () => {
				added = true;
				return json(201, { id: 9 });
			},
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		await userEvent.click(screen.getByRole('button', { name: 'Add offer' }));
		await userEvent.type(await screen.findByLabelText('Search jobs'), 'fabrikam');
		await userEvent.click(await screen.findByRole('button', { name: /Staff Designer/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(header(/Fabrikam/)).toHaveAttribute('data-pulse', 'ok'));
	});

	it('Delete takes the offer away at once, without waiting in the dialog', async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let gone = false;
		mockRoutes({
			'GET /api/offers': () => response(gone ? { offers: [ridgeline] } : undefined),
			'DELETE /api/offers/1': async () => {
				await gate;
				gone = true;
				return json(204, null);
			},
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		await userEvent.click(
			within(screen.getByRole('table')).getByRole('button', { name: 'Actions for Northwind' }),
		);
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete offer' }),
		);
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(screen.queryByText('Northwind')).toBeNull();
		release();
		// Once the reload is in, it stays gone.
		await waitFor(() => expect(gone).toBe(true));
		await waitFor(() => expect(header(/Ridgeline/)).toBeInTheDocument());
		expect(screen.queryByText('Northwind')).toBeNull();
	});

	it('a delete that fails brings the offer back and says so', async () => {
		mockRoutes({
			'GET /api/offers': () => response(),
			'DELETE /api/offers/1': () => json(500, { error: 'internal' }),
		});
		render(<Offers />, inRouter());
		await screen.findByRole('table');
		await userEvent.click(
			within(screen.getByRole('table')).getByRole('button', { name: 'Actions for Northwind' }),
		);
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		await userEvent.click(
			within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete offer' }),
		);
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't delete the offer from Northwind. Try again.",
		);
		expect(header(/Northwind/)).toBeInTheDocument();
	});
});
