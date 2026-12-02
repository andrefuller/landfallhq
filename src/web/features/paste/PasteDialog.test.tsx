import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import northwind from '../../../server/threads/fixtures/northwind.txt?raw';
import type { JobInput, PasteJobResponse } from '../../../shared/api';
import { PasteBox } from '../../components/shell/PasteBox';
import { json, mockRoutes } from '../../test-api';
import { AskProvider } from '../ask/AskProvider';
import { NORTHWIND_REVIEW } from '../threads/northwind-review';
import { PasteDialog } from './PasteDialog';

const draft: JobInput = {
	company: 'Acme',
	title: 'Staff Engineer',
	location: 'NYC',
	workMode: 'hybrid',
	salaryMin: 150000,
	salaryMax: 190000,
	applyMethod: 'web',
	applyTarget: 'https://acme.test/apply',
	description: 'Build things.',
	sourceUrl: 'https://acme.test/job',
	mustHaves: ['TypeScript', 'Postgres'],
	niceToHaves: ['Rust'],
};
const read = (extra: Partial<Extract<PasteJobResponse, { needText: false }>> = {}) =>
	({
		needText: false,
		draft,
		sourceUrl: 'https://acme.test/job',
		duplicates: [],
		...extra,
	}) satisfies PasteJobResponse;

function Where() {
	const l = useLocation();
	return (
		<>
			<output data-testid="where">{l.pathname + l.search}</output>
			<output data-testid="state">{JSON.stringify(l.state ?? null)}</output>
		</>
	);
}
const mount = (initial = 'https://acme.test/job') =>
	render(
		<MemoryRouter>
			<PasteDialog open initial={initial} onOpenChange={() => {}} />
			<Where />
		</MemoryRouter>,
	);

describe('PasteDialog', () => {
	it('reads a URL, then shows the editable draft', async () => {
		const calls = mockRoutes({ 'POST /api/paste/job': () => read() });
		mount();
		expect(screen.getByText('Reading the page…')).toBeInTheDocument();
		expect(await screen.findByLabelText('Title')).toHaveValue('Staff Engineer');
		expect(calls[0]?.body).toEqual({ url: 'https://acme.test/job' });
		expect(screen.getByLabelText('Company')).toHaveValue('Acme');
		expect(screen.getByLabelText('Location')).toHaveValue('NYC');
		expect(screen.getByLabelText('Work mode')).toHaveValue('hybrid');
		expect(screen.getByLabelText('Salary from')).toHaveValue(150000);
		expect(screen.getByLabelText('How to apply')).toHaveValue('web');
		expect(screen.getByLabelText('Apply link or email')).toHaveValue('https://acme.test/apply');
		expect(screen.getByLabelText('Description')).toHaveValue('Build things.');
		expect(screen.getByText('TypeScript')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Remove TypeScript' }));
		expect(screen.queryByText('TypeScript')).not.toBeInTheDocument();
		await userEvent.type(screen.getByLabelText('Add a nice-to-have'), 'Go{Enter}');
		expect(screen.getByText('Go')).toBeInTheDocument();
	});

	it('shows the extracted company website and omits it from the POST once cleared', async () => {
		const calls = mockRoutes({
			'POST /api/paste/job': () => read({ draft: { ...draft, website: 'https://acme.test' } }),
			'POST /api/jobs': () => json(201, { id: 9 }),
			'POST /api/jobs/9/fit': () => json(409, { error: 'no_profile' }),
		});
		mount();
		const site = await screen.findByLabelText('Company website');
		expect(site).toHaveValue('https://acme.test');
		await userEvent.clear(site);
		await userEvent.click(screen.getByRole('button', { name: 'Save job' }));
		await screen.findByTestId('where');
		expect(calls[1]?.body).not.toHaveProperty('website');
	});

	it('sends non-URL text as text once they press Read', async () => {
		const calls = mockRoutes({ 'POST /api/paste/job': () => read() });
		mount('We are hiring a Staff Engineer');
		expect(screen.getByRole('radio', { name: 'Job' })).toHaveAttribute('aria-checked', 'true');
		expect(calls).toEqual([]);
		await userEvent.click(screen.getByRole('button', { name: 'Read' }));
		await screen.findByLabelText('Title');
		expect(calls[0]?.body).toEqual({ text: 'We are hiring a Staff Engineer' });
	});

	it('pasting the Northwind message preselects Thread and reads it as a thread', async () => {
		const calls = mockRoutes({ 'POST /api/paste/thread': () => NORTHWIND_REVIEW });
		mount(northwind);
		expect(screen.getByRole('radio', { name: 'Thread' })).toHaveAttribute('aria-checked', 'true');
		expect(calls).toEqual([]);
		await userEvent.click(screen.getByRole('button', { name: 'Read' }));
		expect(await screen.findByDisplayValue('Jordan Lee')).toBeInTheDocument();
		expect(calls.map((c) => c.url)).toEqual(['/api/paste/thread']);
		expect(calls[0]?.body).toEqual({ text: northwind.trim() });
	});

	it('titles the dialog Paste a thread once it reads a thread', async () => {
		mockRoutes({ 'POST /api/paste/thread': () => NORTHWIND_REVIEW });
		mount(northwind);
		expect(screen.getByText('Add a job')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Read' }));
		await screen.findByDisplayValue('Jordan Lee');
		expect(screen.getByText('Paste a thread')).toBeInTheDocument();
		expect(screen.queryByText('Add a job')).toBeNull();
	});

	it('a link followed by words is text, not a link to read', () => {
		const calls = mockRoutes({});
		mount('https://acme.test/job is the one I mean');
		expect(calls).toEqual([]);
		expect(screen.getByLabelText('Job text')).toHaveValue(
			'https://acme.test/job is the one I mean',
		);
	});

	it('switched to Job, Read calls the job reader, not the thread one', async () => {
		const calls = mockRoutes({
			'POST /api/paste/job': () => read(),
			'POST /api/paste/thread': () => NORTHWIND_REVIEW,
		});
		mount(northwind);
		await userEvent.click(screen.getByRole('radio', { name: 'Job' }));
		await userEvent.click(screen.getByRole('button', { name: 'Read' }));
		await screen.findByLabelText('Title');
		expect(calls.map((c) => c.url)).toEqual(['/api/paste/job']);
	});

	it('asks for the text when the page could not be read, keeping the link', async () => {
		const calls = mockRoutes({
			'POST /api/paste/job': (body) =>
				(body as { text?: string }).text
					? read()
					: { needText: true, sourceUrl: 'https://acme.test/job' },
		});
		mount();
		expect(
			await screen.findByText("Couldn't read that page. Paste the job text instead"),
		).toBeInTheDocument();
		await userEvent.type(screen.getByRole('textbox'), 'Job text');
		await userEvent.click(screen.getByRole('button', { name: 'Read' }));
		await screen.findByLabelText('Title');
		expect(calls[1]?.body).toEqual({ url: 'https://acme.test/job', text: 'Job text' });
	});

	it('a matched job offers Update this job beside Open existing', async () => {
		mockRoutes({
			'POST /api/paste/job': () =>
				read({
					duplicates: [
						{
							id: 7,
							title: 'Staff Engineer',
							company: 'Acme',
							status: 'Applied',
							date: '2026-10-14',
						},
					],
				}),
		});
		mount();
		expect(
			await screen.findByText('Already in your pipeline: Applied 2026-10-14'),
		).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Open existing' })).toHaveAttribute(
			'href',
			'/pipeline?job=7',
		);
		expect(screen.getByRole('link', { name: 'Update this job' })).toHaveAttribute(
			'href',
			'/pipeline?job=7&update=1',
		);
	});

	it('Update this job hands over the link that was read', async () => {
		mockRoutes({
			'POST /api/paste/job': () =>
				read({
					duplicates: [
						{
							id: 7,
							title: 'Staff Engineer',
							company: 'Acme',
							status: 'Applied',
							date: '2026-10-14',
						},
					],
				}),
		});
		mount();
		await userEvent.click(await screen.findByRole('link', { name: 'Update this job' }));
		expect(screen.getByTestId('where')).toHaveTextContent('/pipeline?job=7&update=1');
		expect(JSON.parse(screen.getByTestId('state').textContent ?? 'null')).toEqual({
			update: { url: 'https://acme.test/job' },
		});
	});

	it('Update this job hands over the text typed after a link failed, not the link', async () => {
		mockRoutes({
			'POST /api/paste/job': (body) =>
				(body as { text?: string }).text
					? read({
							duplicates: [
								{
									id: 7,
									title: 'Staff Engineer',
									company: 'Acme',
									status: 'Applied',
									date: '2026-10-14',
								},
							],
						})
					: { needText: true, sourceUrl: 'https://acme.test/job' },
		});
		mount();
		await screen.findByText("Couldn't read that page. Paste the job text instead");
		await userEvent.type(screen.getByRole('textbox'), 'Job text');
		await userEvent.click(screen.getByRole('button', { name: 'Read' }));
		await userEvent.click(await screen.findByRole('link', { name: 'Update this job' }));
		expect(JSON.parse(screen.getByTestId('state').textContent ?? 'null')).toEqual({
			update: { text: 'Job text' },
		});
	});

	it('from a match: starts at the draft, then marks the match saved with the new job', async () => {
		const calls = mockRoutes({
			'POST /api/jobs': () => json(201, { id: 9 }),
			'POST /api/jobs/9/fit': () => json(200, {}),
			'POST /api/matches/4/saved': () => ({}),
		});
		render(
			<MemoryRouter>
				<PasteDialog
					open
					initial=""
					fromMatch={{ ...read(), matchId: 4 }}
					onOpenChange={() => {}}
				/>
				<Where />
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Save job' }));
		await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/pipeline?job=9'));
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'POST /api/jobs',
			'POST /api/matches/4/saved',
			'POST /api/jobs/9/fit',
		]);
		expect(calls[1]?.body).toEqual({ jobId: 9 });
	});

	it('from a match whose link they changed: says the match stays on Matches, then opens the job', async () => {
		const calls = mockRoutes({
			'POST /api/jobs': () => json(201, { id: 9 }),
			'POST /api/jobs/9/fit': () => json(200, {}),
			'POST /api/matches/4/saved': () => json(400, { error: 'bad_request' }),
		});
		const onSaved = vi.fn();
		render(
			<MemoryRouter>
				<PasteDialog
					open
					initial=""
					fromMatch={{ ...read(), matchId: 4 }}
					onSaved={onSaved}
					onOpenChange={() => {}}
				/>
				<Where />
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Save job' }));
		expect(
			await screen.findByText(
				'Saved the job. Its link no longer matches the match’s, so the match stays on Matches: dismiss it there.',
			),
		).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Save job' })).not.toBeInTheDocument();
		expect(onSaved).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('button', { name: 'Open the job' }));
		await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/pipeline?job=9'));
		expect(calls.filter((c) => c.url === '/api/jobs').length).toBe(1);
	});

	it('from a match whose page could not be read: asks for the text, keeping the link', async () => {
		const calls = mockRoutes({ 'POST /api/paste/job': () => read() });
		render(
			<MemoryRouter>
				<PasteDialog
					open
					initial=""
					fromMatch={{ needText: true, sourceUrl: 'https://acme.test/job', matchId: 4 }}
					onOpenChange={() => {}}
				/>
			</MemoryRouter>,
		);
		await userEvent.type(await screen.findByRole('textbox'), 'Job text');
		await userEvent.click(screen.getByRole('button', { name: 'Read' }));
		await screen.findByLabelText('Title');
		expect(calls[0]?.body).toEqual({ url: 'https://acme.test/job', text: 'Job text' });
	});

	it('saves the edited draft, scores fit, then opens the job', async () => {
		const calls = mockRoutes({
			'POST /api/paste/job': () => read(),
			'POST /api/jobs': () => json(201, { id: 9 }),
			'POST /api/jobs/9/fit': () => json(409, { error: 'no_profile' }),
		});
		mount();
		const title = await screen.findByLabelText('Title');
		await userEvent.clear(title);
		await userEvent.type(title, 'Principal Engineer');
		await userEvent.click(screen.getByRole('button', { name: 'Save job' }));
		await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/pipeline?job=9'));
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'POST /api/paste/job',
			'POST /api/jobs',
			'POST /api/jobs/9/fit',
		]);
		expect(calls[1]?.body).toMatchObject({
			title: 'Principal Engineer',
			company: 'Acme',
			salaryMin: 150000,
			mustHaves: ['TypeScript', 'Postgres'],
			niceToHaves: ['Rust'],
			sourceUrl: 'https://acme.test/job',
		});
	});

	it('names the provider whose key is missing', async () => {
		mockRoutes({
			'POST /api/paste/job': () => json(409, { error: 'ai_no_key', provider: 'openai' }),
		});
		render(
			<MemoryRouter>
				<PasteDialog open initial="https://acme.test/job" onOpenChange={vi.fn()} />
			</MemoryRouter>,
		);
		expect(await screen.findByText('Add your OpenAI key in Settings')).toBeInTheDocument();
	});

	it('with a bad key, says to check it with no "to read jobs" suffix', async () => {
		mockRoutes({
			'POST /api/paste/job': () => json(409, { error: 'ai_bad_key', provider: 'openai' }),
		});
		render(
			<MemoryRouter>
				<PasteDialog open initial="https://acme.test/job" onOpenChange={vi.fn()} />
			</MemoryRouter>,
		);
		const link = await screen.findByRole('link', { name: 'Check your OpenAI key in Settings' });
		expect(link.parentElement).toHaveTextContent(/^Check your OpenAI key in Settings\.?$/);
		expect(screen.queryByText(/to read jobs for you/)).toBeNull();
	});

	it('without a key, keeps "to read jobs for you"', async () => {
		mockRoutes({ 'POST /api/paste/job': () => json(409, { error: 'ai_no_key' }) });
		render(
			<MemoryRouter>
				<PasteDialog open initial="https://acme.test/job" onOpenChange={vi.fn()} />
			</MemoryRouter>,
		);
		const link = await screen.findByRole('link', { name: 'Add your Claude key in Settings' });
		expect(link.parentElement).toHaveTextContent(
			'Add your Claude key in Settings to read jobs for you.',
		);
	});

	it('without a key, points to Settings and offers adding by hand', async () => {
		mockRoutes({ 'POST /api/paste/job': () => json(409, { error: 'ai_no_key' }) });
		const onOpenChange = vi.fn();
		render(
			<MemoryRouter>
				<PasteDialog open initial="https://acme.test/job" onOpenChange={onOpenChange} />
				<Where />
			</MemoryRouter>,
		);
		expect(await screen.findByText('Add your Claude key in Settings')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Add it by hand' }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(screen.getByTestId('where')).toHaveTextContent('/pipeline?add=1');
	});
});

describe('save failures', () => {
	it('names the links only for a 400; otherwise a generic message', async () => {
		const reply = { code: 400 };
		mockRoutes({
			'POST /api/paste/job': () => read(),
			'POST /api/jobs': () =>
				json(reply.code, { error: reply.code === 400 ? 'bad_request' : 'unknown' }),
		});
		mount();
		await userEvent.click(await screen.findByRole('button', { name: 'Save job' }));
		expect(await screen.findByRole('alert')).toHaveTextContent('Check the links are full URLs');
		reply.code = 500;
		await userEvent.click(screen.getByRole('button', { name: 'Save job' }));
		expect(await screen.findByText("Couldn't save the job. Try again.")).toBeInTheDocument();
	});
});

describe('paste box', () => {
	it('Ctrl+K focuses the paste input', async () => {
		render(
			<MemoryRouter>
				<AskProvider>
					<PasteBox />
				</AskProvider>
			</MemoryRouter>,
		);
		const input = screen.getByPlaceholderText(/Paste a job link/);
		expect(input).not.toHaveFocus();
		await userEvent.keyboard('{Control>}k{/Control}');
		expect(input).toHaveFocus();
	});

	it('Enter opens the dialog with the value', async () => {
		const calls = mockRoutes({ 'POST /api/paste/job': () => read() });
		render(
			<MemoryRouter>
				<AskProvider>
					<PasteBox />
				</AskProvider>
			</MemoryRouter>,
		);
		await userEvent.type(
			screen.getByPlaceholderText(/Paste a job link/),
			'https://acme.test/job{Enter}',
		);
		await screen.findByLabelText('Title');
		expect(calls[0]?.body).toEqual({ url: 'https://acme.test/job' });
	});

	it('pasting a multi-line thread opens the dialog with its line breaks, as a thread', async () => {
		mockRoutes({});
		render(
			<MemoryRouter>
				<AskProvider>
					<PasteBox />
				</AskProvider>
			</MemoryRouter>,
		);
		await userEvent.click(screen.getByPlaceholderText(/Paste a job link/));
		await userEvent.paste('Hi Renée,\nWould you be open to a call?\nBest,\nJordan');
		expect(await screen.findByRole('radio', { name: 'Thread' })).toHaveAttribute(
			'aria-checked',
			'true',
		);
		expect(screen.getByLabelText('Thread text')).toHaveValue(
			'Hi Renée,\nWould you be open to a call?\nBest,\nJordan',
		);
	});

	it('after save, Tailor resume navigates with tailor=1', async () => {
		const calls = mockRoutes({
			'POST /api/paste/job': () => read(),
			'POST /api/jobs': () => json(201, { id: 9 }),
			'POST /api/jobs/9/fit': () => ({}),
		});
		mount();
		await screen.findByLabelText('Title');
		await userEvent.click(screen.getByRole('button', { name: 'Tailor resume' }));
		// The location output is there from the start: wait for the navigation, not the element.
		await waitFor(() =>
			expect(screen.getByTestId('where')).toHaveTextContent('/pipeline?job=9&tailor=1'),
		);
		expect(calls.map((c) => `${c.method} ${c.url}`)).toContain('POST /api/jobs');
	});
});
