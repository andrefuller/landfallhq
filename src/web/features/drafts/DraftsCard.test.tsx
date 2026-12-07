import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftItem } from '../../../shared/drafts';
import { json, mockRoutes } from '../../test-api';
import { DraftsCard } from './DraftsCard';
import { thankYou } from './fixtures';

const needsContact = (over: Partial<DraftItem> = {}): DraftItem =>
	thankYou({
		id: 2,
		kind: 'follow_up',
		state: 'needs_contact',
		subject: 'Following up on my application',
		body: 'Hello, I applied for the Software Engineer III role on Oct 30 and wanted to check in.',
		job: { id: 7, title: 'Software Engineer III', company: 'Brightline Health' },
		interview: null,
		to: null,
		contacts: [
			{ id: 3, name: 'Jordan Ellis', email: 'jordan@brightline.example', role: 'recruiter' },
		],
		followUp: { n: 1, of: 2 },
		appliedOn: '2026-10-30',
		gmailUrl: null,
		...over,
	});

const KUBE_BODY = "Hi, I'm still very interested. My Kubernetes work lines up with the migration.";
const blocked = (over: Partial<DraftItem> = {}): DraftItem =>
	thankYou({
		id: 3,
		kind: 'follow_up',
		state: 'blocked',
		subject: 'Checking in on the Senior Frontend Engineer role',
		body: KUBE_BODY,
		checkedText: `Checking in on the Senior Frontend Engineer role\n\n${KUBE_BODY}`,
		issues: [{ kind: 'unknown_term', term: 'Kubernetes' }],
		job: { id: 8, title: 'Senior Frontend Engineer', company: 'Lumen Analytics' },
		interview: null,
		to: { id: 5, name: 'Recruiting', email: 'talent@lumen.example', role: 'recruiter' },
		followUp: { n: 1, of: 2 },
		gmailUrl: null,
		...over,
	});

/** The notes box's own Redraft: the card's Redraft is disabled while the box is open. */
const sendRedraft = (el: HTMLElement) =>
	within(el)
		.getAllByRole('button', { name: 'Redraft' })
		.find((b) => !(b as HTMLButtonElement).disabled) as HTMLElement;

function mount(drafts: DraftItem[], routes: Record<string, (body: unknown) => unknown> = {}) {
	let list = drafts;
	const calls = mockRoutes({
		'GET /api/drafts?open=1': () => ({ drafts: list }),
		...routes,
	});
	render(
		<MemoryRouter>
			<DraftsCard />
		</MemoryRouter>,
	);
	return {
		calls,
		set: (d: DraftItem[]) => {
			list = d;
		},
	};
}

const card = () => screen.findByRole('region', { name: 'Drafts to send' });

afterEach(() => {
	vi.useRealTimers();
});

describe('DraftsCard', () => {
	it('a failed load says so quietly, and Try again loads the drafts', async () => {
		let fails = true;
		mount([], {
			'GET /api/drafts?open=1': () =>
				fails ? json(500, { error: 'boom' }) : { drafts: [thankYou()] },
		});
		expect(await screen.findByText("Couldn't load your drafts.")).toBeInTheDocument();
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await card()).toBeInTheDocument();
	});

	/** The reads of the drafts so far. */
	const reads = () =>
		vi.mocked(fetch).mock.calls.filter(([u]) => String(u) === '/api/drafts?open=1').length;

	it('handed the drafts already read, draws them at once without reading them again', async () => {
		mockRoutes({ 'GET /api/drafts?open=1': () => ({ drafts: [] }) });
		render(
			<MemoryRouter>
				<DraftsCard initial={[thankYou()]} />
			</MemoryRouter>,
		);
		// In the first render: nothing waits on a read.
		expect(screen.getByRole('region', { name: 'Drafts to send' })).toBeInTheDocument();
		await act(async () => {});
		expect(reads()).toBe(0);
	});

	it('handed drafts after the page asked for a reload, reads them again', async () => {
		mockRoutes({ 'GET /api/drafts?open=1': () => ({ drafts: [] }) });
		render(
			<MemoryRouter>
				<DraftsCard initial={[thankYou()]} reload={1} />
			</MemoryRouter>,
		);
		await waitFor(() => expect(reads()).toBe(1));
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'Drafts to send' })).toBeNull(),
		);
	});

	it('is hidden when there are no drafts', async () => {
		mount([]);
		await act(async () => {});
		expect(screen.queryByRole('region', { name: 'Drafts to send' })).toBeNull();
	});

	it('shows the recipient, subject and first lines, with Open in Gmail, Redraft and Dismiss', async () => {
		mount([thankYou()]);
		const c = await card();
		const item = within(c).getByRole('listitem');
		expect(within(item).getByText('Thank-you')).toBeInTheDocument();
		expect(within(item).getByText('Kestrel Ads · Round 2, Technical')).toBeInTheDocument();
		expect(within(item).getByText('In Gmail')).toBeInTheDocument();
		expect(item).toHaveTextContent('To Sam Rivera <sam.rivera@kestrelads.example>');
		expect(within(item).getByText("Thank you for today's conversation")).toBeInTheDocument();
		expect(within(item).getByText(/Hi Sam, thanks for walking me through/)).toBeInTheDocument();
		expect(within(item).getByRole('link', { name: /Open in Gmail/ })).toHaveAttribute(
			'href',
			'https://mail.google.com/mail/u/0/#drafts?compose=dm1',
		);
		expect(within(item).getByRole('button', { name: 'Redraft' })).toBeInTheDocument();
		expect(within(item).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
		expect(within(c).getByText('1')).toBeInTheDocument();
	});

	it('a needs-contact draft asks for a contact; picking one puts it in Gmail', async () => {
		const { calls } = mount([needsContact()], {
			'PATCH /api/drafts/2': () =>
				needsContact({
					state: 'in_gmail',
					to: {
						id: 3,
						name: 'Jordan Ellis',
						email: 'jordan@brightline.example',
						role: 'recruiter',
					},
					gmailUrl: 'https://mail.google.com/mail/u/0/#drafts?compose=dm2',
				}),
		});
		const c = await card();
		const item = within(c).getByRole('listitem');
		expect(within(item).getByText('Follow-up 1 of 2')).toBeInTheDocument();
		expect(within(item).getByText('Who should get the follow-up?')).toBeInTheDocument();
		expect(within(item).queryByRole('link', { name: /Open in Gmail/ })).toBeNull();
		await userEvent.selectOptions(within(item).getByRole('combobox', { name: 'Contact' }), '3');
		expect(calls).toEqual([{ method: 'PATCH', url: '/api/drafts/2', body: { contactId: 3 } }]);
		expect(await within(item).findByRole('link', { name: /Open in Gmail/ })).toHaveAttribute(
			'href',
			'https://mail.google.com/mail/u/0/#drafts?compose=dm2',
		);
		expect(within(item).queryByText('Who should get the follow-up?')).toBeNull();
	});

	it('Add someone makes a new contact (Recruiter by default, with a typo hint) and addresses the draft', async () => {
		const { calls } = mount([needsContact({ kind: 'thank_you', followUp: null })], {
			'PATCH /api/drafts/2': () =>
				needsContact({
					state: 'in_gmail',
					to: { id: 11, name: 'Pat Kim', email: 'pat@gmail.com', role: 'recruiter' },
					gmailUrl: 'https://mail.google.com/mail/u/0/#drafts?compose=dm3',
				}),
		});
		const item = within(await card()).getByRole('listitem');
		expect(within(item).getByText('Who should get the thank-you?')).toBeInTheDocument();
		await userEvent.click(within(item).getByRole('button', { name: 'Add someone' }));
		await userEvent.type(within(item).getByRole('textbox', { name: 'Name' }), 'Pat Kim');
		await userEvent.type(within(item).getByRole('textbox', { name: 'Email' }), 'pat@gmial.con');
		await userEvent.click(
			within(item).getByRole('button', { name: 'Did you mean pat@gmail.com?' }),
		);
		expect(within(item).getByRole('combobox', { name: 'Role' })).toHaveValue('recruiter');
		const save = within(item).getByRole('button', { name: 'Save and address' });
		await userEvent.dblClick(save);
		expect(calls).toEqual([
			{
				method: 'PATCH',
				url: '/api/drafts/2',
				body: { newContact: { name: 'Pat Kim', email: 'pat@gmail.com', role: 'recruiter' } },
			},
		]);
		expect(await within(item).findByText(/Pat Kim/)).toBeInTheDocument();
		expect(within(item).queryByRole('button', { name: 'Add someone' })).toBeNull();
	});

	it('Add someone with an email the server refuses says so and keeps what was typed', async () => {
		mount([needsContact()], {
			'PATCH /api/drafts/2': () => json(400, { error: 'invalid' }),
		});
		const item = within(await card()).getByRole('listitem');
		await userEvent.click(within(item).getByRole('button', { name: 'Add someone' }));
		await userEvent.type(within(item).getByRole('textbox', { name: 'Name' }), 'Pat Kim');
		await userEvent.type(within(item).getByRole('textbox', { name: 'Email' }), 'pat@x.example');
		await userEvent.selectOptions(
			within(item).getByRole('combobox', { name: 'Role' }),
			'hiring_manager',
		);
		await userEvent.click(within(item).getByRole('button', { name: 'Save and address' }));
		expect(await within(item).findByRole('alert')).toHaveTextContent(
			"That email address doesn't look right.",
		);
		expect(within(item).getByRole('textbox', { name: 'Name' })).toHaveValue('Pat Kim');
	});

	it('Attach resume attaches the job resume; Remove takes it off', async () => {
		const ok = { ok: true as const, n: 6 };
		const attached = { versionId: 41, n: 6, fileName: 'Casey - Kestrel Ads Resume.pdf' };
		const { calls } = mount([thankYou({ canAttachResume: ok })], {
			'POST /api/drafts/1/attach-resume': () => thankYou({ canAttachResume: ok, resume: attached }),
			'DELETE /api/drafts/1/attach-resume': () => thankYou({ canAttachResume: ok }),
		});
		const item = within(await card()).getByRole('listitem');
		await userEvent.dblClick(within(item).getByRole('button', { name: 'Attach resume v6' }));
		expect(await within(item).findByText('Resume v6 attached')).toBeInTheDocument();
		// Attached to text already written: says how to get it mentioned.
		expect(
			within(item).getByText(/doesn't mention it yet\. Redraft writes it again/),
		).toBeInTheDocument();
		await userEvent.click(within(item).getByRole('button', { name: 'Remove' }));
		expect(await within(item).findByRole('button', { name: 'Attach resume v6' })).toBeEnabled();
		expect(within(item).queryByText('Resume v6 attached')).toBeNull();
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'POST /api/drafts/1/attach-resume',
			'DELETE /api/drafts/1/attach-resume',
		]);
	});

	it("Attach resume is off, with the reason, when there's no resume to attach", async () => {
		mount([thankYou()]);
		const item = within(await card()).getByRole('listitem');
		expect(within(item).getByRole('button', { name: 'Attach resume' })).toBeDisabled();
		expect(
			within(item).getByText('Approve your resume and make its PDF in Tailor first.'),
		).toBeInTheDocument();
	});

	it("a blocked draft shows M3's how-to-fix lines, Not a claim, keep it, and Edit", async () => {
		const { calls } = mount([blocked()], {
			'PATCH /api/drafts/3': () => blocked({ state: 'in_gmail', issues: [] }),
		});
		const c = await card();
		const item = within(c).getByRole('listitem');
		expect(within(item).getByText('Not in Gmail yet')).toBeInTheDocument();
		expect(within(item).getByText('"Kubernetes" isn\'t in your profile')).toBeInTheDocument();
		expect(
			within(item).getByText(
				'Take "Kubernetes" out with Edit or add it to your profile if it\'s true.',
			),
		).toBeInTheDocument();
		expect(within(item).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
		await userEvent.click(within(item).getByRole('button', { name: 'Not a claim, keep it' }));
		expect(calls).toEqual([
			{
				method: 'PATCH',
				url: '/api/drafts/3',
				body: {
					notClaims: [
						{
							text: `Checking in on the Senior Frontend Engineer role\n\n${KUBE_BODY}`,
							term: 'Kubernetes',
						},
					],
				},
			},
		]);
		expect(await within(item).findByText('In Gmail')).toBeInTheDocument();
	});

	it('Edit saves the new text, which the server checks again', async () => {
		const { calls } = mount([blocked()], {
			'PATCH /api/drafts/3': () => blocked({ body: 'Hi, I am still keen.', issues: [] }),
		});
		const c = await card();
		const item = within(c).getByRole('listitem');
		await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
		const box = within(item).getByRole('textbox', { name: 'Body' });
		await userEvent.clear(box);
		await userEvent.type(box, 'Hi, I am still keen.');
		await userEvent.click(within(item).getByRole('button', { name: 'Save' }));
		expect(calls).toEqual([
			{
				method: 'PATCH',
				url: '/api/drafts/3',
				body: {
					subject: 'Checking in on the Senior Frontend Engineer role',
					body: 'Hi, I am still keen.',
				},
			},
		]);
		expect(await within(item).findByText('Hi, I am still keen.')).toBeInTheDocument();
	});

	it('Dismiss removes it; Redraft shows it working until the redraft lands', async () => {
		const { calls, set } = mount([thankYou(), needsContact()], {
			'POST /api/drafts/1/dismiss': () => json(204, null),
			'POST /api/drafts/2/redraft': () => json(202, { ok: true }),
		});
		const c = await card();
		const [first, second] = within(c).getAllByRole('listitem') as HTMLElement[];
		await userEvent.click(within(first as HTMLElement).getByRole('button', { name: 'Dismiss' }));
		expect(within(c).getAllByRole('listitem')).toHaveLength(1);

		set([needsContact({ working: true })]);
		await userEvent.click(within(second as HTMLElement).getByRole('button', { name: 'Redraft' }));
		// Redraft opens the notes box first; its own Redraft sends.
		await userEvent.click(sendRedraft(second as HTMLElement));
		expect(await within(c).findByText('Redrafting…')).toBeInTheDocument();
		expect(within(c).getByRole('button', { name: 'Redraft' })).toBeDisabled();
		set([needsContact({ body: 'Hello again, a new draft.' })]);
		expect(
			await within(c).findByText(/Hello again, a new draft/, {}, { timeout: 4000 }),
		).toBeInTheDocument();
		expect(within(c).queryByText('Redrafting…')).toBeNull();
		expect(calls.map((x) => x.url)).toEqual(['/api/drafts/1/dismiss', '/api/drafts/2/redraft']);
	});

	it('Redraft asks what it should say, sends the notes, and shows them after', async () => {
		const { calls, set } = mount([thankYou({ guidance: 'Thank Sam.' })], {
			'POST /api/drafts/1/redraft': () => json(202, { ok: true }),
		});
		const c = await card();
		const item = within(c).getByRole('listitem');
		expect(within(item).getByText('Thank Sam.')).toBeInTheDocument();

		await userEvent.click(within(item).getByRole('button', { name: 'Redraft' }));
		const notes = within(item).getByRole('textbox', { name: 'What should it say?' });
		expect(notes).toHaveValue('Thank Sam.');
		expect(within(item).getByText(/replaces the draft in Gmail/)).toBeInTheDocument();
		await userEvent.clear(notes);
		await userEvent.type(notes, 'Mention the roadmap. Say I can start in January.');
		set([
			thankYou({ working: true, guidance: 'Mention the roadmap. Say I can start in January.' }),
		]);
		await userEvent.click(sendRedraft(item));

		expect(calls.at(-1)).toMatchObject({
			url: '/api/drafts/1/redraft',
			body: { guidance: 'Mention the roadmap. Say I can start in January.' },
		});
		expect(await within(c).findByText('Redrafting…')).toBeInTheDocument();
		expect(within(c).queryByRole('textbox', { name: 'What should it say?' })).toBeNull();
		expect(
			within(c).getByText('Mention the roadmap. Say I can start in January.'),
		).toBeInTheDocument();
	});

	it('Redraft checks Gmail for changes and can bring Gmail’s version into the app', async () => {
		const { calls } = mount([thankYou()], {
			'GET /api/drafts/1/gmail-changes': () => ({
				changed: true,
				subject: "Thank you for today's conversation",
				body: 'Hi Sam, my own wording from Gmail.',
			}),
			'POST /api/drafts/1/use-gmail': () =>
				thankYou({ body: 'Hi Sam, my own wording from Gmail.' }),
		});
		const c = await card();
		const redraft = within(c).getByRole('button', { name: 'Redraft' });
		expect(redraft).toHaveAttribute('title', expect.stringMatching(/replaces the draft in Gmail/));
		await userEvent.click(redraft);
		expect(await within(c).findByRole('status')).toHaveTextContent(
			'You changed this draft in Gmail.',
		);
		await userEvent.click(within(c).getByRole('button', { name: "Use Gmail's version" }));
		expect(await within(c).findByText('The app now has your Gmail version.')).toBeInTheDocument();
		expect(within(c).getByText(/my own wording from Gmail/)).toBeInTheDocument();
		expect(calls.map((x) => `${x.method} ${x.url}`)).toEqual(['POST /api/drafts/1/use-gmail']);
	});

	it('no changes in Gmail: no prompt to use its version, and the warning still shows', async () => {
		mount([thankYou()], {
			'GET /api/drafts/1/gmail-changes': () => ({ changed: false }),
		});
		const c = await card();
		await userEvent.click(within(c).getByRole('button', { name: 'Redraft' }));
		expect(await within(c).findByText(/replaces the draft in Gmail/)).toBeInTheDocument();
		await waitFor(() => expect(within(c).queryByText('Checking Gmail for changes…')).toBeNull());
		expect(within(c).queryByRole('button', { name: "Use Gmail's version" })).toBeNull();
	});

	it('Cancel closes the notes box without redrafting', async () => {
		const { calls } = mount([thankYou()], {});
		const c = await card();
		await userEvent.click(within(c).getByRole('button', { name: 'Redraft' }));
		await userEvent.click(within(c).getByRole('button', { name: 'Cancel' }));
		expect(within(c).queryByRole('textbox', { name: 'What should it say?' })).toBeNull();
		expect(calls.filter((x) => x.url.endsWith('/redraft'))).toEqual([]);
	});

	it('a long email is clipped with Show full email, which opens and closes the rest', async () => {
		// jsdom lays nothing out: report the clamped body as taller than its box.
		const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
		const box = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
		try {
			mount([thankYou()]);
			const c = await card();
			const body = within(c)
				.getByText(/walking me through the roadmap/)
				.closest('p') as HTMLElement;
			expect(body).toHaveClass('line-clamp-3');
			const more = within(c).getByRole('button', { name: 'Show full email' });
			expect(more).toHaveAttribute('aria-expanded', 'false');
			await userEvent.click(more);
			expect(body).not.toHaveClass('line-clamp-3');
			const less = within(c).getByRole('button', { name: 'Show less' });
			expect(less).toHaveAttribute('aria-expanded', 'true');
			await userEvent.click(less);
			// It shrinks back first, then clamps.
			await waitFor(() => expect(body).toHaveClass('line-clamp-3'));
		} finally {
			tall.mockRestore();
			box.mockRestore();
		}
	});

	it('a short email that fits shows no Show full email', async () => {
		mount([thankYou()]);
		const c = await card();
		expect(within(c).queryByRole('button', { name: 'Show full email' })).toBeNull();
	});

	it('Open in Gmail tells the app it was opened, and still opens the draft', async () => {
		const { calls } = mount([thankYou()], {
			'POST /api/drafts/1/opened': () => json(204, null),
		});
		const item = within(await card()).getByRole('listitem');
		const open = within(item).getByRole('link', { name: /Open in Gmail/ });
		open.addEventListener('click', (e) => e.preventDefault());
		await userEvent.click(open);
		expect(calls).toEqual([{ method: 'POST', url: '/api/drafts/1/opened', body: undefined }]);
		expect(open).toHaveAttribute('target', '_blank');
	});

	it('a sent draft still in Gmail asks before deleting it: Delete draft, once', async () => {
		const { calls } = mount(
			[thankYou({ state: 'sent', leftover: 'sent_draft', sentOn: '2026-11-16', gmailUrl: null })],
			{ 'POST /api/drafts/1/delete-draft': () => json(204, null) },
		);
		const c = await card();
		const item = within(c).getByRole('listitem');
		expect(item).toHaveTextContent('Sent on Nov 16. The draft is still in Gmail.');
		expect(within(item).queryByRole('button', { name: 'Redraft' })).toBeNull();
		expect(within(item).queryByRole('button', { name: 'Dismiss' })).toBeNull();
		expect(within(item).queryByRole('button', { name: /Attach resume/ })).toBeNull();
		// Not one to send.
		expect(within(c).queryByText('1')).toBeNull();
		await userEvent.dblClick(within(item).getByRole('button', { name: 'Delete draft' }));
		expect(calls).toEqual([{ method: 'POST', url: '/api/drafts/1/delete-draft', body: undefined }]);
		await act(async () => {});
		// The last draft folds away first; then the card goes.
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'Drafts to send' })).toBeNull(),
		);
	});

	it('their own thank-you: Keep closes it here and leaves Gmail alone', async () => {
		const { calls } = mount(
			[thankYou({ state: 'sent', leftover: 'own_sent', sentOn: '2026-11-16', gmailUrl: null })],
			{ 'POST /api/drafts/1/keep-draft': () => json(204, null) },
		);
		const item = within(await card()).getByRole('listitem');
		expect(item).toHaveTextContent('You sent your own thank-you on Nov 16.');
		await userEvent.click(within(item).getByRole('button', { name: 'Keep' }));
		expect(calls).toEqual([{ method: 'POST', url: '/api/drafts/1/keep-draft', body: undefined }]);
		await act(async () => {});
		// The last draft folds away first; then the card goes.
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'Drafts to send' })).toBeNull(),
		);
	});

	it('a failed Delete draft says so and keeps the question', async () => {
		mount(
			[thankYou({ state: 'sent', leftover: 'sent_draft', sentOn: '2026-11-16', gmailUrl: null })],
			{
				'POST /api/drafts/1/delete-draft': () => json(502, { error: 'fetch_failed' }),
			},
		);
		const item = within(await card()).getByRole('listitem');
		await userEvent.click(within(item).getByRole('button', { name: 'Delete draft' }));
		expect(await within(item).findByRole('alert')).toHaveTextContent(
			"Couldn't update the draft. Try again.",
		);
		expect(within(item).getByRole('button', { name: 'Delete draft' })).toBeEnabled();
	});

	it('a draft gone from Gmail asks: I sent it or I deleted it', async () => {
		const { calls } = mount([thankYou({ gone: true, gmailUrl: null }), needsContact({ id: 2 })], {
			'POST /api/drafts/1/mark-sent': () => json(204, null),
			'POST /api/drafts/2/dismiss': () => json(204, null),
		});
		const c = await card();
		const [first] = within(c).getAllByRole('listitem') as HTMLElement[];
		const item = first as HTMLElement;
		expect(item).toHaveTextContent('Not in Gmail anymore. Sent or deleted?');
		expect(within(item).queryByText('In Gmail')).toBeNull();
		expect(within(item).queryByRole('button', { name: 'Redraft' })).toBeNull();
		expect(within(item).queryByRole('button', { name: /Attach resume/ })).toBeNull();
		await userEvent.dblClick(within(item).getByRole('button', { name: 'I sent it' }));
		expect(calls).toEqual([{ method: 'POST', url: '/api/drafts/1/mark-sent', body: undefined }]);
		expect(within(c).getAllByRole('listitem')).toHaveLength(1);
	});

	it('I deleted it dismisses a gone draft', async () => {
		const { calls } = mount([thankYou({ gone: true, gmailUrl: null })], {
			'POST /api/drafts/1/dismiss': () => json(204, null),
		});
		const item = within(await card()).getByRole('listitem');
		await userEvent.click(within(item).getByRole('button', { name: 'I deleted it' }));
		expect(calls).toEqual([{ method: 'POST', url: '/api/drafts/1/dismiss', body: undefined }]);
	});

	it('their own email that may be the thank-you: Yes, that was it, once', async () => {
		const asking = thankYou({
			state: 'sent',
			leftover: 'own_confirm',
			gmailUrl: null,
			sentOn: '2026-11-16',
			ownEmail: { subject: 'Great talking today', to: 'Kim Lee', sentOn: '2026-11-16' },
		});
		const { calls, set } = mount([asking], {
			'POST /api/drafts/1/confirm-own': () => {
				set([]);
				return json(204, null);
			},
		});
		const item = within(await card()).getByRole('listitem');
		expect(item).toHaveTextContent(
			'You emailed Kim Lee on Nov 16: “Great talking today”. Was that your thank-you for Round 2?',
		);
		await userEvent.dblClick(within(item).getByRole('button', { name: 'Yes, that was it' }));
		expect(calls).toEqual([
			{ method: 'POST', url: '/api/drafts/1/confirm-own', body: { yes: true } },
		]);
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'Drafts to send' })).toBeNull(),
		);
	});

	it('No keeps the app draft to send', async () => {
		const asking = thankYou({
			leftover: 'own_confirm',
			sentOn: '2026-11-16',
			ownEmail: { subject: 'Quick note', to: 'Kim Lee', sentOn: '2026-11-16' },
		});
		const { calls, set } = mount([asking], {
			'POST /api/drafts/1/confirm-own': () => {
				set([thankYou()]);
				return json(204, null);
			},
		});
		const item = within(await card()).getByRole('listitem');
		await userEvent.click(within(item).getByRole('button', { name: 'No' }));
		expect(calls).toEqual([
			{ method: 'POST', url: '/api/drafts/1/confirm-own', body: { yes: false } },
		]);
		expect(await screen.findByRole('link', { name: /Open in Gmail/ })).toBeInTheDocument();
	});
});

describe('DraftsCard: actions respond at once and confirm', () => {
	const held = () => {
		let answer: (r: Response) => void = () => {};
		const route = () =>
			new Promise<Response>((r) => {
				answer = r;
			});
		return { route, answer: (r: Response) => act(async () => answer(r)) };
	};
	const meta = (c: HTMLElement) => c.querySelector('h2')?.parentElement?.textContent ?? '';

	it('Dismiss folds the draft away before the server answers, and the count drops', async () => {
		const save = held();
		mount([thankYou(), thankYou({ id: 2 })], { 'POST /api/drafts/1/dismiss': save.route });
		const c = await card();
		expect(meta(c)).toContain('2');
		const [first] = within(c).getAllByRole('listitem') as HTMLElement[];
		await userEvent.click(within(first as HTMLElement).getByRole('button', { name: 'Dismiss' }));
		expect(within(c).getAllByRole('listitem')).toHaveLength(1);
		// The count crossfades: the old number fades out over a moment.
		await waitFor(() => expect(meta(c)).not.toContain('2'));
		expect(meta(c)).toContain('1');
		await save.answer(json(204, null));
	});

	it('a failed Dismiss brings the draft back and says so', async () => {
		mount([thankYou()], { 'POST /api/drafts/1/dismiss': () => json(500, { error: 'boom' }) });
		const c = await card();
		await userEvent.click(within(c).getByRole('button', { name: 'Dismiss' }));
		const item = within(c).getByRole('listitem');
		expect(await within(item).findByRole('alert')).toHaveTextContent(
			"Couldn't dismiss it. Try again.",
		);
		expect(within(item).getByRole('button', { name: 'Dismiss' })).toBeEnabled();
	});

	it('I sent it folds the question away before the server answers', async () => {
		const save = held();
		mount([thankYou({ gone: true, gmailUrl: null }), thankYou({ id: 2 })], {
			'POST /api/drafts/1/mark-sent': save.route,
		});
		const c = await card();
		const [first] = within(c).getAllByRole('listitem') as HTMLElement[];
		await userEvent.click(within(first as HTMLElement).getByRole('button', { name: 'I sent it' }));
		expect(within(c).getAllByRole('listitem')).toHaveLength(1);
		await save.answer(json(204, null));
	});

	it('a failed Delete draft brings the question back', async () => {
		mount(
			[thankYou({ state: 'sent', leftover: 'sent_draft', sentOn: '2026-11-16', gmailUrl: null })],
			{ 'POST /api/drafts/1/delete-draft': () => json(502, { error: 'fetch_failed' }) },
		);
		const c = await card();
		await userEvent.click(within(c).getByRole('button', { name: 'Delete draft' }));
		expect(await within(c).findByRole('alert')).toBeInTheDocument();
		expect(within(c).getAllByRole('listitem')).toHaveLength(1);
	});

	it('a saved edit pulses the draft', async () => {
		mount([blocked()], {
			'PATCH /api/drafts/3': () => blocked({ body: 'Hi, I am still keen.', issues: [] }),
		});
		const item = within(await card()).getByRole('listitem');
		await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
		await userEvent.click(within(item).getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(item).toHaveAttribute('data-pulse', 'ok'));
	});

	it('a redraft that lands pulses the draft', async () => {
		const { set } = mount([needsContact()], {
			'POST /api/drafts/2/redraft': () => json(202, { ok: true }),
		});
		const c = await card();
		const item = within(c).getByRole('listitem');
		set([needsContact({ working: true })]);
		await userEvent.click(within(item).getByRole('button', { name: 'Redraft' }));
		await userEvent.click(sendRedraft(item));
		await within(c).findByText('Redrafting…');
		set([needsContact({ body: 'Hello again, a new draft.' })]);
		await within(c).findByText(/Hello again, a new draft/, {}, { timeout: 4000 });
		await waitFor(() =>
			expect(within(c).getByRole('listitem')).toHaveAttribute('data-pulse', 'ok'),
		);
	});

	it('Open in Gmail is the one filled button; Dismiss steps back', async () => {
		mount([thankYou({ gmailUrl: 'https://mail.google.com/x' })]);
		const item = within(await card()).getByRole('listitem');
		const filled = [...item.querySelectorAll('[data-slot="button"]')].filter(
			(b) => (b.getAttribute('data-variant') ?? 'default') === 'default',
		);
		expect(filled.map((b) => b.textContent?.trim())).toEqual(['Open in Gmail']);
		expect(within(item).getByRole('button', { name: 'Dismiss' })).toHaveAttribute(
			'data-variant',
			'ghost',
		);
	});

	it('Show full email grows the same paragraph open, and shrinks it back', async () => {
		const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
		const box = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
		try {
			mount([thankYou()]);
			const c = await card();
			const body = within(c)
				.getByText(/walking me through the roadmap/)
				.closest('p') as HTMLElement;
			const frame = body.parentElement as HTMLElement;
			expect(frame).toHaveAttribute('data-expanded', 'false');
			await userEvent.click(within(c).getByRole('button', { name: 'Show full email' }));
			// The same paragraph, grown: not swapped for another.
			expect(
				within(c)
					.getByText(/walking me through the roadmap/)
					.closest('p'),
			).toBe(body);
			expect(frame).toHaveAttribute('data-expanded', 'true');
			await userEvent.click(within(c).getByRole('button', { name: 'Show less' }));
			expect(frame).toHaveAttribute('data-expanded', 'false');
			await waitFor(() => expect(body).toHaveClass('line-clamp-3'));
		} finally {
			tall.mockRestore();
			box.mockRestore();
		}
	});
});
