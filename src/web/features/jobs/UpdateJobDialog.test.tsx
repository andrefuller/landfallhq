import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { JobChange, JobUpdateRead } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { UpdateJobDialog } from './UpdateJobDialog';

/** The hidden file input the Choose a PDF button opens (hidden from screen readers too). */
const pdfInput = () => document.getElementById('update-job-pdf') as HTMLInputElement;

const location: JobChange = { field: 'location', old: 'Remote (US)', next: 'New York, NY' };
const mustHaves: JobChange = { field: 'mustHaves', old: [], added: ['5+ years of React'] };
const review = (
	changes: JobChange[],
	mismatch: { title: string; company: string } | null = null,
): JobUpdateRead => ({ needText: false, changes, mismatch });

function setup(
	routes: Record<string, (body: unknown) => unknown>,
	props: { initial?: { text?: string; url?: string } } = {},
) {
	const calls = mockRoutes(routes);
	const onSaved = vi.fn();
	const onOpenChange = vi.fn();
	render(
		<MemoryRouter>
			<UpdateJobDialog
				job={{ id: 1, title: 'Staff Web Engineer' }}
				open
				onOpenChange={onOpenChange}
				onSaved={onSaved}
				{...props}
			/>
		</MemoryRouter>,
	);
	return { calls, onSaved, onOpenChange };
}

async function readText(text = 'Hi, the role moved to NYC.') {
	await userEvent.type(
		screen.getByRole('textbox', { name: "Paste the recruiter's message" }),
		text,
	);
	await userEvent.click(screen.getByRole('button', { name: 'Read it' }));
}

describe('UpdateJobDialog', () => {
	it('pastes text, reads it and shows each change ticked as old → new', async () => {
		const { calls } = setup({
			'POST /api/jobs/1/update/read': () => review([location, mustHaves]),
		});
		expect(screen.getByRole('dialog', { name: 'Update Staff Web Engineer' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Read it' }).hasAttribute('disabled')).toBe(true);
		await readText('Hello');
		expect(await screen.findByText('2 changes from the message')).toBeTruthy();
		expect(calls[0]).toMatchObject({ url: '/api/jobs/1/update/read', body: { text: 'Hello' } });
		const loc = screen.getByRole('checkbox', { name: /Location Remote \(US\) → New York, NY/ });
		const must = screen.getByRole('checkbox', { name: /Must-haves \+ 5\+ years of React/ });
		expect((loc as HTMLInputElement).checked).toBe(true);
		expect((must as HTMLInputElement).checked).toBe(true);
		expect(screen.getByRole('button', { name: 'Save 2 changes' })).toBeTruthy();
	});

	it('unticking a change leaves it out of the save', async () => {
		const { calls, onSaved } = setup({
			'POST /api/jobs/1/update/read': () => review([location, mustHaves]),
			'POST /api/jobs/1/update/apply': () => ({ id: 1 }),
		});
		await readText();
		await userEvent.click(await screen.findByRole('checkbox', { name: /Location/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Save 1 change' }));
		await waitFor(() => expect(onSaved).toHaveBeenCalled());
		const apply = calls.find((c) => c.url === '/api/jobs/1/update/apply');
		expect(apply?.body).toEqual({ changes: [mustHaves] });
	});

	it('disables Save when nothing is ticked', async () => {
		setup({ 'POST /api/jobs/1/update/read': () => review([location]) });
		await readText();
		await userEvent.click(await screen.findByRole('checkbox', { name: /Location/ }));
		expect(screen.getByRole('button', { name: 'Save 0 changes' }).hasAttribute('disabled')).toBe(
			true,
		);
	});

	it('says a failed save and keeps the review', async () => {
		const { onSaved } = setup({
			'POST /api/jobs/1/update/read': () => review([location]),
			'POST /api/jobs/1/update/apply': () => json(500, { error: 'boom' }),
		});
		await readText();
		await userEvent.click(await screen.findByRole('button', { name: 'Save 1 change' }));
		expect(await screen.findByText("Couldn't save the changes. Try again.")).toBeTruthy();
		expect(onSaved).not.toHaveBeenCalled();
	});

	it('labels a method with no target by the method alone', async () => {
		setup({
			'POST /api/jobs/1/update/read': () =>
				review([
					{
						field: 'apply',
						old: { method: 'email', target: null },
						next: { method: 'web', target: 'https://example.com/apply' },
					},
				]),
		});
		await readText();
		expect(
			await screen.findByRole('checkbox', {
				name: /How to apply Email → Web · https:\/\/example\.com\/apply/,
			}),
		).toBeTruthy();
	});

	it('moves focus to the review heading once it shows', async () => {
		setup({ 'POST /api/jobs/1/update/read': () => review([location]) });
		await readText();
		await waitFor(() =>
			expect(screen.getByRole('heading', { name: '1 change from the message' })).toHaveFocus(),
		);
	});

	it('moves focus back to the paste box after a failed read', async () => {
		setup({ 'POST /api/jobs/1/update/read': () => json(500, { error: 'unknown' }) });
		await readText();
		await screen.findByText("Couldn't read that. Try again.");
		await waitFor(() =>
			expect(screen.getByRole('textbox', { name: "Paste the recruiter's message" })).toHaveFocus(),
		);
	});

	it('keeps Cancel disabled while the changes save', async () => {
		let finish: (v: unknown) => void = () => {};
		setup({
			'POST /api/jobs/1/update/read': () => review([location]),
			'POST /api/jobs/1/update/apply': () => new Promise((r) => (finish = r)),
		});
		await readText();
		await userEvent.click(await screen.findByRole('button', { name: 'Save 1 change' }));
		expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
		finish(json(200, {}));
	});

	it('refuses a PDF over 10 MB before sending it', async () => {
		const { calls } = setup({});
		const big = new File(['%PDF'], 'big.pdf', { type: 'application/pdf' });
		Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
		await userEvent.upload(pdfInput(), big);
		await userEvent.click(screen.getByRole('button', { name: 'Read it' }));
		expect(await screen.findByText('That PDF is over 10 MB.')).toBeTruthy();
		expect(calls).toEqual([]);
	});

	it('says to try again when the network fails', async () => {
		setup({});
		vi.mocked(globalThis.fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await readText();
		expect(await screen.findByText("Couldn't read that. Try again.")).toBeTruthy();
	});

	it('shows a visible Choose a PDF button and the chosen file name', async () => {
		setup({});
		expect(screen.getByRole('button', { name: 'Choose a PDF' })).toBeTruthy();
		// Screen readers hear one Choose a PDF: the input behind the button is hidden from them.
		expect(screen.queryByLabelText('Choose a PDF')).toBeNull();
		expect(pdfInput()).toHaveAttribute('aria-hidden', 'true');
		const file = new File(['%PDF-1.4'], 'role.pdf', { type: 'application/pdf' });
		await userEvent.upload(pdfInput(), file);
		expect(screen.getByText('role.pdf')).toBeTruthy();
	});

	it('reads a chosen PDF', async () => {
		const { calls } = setup({
			'POST /api/jobs/1/update/pdf': () => review([location]),
		});
		const file = new File(['%PDF-1.4'], 'role.pdf', { type: 'application/pdf' });
		await userEvent.upload(pdfInput(), file);
		await userEvent.click(screen.getByRole('button', { name: 'Read it' }));
		expect(await screen.findByText('1 change from the message')).toBeTruthy();
		expect(calls[0]?.url).toBe('/api/jobs/1/update/pdf');
		expect((calls.at(0)?.body as FormData | undefined)?.get('file')).toBeInstanceOf(File);
	});

	it('says when there is nothing new', async () => {
		const { onOpenChange } = setup({ 'POST /api/jobs/1/update/read': () => review([]) });
		await readText();
		expect(
			await screen.findByText("Nothing new: everything in it matches what's saved."),
		).toBeTruthy();
		await userEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('warns about a different job', async () => {
		setup({
			'POST /api/jobs/1/update/read': () =>
				review([location], { title: 'Data Engineer', company: 'Harborline' }),
		});
		await readText();
		expect(
			await screen.findByText(
				'This looks like a different job: Data Engineer at Harborline. Check before saving.',
			),
		).toBeTruthy();
		expect((screen.getByRole('checkbox', { name: /Location/ }) as HTMLInputElement).checked).toBe(
			true,
		);
	});

	it('shows the PDF errors, and pasting text afterwards reads the text, not the old PDF', async () => {
		let status = 413;
		const { calls } = setup({
			'POST /api/jobs/1/update/pdf': () =>
				status === 413 ? json(413, { error: 'too_large' }) : json(400, { error: 'bad_file' }),
			'POST /api/jobs/1/update/read': () => review([location]),
		});
		const file = new File(['%PDF'], 'role.pdf', { type: 'application/pdf' });
		await userEvent.upload(pdfInput(), file);
		await userEvent.click(screen.getByRole('button', { name: 'Read it' }));
		expect(await screen.findByText('That PDF is over 10 MB.')).toBeTruthy();
		status = 400;
		await userEvent.upload(pdfInput(), file);
		await userEvent.click(screen.getByRole('button', { name: 'Read it' }));
		expect(
			await screen.findByText(
				'That PDF has no text to read. It may be a scan; paste the text instead.',
			),
		).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Read it' }).hasAttribute('disabled')).toBe(true);
		await readText('pasted instead');
		expect(await screen.findByText('1 change from the message')).toBeTruthy();
		const last = calls.at(-1);
		expect(last).toMatchObject({
			url: '/api/jobs/1/update/read',
			body: { text: 'pasted instead' },
		});
		expect(calls.filter((c) => c.url.endsWith('/pdf'))).toHaveLength(2);
	});

	it("a link it couldn't read brings back the paste box", async () => {
		setup(
			{ 'POST /api/jobs/1/update/read': () => ({ needText: true }) },
			{ initial: { url: 'https://example.com/job' } },
		);
		expect(
			await screen.findByText("Couldn't read that page. Paste the text instead."),
		).toBeTruthy();
		expect(screen.getByRole('textbox', { name: "Paste the recruiter's message" })).toBeTruthy();
	});

	it('with initial, reads at once', async () => {
		const { calls } = setup(
			{ 'POST /api/jobs/1/update/read': () => review([location]) },
			{ initial: { text: 'pasted elsewhere' } },
		);
		expect(await screen.findByText('1 change from the message')).toBeTruthy();
		expect(calls).toHaveLength(1);
		expect(calls[0]?.body).toEqual({ text: 'pasted elsewhere' });
	});

	it('shows a missing key with a Settings link', async () => {
		setup({
			'POST /api/jobs/1/update/read': () =>
				json(409, { error: 'ai_no_key', provider: 'anthropic' }),
		});
		await readText();
		expect(await screen.findByRole('link', { name: /Add your .* key in Settings/ })).toBeTruthy();
	});

	it('empty old values read Not set, and salary and how to apply are formatted', async () => {
		setup({
			'POST /api/jobs/1/update/read': () =>
				review([
					{ field: 'workMode', old: null, next: 'remote' },
					{
						field: 'salary',
						old: { min: 190000, max: 220000 },
						next: { min: 200000, max: null },
					},
					{
						field: 'apply',
						old: { method: null, target: null },
						next: { method: 'email', target: 'jobs@example.com' },
					},
				]),
		});
		await readText();
		expect(
			await screen.findByRole('checkbox', { name: /Work mode Not set → Remote/ }),
		).toBeTruthy();
		expect(
			screen.getByRole('checkbox', {
				name: /Salary range \$190,000–\$220,000 → From \$200,000/,
			}),
		).toBeTruthy();
		expect(
			screen.getByRole('checkbox', { name: /How to apply Not set → Email · jobs@example.com/ }),
		).toBeTruthy();
	});

	it('shows an added description section as + From the recruiter', async () => {
		setup({
			'POST /api/jobs/1/update/read': () =>
				review([
					{
						field: 'description',
						old: 'About us.',
						next: 'From the recruiter (Nov 23):\nLead the web team.',
						mode: 'append',
					},
				]),
		});
		await readText();
		const row = await screen.findByRole('checkbox', {
			name: /Description \+ From the recruiter \(Nov 23\): Lead the web team\./,
		});
		expect(row.closest('label')?.textContent).not.toContain('→');
	});
});
