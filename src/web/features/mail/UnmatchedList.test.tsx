import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { JobListItem } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { mailRef } from './fixtures';
import { UnmatchedList } from './UnmatchedList';

const job = (id: number, title: string, company: string, isEnd = false) =>
	({
		id,
		title,
		company: { id, name: company, logoUrl: null },
		status: isEnd
			? { id: 2, label: 'Rejected', role: 'rejected', position: 9, isEnd, hidden: false }
			: { id: 1, label: 'Applied', role: 'applied', position: 1, isEnd, hidden: false },
	}) as JobListItem;

function mount() {
	const calls = mockRoutes({
		'GET /api/mail/unmatched': () => ({
			messages: [
				// The day in their settings' zone, which may differ from the browser's.
				{
					...mailRef({
						id: 3,
						fromName: 'Greenhouse',
						fromEmail: 'no-reply@greenhouse.io',
						subject: 'Thank you for applying to Corvid Labs',
						summary: null,
					}),
					day: '2026-11-07',
				},
				{
					...mailRef({ id: 4, subject: 'Your interview with Halcyon Pay', summary: null }),
					day: '2026-11-08',
				},
			],
		}),
		'GET /api/jobs': () => ({
			jobs: [
				job(7, 'Staff Software Engineer', 'Northwind Robotics'),
				job(8, 'Senior Frontend Engineer', 'Lumen Analytics'),
				job(9, 'Old Role', 'Closed Co', true),
			],
		}),
		'POST /api/mail/3/assign': () => mailRef({ id: 3 }),
		'POST /api/mail/4/ignore': () => ({ ok: true }),
	});
	render(<UnmatchedList />);
	return calls;
}

describe('UnmatchedList', () => {
	it('a failed load says so quietly, and Try again loads the list', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/mail/unmatched': () =>
				fails
					? json(500, { error: 'boom' })
					: { messages: [{ ...mailRef({ id: 3 }), day: '2026-11-07' }] },
			'GET /api/jobs': () => ({ jobs: [] }),
		});
		render(<UnmatchedList />);
		expect(await screen.findByText("Couldn't load unmatched replies.")).toBeInTheDocument();
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('region', { name: 'Unmatched' })).toBeInTheDocument();
	});

	it('attaches a message to a job picked from open or closed jobs', async () => {
		const calls = mount();
		const card = await screen.findByRole('region', { name: 'Unmatched' });
		expect(within(card).getByText('2 emails')).toBeInTheDocument();
		const row = (await within(card).findByText('Thank you for applying to Corvid Labs')).closest(
			'li',
		) as HTMLElement;
		expect(
			within(row).getByText('Greenhouse <no-reply@greenhouse.io> · Nov 7'),
		).toBeInTheDocument();
		const picker = within(row).getByRole('combobox', { name: 'Attach to job' });
		expect(
			within(picker)
				.getAllByRole('option')
				.map((o) => o.textContent),
		).toEqual([
			'Attach to job…',
			'Northwind Robotics · Staff Software Engineer',
			'Lumen Analytics · Senior Frontend Engineer',
			// Closed too, labelled: a rejection is usually for one already closed.
			'Closed Co · Old Role (Rejected)',
		]);
		expect([...picker.querySelectorAll('optgroup')].map((g) => g.getAttribute('label'))).toEqual([
			'Open jobs',
			'Closed jobs',
		]);
		const attach = within(row).getByRole('button', { name: 'Attach' });
		expect(attach).toBeDisabled();
		await userEvent.selectOptions(picker, '8');
		await userEvent.click(attach);
		expect(calls).toEqual([{ method: 'POST', url: '/api/mail/3/assign', body: { jobId: 8 } }]);
		expect(within(card).getByText('1 email')).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.queryByText('Thank you for applying to Corvid Labs')).not.toBeInTheDocument(),
		);
	});

	it('Ignore hides it', async () => {
		const calls = mount();
		const row = (await screen.findByText('Your interview with Halcyon Pay')).closest(
			'li',
		) as HTMLElement;
		await userEvent.click(within(row).getByRole('button', { name: 'Ignore' }));
		expect(calls).toEqual([{ method: 'POST', url: '/api/mail/4/ignore', body: undefined }]);
		await waitFor(() =>
			expect(screen.queryByText('Your interview with Halcyon Pay')).not.toBeInTheDocument(),
		);
	});

	it("Ignore folds the row away and drops the count at once, and brings it back with a note if it can't be saved", async () => {
		let answer: (r: Response) => void = () => {};
		mount();
		mockRoutes({
			'POST /api/mail/4/ignore': () => new Promise<Response>((r) => (answer = r)),
		});
		const card = await screen.findByRole('region', { name: 'Unmatched' });
		const row = (await within(card).findByText('Your interview with Halcyon Pay')).closest(
			'li',
		) as HTMLElement;
		const ignore = within(row).getByRole('button', { name: 'Ignore' });
		await userEvent.click(ignore);
		expect(row).toHaveAttribute('aria-hidden', 'true');
		expect(ignore).toBeDisabled();
		expect(within(card).getByText('1 email')).toBeInTheDocument();
		await act(async () => answer(json(500, { error: 'boom' })));
		expect(await within(row).findByRole('alert')).toHaveTextContent("Couldn't ignore it.");
		expect(row).not.toHaveAttribute('aria-hidden');
		expect(ignore).toBeEnabled();
		expect(within(card).getByText('2 emails')).toBeInTheDocument();
	});

	it('is hidden when nothing is unmatched', async () => {
		mockRoutes({
			'GET /api/mail/unmatched': () => ({ messages: [] }),
			'GET /api/jobs': () => ({ jobs: [] }),
		});
		const { container } = render(<UnmatchedList />);
		await new Promise((r) => setTimeout(r, 0));
		expect(container).toBeEmptyDOMElement();
	});
});
