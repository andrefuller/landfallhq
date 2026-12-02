import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { HiddenMailResponse, OutreachItem } from '../../../shared/mail';
import { json, mockRoutes } from '../../test-api';
import { mailRef } from '../mail/fixtures';
import { HiddenMail } from './HiddenMail';

const statement = (over: Partial<OutreachItem> = {}): OutreachItem => {
	const ref = mailRef({
		id: 8,
		fromName: 'Avis',
		fromEmail: 'statements@e.avis.com',
		subject: 'Your account statement is available',
		summary: 'An automated loyalty account statement.',
	});
	return {
		...ref,
		via: 'email',
		link: null,
		company: '',
		role: '',
		agency: '',
		recruiterTitle: '',
		count: 1,
		lastDate: ref.date,
		...over,
	};
};

describe('HiddenMail', () => {
	it('shows nothing when no mail is hidden', async () => {
		let asked = false;
		mockRoutes({
			'GET /api/mail/hidden': () => {
				asked = true;
				return { total: 0, items: [] };
			},
		});
		const { container } = render(<HiddenMail timeZone="America/New_York" />);
		await waitFor(() => expect(asked).toBe(true));
		await act(() => new Promise((r) => setTimeout(r, 0)));
		expect(container).toBeEmptyDOMElement();
	});

	it('shows nothing when the list fails to load', async () => {
		mockRoutes({ 'GET /api/mail/hidden': () => json(500, { error: 'boom' }) });
		const { container } = render(<HiddenMail timeZone="America/New_York" />);
		await act(() => new Promise((r) => setTimeout(r, 0)));
		expect(container).toBeEmptyDOMElement();
	});

	it('keeps hidden mail behind a count; opening it lists each one with Move to outreach', async () => {
		let answer: HiddenMailResponse = {
			total: 2,
			items: [statement(), statement({ id: 9, subject: 'A free kit' })],
		};
		const calls = mockRoutes({
			'GET /api/mail/hidden': () => answer,
			'POST /api/mail/outreach/8/restore': () => ({ ok: true }),
		});
		render(<HiddenMail timeZone="America/New_York" />);
		const summary = await screen.findByText('Hidden mail (2): not about jobs');
		const list = summary.closest('details') as HTMLDetailsElement;
		expect(list.open).toBe(false);
		await userEvent.click(summary);
		const row = within(list)
			.getByText('Your account statement is available')
			.closest('li') as HTMLElement;
		expect(within(row).getByText('An automated loyalty account statement.')).toBeInTheDocument();
		answer = { total: 1, items: [statement({ id: 9, subject: 'A free kit' })] };
		await userEvent.click(within(row).getByRole('button', { name: 'Move to outreach' }));
		expect(calls).toContainEqual(
			expect.objectContaining({ method: 'POST', url: '/api/mail/outreach/8/restore' }),
		);
		expect(await screen.findByText('Hidden mail (1): not about jobs')).toBeInTheDocument();
		expect(screen.queryByText('Your account statement is available')).toBeNull();
	});

	it('says when more are hidden than listed', async () => {
		mockRoutes({ 'GET /api/mail/hidden': () => ({ total: 60, items: [statement()] }) });
		render(<HiddenMail timeZone="America/New_York" />);
		await userEvent.click(await screen.findByText('Hidden mail (60): not about jobs'));
		expect(screen.getByText('Showing the latest 1.')).toBeInTheDocument();
	});
});
