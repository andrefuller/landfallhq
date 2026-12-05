import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_SETTINGS,
	type FactKind,
	type FactRow,
	type ImportItem,
	importApply,
} from '../../shared/api';
import { ImportJobProvider } from '../features/profile/import-job';
import { json, mockHoverNone, mockRoutes } from '../test-api';
import { Profile } from './Profile';

let nextId = 1;
const fact = (kind: FactKind, over: Partial<FactRow> = {}): FactRow => ({
	id: nextId++,
	onlyWhenRelevant: false,
	kind,
	parentId: null,
	source: 'manual',
	handMade: false,
	createdAt: 0,
	updatedAt: 0,
	company: null,
	title: null,
	text: null,
	startYear: null,
	startMonth: null,
	endYear: null,
	endMonth: null,
	isCurrent: null,
	groupLabel: null,
	location: null,
	base: false,
	basePosition: null,
	...over,
});

const role = fact('role', { company: 'Acme', title: 'Staff Engineer', startYear: 2020 });
const facts: FactRow[] = [
	role,
	fact('bullet', { parentId: role.id, text: 'Cut deploy time by half' }),
	fact('skill', { text: 'TypeScript' }),
	fact('education', { company: 'State U', title: 'BSc CS' }),
	fact('project', { title: 'Landfall', text: 'Job tracker' }),
	fact('summary', { text: 'Backend-leaning engineer' }),
	fact('headline', { text: 'Staff Engineer' }),
	fact('about', { text: 'I like small teams', source: 'about_me' }),
];

function renderPage() {
	render(
		<MemoryRouter>
			<ImportJobProvider>
				<Profile />
			</ImportJobProvider>
		</MemoryRouter>,
	);
}

const item = (over: Partial<ImportItem> & Pick<ImportItem, 'key' | 'status'>): ImportItem => ({
	parentKey: null,
	draft: { kind: 'skill', text: 'Go' },
	existing: null,
	conflicts: [],
	defaultChoice: 'incoming',
	...over,
});

const pdf = () => new File(['x'], 'resume.pdf', { type: 'application/pdf' });

describe('Profile', () => {
	it('groups facts into cards with actions named for each fact, and no source badges', async () => {
		mockRoutes({ 'GET /api/profile': () => ({ facts }) });
		renderPage();
		await screen.findByText('Cut deploy time by half');
		for (const h of ['About me', 'Experience', 'Skills', 'Education', 'Projects']) {
			expect(screen.getByRole('heading', { name: h })).toBeInTheDocument();
		}
		expect(screen.getByRole('heading', { name: 'Summary and headline' })).toBeInTheDocument();
		expect(screen.getByText('TypeScript')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'What About me is used for' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /About about/i })).toBeNull();
		expect(screen.queryByText(/resume_pdf|LinkedIn/)).toBeNull();
		// Every kind has a card, so there is nothing for the Add menu to offer.
		expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
	});

	it('names each fact on its actions', async () => {
		const r = fact('role', { company: 'Acme', title: 'Staff Engineer' });
		mockRoutes({
			'GET /api/profile': () => ({
				facts: [
					r,
					fact('bullet', { parentId: r.id, text: 'Cut deploy time by half' }),
					fact('education', { company: 'State U', title: 'BSc CS' }),
				],
			}),
		});
		renderPage();
		await screen.findByText('Cut deploy time by half');
		for (const name of [
			'Edit Cut deploy time by half',
			'Delete Cut deploy time by half',
			'Actions for Staff Engineer · Acme',
			'Edit BSc CS · State U',
		]) {
			expect(screen.getByRole('button', { name })).toBeInTheDocument();
		}
	});

	it('marks facts you edited with the edit dot', async () => {
		const r = fact('role', { company: 'Acme', title: 'Dev' });
		mockRoutes({
			'GET /api/profile': () => ({
				facts: [
					r,
					fact('bullet', { parentId: r.id, text: 'Mine', source: 'manual' }),
					fact('bullet', { parentId: r.id, text: 'Imported', source: 'resume_pdf' }),
				],
			}),
		});
		renderPage();
		const mine = (await screen.findByText('Mine')).closest('li') as HTMLElement;
		const imported = screen.getByText('Imported').closest('li') as HTMLElement;
		const dot = { name: "Your edit. Imports won't change it." };
		expect(within(mine).getByRole('button', dot)).toBeInTheDocument();
		expect(within(imported).queryByRole('button', dot)).toBeNull();
	});

	it("renders a role's company and dates once, for every width", async () => {
		const r = fact('role', { company: 'Acme', title: 'Dev', startYear: 2019, isCurrent: true });
		mockRoutes({ 'GET /api/profile': () => ({ facts: [r] }) });
		renderPage();
		expect(await screen.findAllByText('2019–present')).toHaveLength(1);
		expect(screen.getAllByText('Acme')).toHaveLength(1);
	});

	it("a dotted line divides a role's bullets, and stops at the On resume pill", async () => {
		const r = fact('role', { company: 'Acme', title: 'Dev', startYear: 2019 });
		mockRoutes({
			'GET /api/profile': () => ({
				facts: [
					r,
					fact('bullet', { parentId: r.id, text: 'Shipped the thing' }),
					fact('bullet', { parentId: r.id, text: 'Fixed the other thing', base: true }),
				],
			}),
		});
		renderPage();
		const list = await screen.findByRole('list', { name: /^Bullets under/ });
		const [first, second] = within(list)
			.getAllByRole('listitem')
			.map((li) => li.querySelector('[data-bullet-text]') as HTMLElement);
		expect(first).not.toHaveClass('border-t');
		expect(second).toHaveClass('border-t', 'border-dotted', 'border-muted-foreground/40');
		expect(within(second as HTMLElement).getByText('On resume')).toBeInTheDocument();
		// The row's own actions sit after the line, not under it.
		const edit = within(list).getByRole('button', { name: 'Edit Fixed the other thing' });
		expect(second).not.toContainElement(edit);
	});

	it('the fact dialog has no Kind select: every Add names its kind', async () => {
		mockRoutes({ 'GET /api/profile': () => ({ facts }) });
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Add skill' }));
		expect(await screen.findByRole('dialog', { name: 'Add skill' })).toBeInTheDocument();
		expect(screen.queryByLabelText('Kind')).toBeNull();
	});

	it('About me is read-only until Edit, then saves with PUT and returns to text', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts }),
			'PUT /api/profile/about': () => ({
				facts: [...facts.filter((f) => f.kind !== 'about'), { ...facts[7], text: 'Hello' }],
			}),
		});
		renderPage();
		expect(await screen.findByText('I like small teams')).toBeInTheDocument();
		expect(screen.queryByRole('textbox', { name: 'About me' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Edit About me' }));
		const box = screen.getByRole('textbox', { name: 'About me' });
		expect(box).toHaveValue('I like small teams');
		await userEvent.clear(box);
		await userEvent.type(box, 'Hello');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PUT',
				url: '/api/profile/about',
				body: { text: 'Hello' },
			}),
		);
		expect(await screen.findByText('Hello')).toBeInTheDocument();
		expect(screen.queryByRole('textbox', { name: 'About me' })).toBeNull();
	});

	it('About me Cancel drops the edit', async () => {
		mockRoutes({ 'GET /api/profile': () => ({ facts }) });
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Edit About me' }));
		await userEvent.type(screen.getByRole('textbox', { name: 'About me' }), ' more');
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(screen.getByText('I like small teams')).toBeInTheDocument();
	});

	it('another save while About me is open keeps the typed text', async () => {
		mockRoutes({
			'GET /api/profile': () => ({ facts }),
			'POST /api/profile/facts': () => json(201, facts[2]),
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Edit About me' }));
		await userEvent.type(screen.getByRole('textbox', { name: 'About me' }), ' more');
		await userEvent.click(screen.getByRole('button', { name: 'Add skill' }));
		const dialog = await screen.findByRole('dialog', { name: 'Add skill' });
		await userEvent.type(within(dialog).getByLabelText('Text'), 'Rust');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(screen.getByRole('textbox', { name: 'About me' })).toHaveValue(
			'I like small teams more',
		);
	});

	it('a double-clicked fact Save adds the fact once', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts }),
			'POST /api/profile/facts': async () => {
				await held;
				return json(201, facts[2]);
			},
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Add skill' }));
		await userEvent.type(screen.getByLabelText('Text'), 'Rust');
		const save = within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' });
		fireEvent.click(save);
		fireEvent.click(save);
		release();
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(calls.filter((c) => c.url === '/api/profile/facts')).toHaveLength(1);
	});

	it('the Add menu offers only kinds whose card is hidden', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [role, facts[1] as FactRow, facts[2] as FactRow] }),
			'POST /api/profile/facts': () => json(201, facts[4]),
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
		expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
			'Project',
			'Summary',
			'Headline',
		]);
		await userEvent.click(screen.getByRole('menuitem', { name: 'Project' }));
		expect(await screen.findByRole('dialog', { name: 'Add project' })).toBeInTheDocument();
		expect(screen.queryByLabelText('Kind')).toBeNull();
		await userEvent.type(screen.getByLabelText('Title'), 'Landfall');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'POST',
				url: '/api/profile/facts',
				body: { draft: { kind: 'project', title: 'Landfall' } },
			}),
		);
	});

	it('adds a skill from the Skills card', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts }),
			'POST /api/profile/facts': () => json(201, facts[2]),
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Add skill' }));
		await userEvent.type(screen.getByLabelText('Text'), 'Rust');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'POST',
				url: '/api/profile/facts',
				body: { draft: { kind: 'skill', text: 'Rust' } },
			}),
		);
	});

	it('empty profile: Experience card holds the import prompt; Skills and Education cards are hidden', async () => {
		mockRoutes({ 'GET /api/profile': () => ({ facts: [] }) });
		renderPage();
		expect(
			await screen.findByText(/Import your resume PDF, your LinkedIn export, or both/),
		).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Experience' })).toBeInTheDocument();
		expect(screen.queryByRole('heading', { name: 'Skills' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'Education' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Add' }));
		expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
			'Skill',
			'Education',
			'Project',
			'Summary',
			'Headline',
		]);
	});

	it('Summary and headline has its own Add menu, so a second one can be added', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts }),
			'POST /api/profile/facts': () => json(201, facts[6]),
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Add summary or headline' }));
		expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
			'Summary',
			'Headline',
		]);
		await userEvent.click(screen.getByRole('menuitem', { name: 'Headline' }));
		expect(await screen.findByRole('dialog', { name: 'Add headline' })).toBeInTheDocument();
		await userEvent.type(screen.getByLabelText('Text'), 'Builder');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'POST',
				url: '/api/profile/facts',
				body: { draft: { kind: 'headline', text: 'Builder' } },
			}),
		);
	});

	it('keeps Import and Add in the header when the profile fails to load', async () => {
		mockRoutes({ 'GET /api/profile': () => json(500, { error: 'boom' }) });
		renderPage();
		expect(await screen.findByText(/Couldn't load your profile/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Import' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
		expect(screen.getByLabelText('Import resume PDF file')).toBeInTheDocument();
	});

	it('a failed load offers Try again, which loads the profile', async () => {
		let fail = true;
		mockRoutes({ 'GET /api/profile': () => (fail ? json(500, { error: 'boom' }) : { facts }) });
		renderPage();
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your profile.");
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('Cut deploy time by half')).toBeInTheDocument();
		expect(screen.queryByText(/Couldn't load your profile/)).toBeNull();
	});

	it('shows Loading… until the profile arrives', async () => {
		mockRoutes({ 'GET /api/profile': () => ({ facts }) });
		renderPage();
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		await screen.findByText('Cut deploy time by half');
		expect(screen.queryByText('Loading…')).toBeNull();
	});

	it('the Import menu clicks the hidden file inputs', async () => {
		mockRoutes({ 'GET /api/profile': () => ({ facts }) });
		renderPage();
		const input = await screen.findByLabelText('Import LinkedIn export file');
		const click = vi.spyOn(input as HTMLInputElement, 'click');
		await userEvent.click(screen.getByRole('button', { name: 'Import' }));
		expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
			'Resume PDF',
			'LinkedIn export',
		]);
		await userEvent.click(screen.getByRole('menuitem', { name: 'LinkedIn export' }));
		expect(click).toHaveBeenCalled();
	});

	it('touch: the Import sheet clicks the hidden file input inside the tap', async () => {
		mockHoverNone();
		mockRoutes({ 'GET /api/profile': () => ({ facts }) });
		renderPage();
		const input = await screen.findByLabelText('Import resume PDF file');
		const click = vi.spyOn(input as HTMLInputElement, 'click');
		await userEvent.click(screen.getByRole('button', { name: 'Import' }));
		const sheet = await screen.findByRole('dialog', { name: 'Import' });
		// fireEvent, not userEvent: nothing may wait between the tap and the picker.
		fireEvent.click(within(sheet).getByRole('button', { name: 'Resume PDF' }));
		expect(click).toHaveBeenCalledOnce();
	});

	it('names the provider whose key was rejected', async () => {
		mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () =>
				json(409, { error: 'ai_bad_key', provider: 'openrouter' }),
		});
		renderPage();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		expect(await screen.findByText('Check your OpenRouter key in Settings')).toHaveAttribute(
			'href',
			'/settings/ai',
		);
	});

	it('empty profile offers both imports; no key only fails the resume', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () => json(409, { error: 'ai_no_key' }),
			'POST /api/profile/import/linkedin': () => ({
				source: 'linkedin_export',
				items: [item({ key: 'k1', status: 'new' })],
			}),
		});
		renderPage();
		expect(
			await screen.findByText(/Import your resume PDF, your LinkedIn export, or both/),
		).toBeInTheDocument();
		await userEvent.upload(screen.getByLabelText('Import resume PDF file'), pdf());
		expect(await screen.findByText(/Add your Claude key in Settings/)).toBeInTheDocument();
		expect(screen.getByRole('link', { name: /Settings/ })).toHaveAttribute('href', '/settings/ai');
		await userEvent.upload(
			screen.getByLabelText('Import LinkedIn export file'),
			new File(['x'], 'li.zip'),
		);
		expect(await screen.findByRole('heading', { name: 'New' })).toBeInTheDocument();
		expect(calls.map((c) => c.url)).toEqual([
			'/api/profile/import/resume',
			'/api/profile/import/linkedin',
		]);
	});

	it('shows a banner with a progress bar and disables Import while the resume is read', async () => {
		let finish: (r: Response) => void = () => {};
		mockRoutes({
			'GET /api/profile': () => ({ facts }),
			'POST /api/profile/import/resume': () =>
				new Promise<Response>((r) => {
					finish = r;
				}),
		});
		renderPage();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		expect(await screen.findByRole('status')).toHaveTextContent('Reading resume.pdf…');
		expect(screen.getByRole('progressbar', { name: 'Importing resume.pdf' })).toBeInTheDocument();
		expect(screen.getByText('0 s')).toBeInTheDocument();
		expect(screen.getByText(/The AI is reading it/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
		finish(json(413, { error: 'too_large' }));
		expect(await screen.findByText('That file is over 10 MB.')).toBeInTheDocument();
		expect(screen.queryByRole('progressbar')).toBeNull();
		expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
	});

	it('shows file errors', async () => {
		mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () => json(413, { error: 'too_large' }),
		});
		renderPage();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		expect(await screen.findByText('That file is over 10 MB.')).toBeInTheDocument();
	});

	it('reviews a PDF import and applies every non-same item with its choice', async () => {
		const existingRole = fact('role', { company: 'Acme', title: 'Engineer' });
		const sameRole = item({
			key: 'r1',
			status: 'same',
			draft: { kind: 'role', company: 'Beta', title: 'Dev' },
			existing: fact('role', { company: 'Beta', title: 'Dev' }),
		});
		const items: ImportItem[] = [
			item({ key: 'n1', status: 'new', draft: { kind: 'skill', text: 'Go' } }),
			item({ key: 'n2', status: 'new', draft: { kind: 'skill', text: 'Zig' } }),
			item({
				key: 'c1',
				status: 'conflict',
				draft: { kind: 'role', company: 'Acme', title: 'Staff Engineer' },
				existing: existingRole,
				conflicts: ['title'],
				defaultChoice: 'existing',
			}),
			item({
				key: 'k1',
				status: 'kept',
				draft: { kind: 'skill', text: 'Old' },
				existing: fact('skill', { text: 'Old edited' }),
				defaultChoice: 'existing',
			}),
			sameRole,
			item({
				key: 'b1',
				status: 'new',
				parentKey: 'r1',
				draft: { kind: 'bullet', text: 'Shipped it' },
			}),
		];
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () => ({ source: 'resume_pdf', items }),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		const upload = await screen.findByRole('heading', { name: 'New' });
		expect(upload).toBeInTheDocument();
		expect(screen.getByText('resume.pdf')).toBeInTheDocument();
		expect(calls[0]?.body).toBeInstanceOf(FormData);
		expect(screen.getByRole('heading', { name: 'Changed' })).toBeInTheDocument();
		const notChanging = screen.getByRole('heading', { name: 'Not changing' })
			.parentElement as HTMLElement;
		expect(within(notChanging).getByText('1 kept')).toBeInTheDocument();
		expect(within(notChanging).getByText('1 already in your profile')).toBeInTheDocument();
		// The kept fold's ⓘ sits beside its summary, not inside it: tapping it doesn't toggle the fold.
		const keptTip = within(notChanging).getByRole('button', { name: 'About kept facts' });
		expect(keptTip.closest('summary')).toBeNull();
		const keptFold = within(notChanging)
			.getByText('1 kept')
			.closest('details') as HTMLDetailsElement;
		await userEvent.click(keptTip);
		expect(keptFold.open).toBe(false);
		// Conflict shows both values, segmented control pre-set to defaultChoice.
		expect(screen.getByText('Engineer').closest('del')).not.toBeNull();
		expect(screen.getByText('Staff Engineer').closest('ins')).not.toBeNull();
		const choice = screen.getByRole('radiogroup', { name: 'Choice for Engineer · Acme' });
		expect(within(choice).getByRole('radio', { name: 'Keep mine' })).toBeChecked();

		await userEvent.click(screen.getByRole('checkbox', { name: /Zig/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
		await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
		const body = calls.at(-1)?.body as { source: string; items: Record<string, unknown>[] };
		expect(body.source).toBe('resume_pdf');
		const by = Object.fromEntries(body.items.map((i) => [i.key, i]));
		expect(by.n1).toMatchObject({ choice: 'incoming', existingId: null });
		expect(by.n2).toBeUndefined();
		expect(by.c1).toMatchObject({ choice: 'existing', existingId: existingRole.id });
		expect(by.k1).toMatchObject({ choice: 'existing' });
		// Same role is posted only because its bullet is.
		expect(by.r1).toMatchObject({ choice: 'existing', existingId: sameRole.existing?.id });
		expect(by.b1).toMatchObject({ choice: 'incoming', parentKey: 'r1' });
	});

	it('a resume import posts same items too, in review order', async () => {
		const items: ImportItem[] = [
			item({
				key: 'r1',
				status: 'same',
				draft: { kind: 'role', company: 'Beta' },
				existing: fact('role', { company: 'Beta' }),
			}),
			item({ key: 'n1', status: 'new' }),
		];
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () => ({ source: 'resume_pdf', items }),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
		await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
		const body = calls.at(-1)?.body as { items: { key: string }[] };
		expect(body.items.map((i) => i.key)).toEqual(['r1', 'n1']);
	});

	it('accept posts companies without nulls, and the apply schema accepts them', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () => ({
				source: 'resume_pdf',
				items: [item({ key: 'n1', status: 'new' })],
				companies: [
					{ name: 'Acme', location: null, positioning: null, existing: null },
					{ name: 'Beta', location: 'Remote', positioning: null, existing: null },
				],
			}),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
		await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
		const body = calls.at(-1)?.body;
		expect(importApply.safeParse(body).success).toBe(true);
		expect((body as { companies: unknown }).companies).toEqual([
			{ name: 'Acme' },
			{ name: 'Beta', location: 'Remote' },
		]);
	});

	it('the Company details group lists each company, ticked; unticking one leaves it out', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () => ({
				source: 'resume_pdf',
				items: [item({ key: 'n1', status: 'new' })],
				companies: [
					{ name: 'Acme', location: 'NYC', positioning: 'Ads', existing: null },
					{ name: 'Beta', location: 'Remote', positioning: null, existing: null },
				],
			}),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
		const group = (await screen.findByRole('heading', { name: 'Company details' })).closest(
			'section',
		) as HTMLElement;
		expect(within(group).getByText('NYC')).toBeInTheDocument();
		expect(within(group).getByText('Ads')).toBeInTheDocument();
		const acme = within(group).getByRole('checkbox', { name: /Acme/ });
		expect(acme).toBeChecked();
		expect(within(group).getByRole('checkbox', { name: /Beta/ })).toBeChecked();
		await userEvent.click(acme);
		await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
		await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
		const body = calls.at(-1)?.body as { companies: unknown } | undefined;
		expect(body?.companies).toEqual([{ name: 'Beta', location: 'Remote' }]);
	});

	it('contact details from the resume are offered unticked and sent only when ticked', async () => {
		const contact = { email: 'ada@example.com', websiteUrl: 'https://example.com' };
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [] }),
			'POST /api/profile/import/resume': () => ({
				source: 'resume_pdf',
				items: [item({ key: 'n1', status: 'new' })],
				companies: [],
				contact,
			}),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		const run = async (tick: boolean) => {
			await userEvent.upload(await screen.findByLabelText('Import resume PDF file'), pdf());
			const section = (
				await screen.findByRole('heading', { name: 'Contact details from the resume' })
			).closest('section') as HTMLElement;
			expect(within(section).getByText('ada@example.com')).toBeInTheDocument();
			const box = within(section).getByRole('checkbox', { name: /Fill in empty contact details/ });
			expect(box).not.toBeChecked();
			if (tick) await userEvent.click(box);
			await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
			await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
			const body = calls.at(-1)?.body;
			expect(importApply.safeParse(body).success).toBe(true);
			return body as { contact?: unknown };
		};
		expect((await run(false)).contact).toBeUndefined();
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull());
		expect((await run(true)).contact).toEqual(contact);
	});

	it('a role can be set to show on resumes only when relevant', async () => {
		let r = fact('role', { company: 'Transmedia', title: 'Developer', base: true });
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [r] }),
			[`PATCH /api/profile/facts/${r.id}`]: () => {
				r = { ...r, onlyWhenRelevant: true };
				return r;
			},
		});
		renderPage();
		expect(await screen.findByText('On resume')).toBeInTheDocument();
		await userEvent.click(
			screen.getByRole('button', { name: 'Actions for Developer · Transmedia' }),
		);
		await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
		expect(screen.getByRole('radio', { name: 'Always' })).toBeChecked();
		await userEvent.click(screen.getByRole('radio', { name: 'Only when relevant' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(
				(calls.find((c) => c.method === 'PATCH')?.body as { draft: { onlyWhenRelevant?: boolean } })
					?.draft.onlyWhenRelevant,
			).toBe(true),
		);
		expect(await screen.findByText('When relevant')).toBeInTheDocument();
	});

	it('Use on resumes makes another summary the base one; then it has no such item', async () => {
		mockHoverNone();
		let facts = [
			fact('summary', { text: 'Staff engineer with 16+ years.', base: true }),
			fact('summary', { text: 'Product-focused engineer with 20+ years.' }),
		];
		const [inUse, other] = facts as [FactRow, FactRow];
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts }),
			[`POST /api/profile/facts/${other.id}/use-on-resumes`]: () => {
				facts = [
					{ ...inUse, base: false },
					{ ...other, base: true },
				];
				return facts[1];
			},
		});
		renderPage();
		const menuOf = async (text: string) =>
			userEvent.click(await screen.findByRole('button', { name: `Actions for ${text}` }));
		await menuOf('Product-focused engineer with 20+ years.');
		await userEvent.click(screen.getByRole('button', { name: 'Use on resumes' }));
		await waitFor(() =>
			expect(calls.some((c) => c.url === `/api/profile/facts/${other.id}/use-on-resumes`)).toBe(
				true,
			),
		);
		const row = (await screen.findByText('Product-focused engineer with 20+ years.')).closest(
			'div',
		);
		await waitFor(() =>
			expect(within(row as HTMLElement).getByText('On resume')).toBeInTheDocument(),
		);
		// Now the one in use: no such item.
		await menuOf('Product-focused engineer with 20+ years.');
		expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Use on resumes' })).toBeNull();
	});

	it('editing keeps months and field of study (PATCH is a full replace)', async () => {
		const r = fact('role', {
			company: 'Acme',
			title: 'Dev',
			startYear: 2020,
			startMonth: 6,
			endYear: 2022,
			endMonth: 3,
		});
		const edu = fact('education', { company: 'State U', title: 'BSc', text: 'Physics' });
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [r, edu] }),
			[`PATCH /api/profile/facts/${r.id}`]: () => r,
			[`PATCH /api/profile/facts/${edu.id}`]: () => edu,
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for Dev · Acme' }));
		await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
		const title = screen.getByLabelText('Title');
		await userEvent.clear(title);
		await userEvent.type(title, 'Lead');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: `/api/profile/facts/${r.id}`,
				body: {
					draft: {
						kind: 'role',
						company: 'Acme',
						title: 'Lead',
						startYear: 2020,
						startMonth: 6,
						endYear: 2022,
						endMonth: 3,
						onlyWhenRelevant: false,
					},
				},
			}),
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Edit BSc · State U' }));
		expect(screen.getByLabelText('Field of study')).toHaveValue('Physics');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls.at(-1)?.body).toEqual({
				draft: { kind: 'education', company: 'State U', title: 'BSc', text: 'Physics' },
			}),
		);
	});

	it("a skill's Group and an education entry's Location reach the PATCH body", async () => {
		const skill = fact('skill', { text: 'Go', groupLabel: 'Languages' });
		const edu = fact('education', { company: 'State U', title: 'BSc', location: 'Albany, NY' });
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [skill, edu] }),
			[`PATCH /api/profile/facts/${skill.id}`]: () => skill,
			[`PATCH /api/profile/facts/${edu.id}`]: () => edu,
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for Go' }));
		await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
		const group = screen.getByLabelText('Group');
		expect(group).toHaveValue('Languages');
		await userEvent.clear(group);
		await userEvent.type(group, 'Systems');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls.at(-1)?.body).toEqual({
				draft: { kind: 'skill', text: 'Go', groupLabel: 'Systems' },
			}),
		);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await userEvent.click(screen.getByRole('button', { name: 'Edit BSc · State U' }));
		const where = screen.getByLabelText('Location');
		expect(where).toHaveValue('Albany, NY');
		await userEvent.clear(where);
		await userEvent.type(where, 'Remote');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls.at(-1)?.body).toEqual({
				draft: { kind: 'education', company: 'State U', title: 'BSc', location: 'Remote' },
			}),
		);
	});

	it('moves a bullet to another role from the profile page', async () => {
		const a = fact('role', { company: 'Acme', title: 'Dev' });
		const b = fact('role', { company: 'Beta', title: 'Lead' });
		const bullet = fact('bullet', { parentId: a.id, text: 'Did a thing' });
		let moved = false;
		const calls = mockRoutes({
			'GET /api/profile': () => ({
				facts: [a, b, { ...bullet, parentId: moved ? b.id : a.id }],
			}),
			[`PATCH /api/profile/facts/${bullet.id}`]: () => {
				moved = true;
				return { ...bullet, parentId: b.id };
			},
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Move Did a thing' }));
		await userEvent.click(screen.getByRole('menuitemradio', { name: /Lead · Beta/ }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: `/api/profile/facts/${bullet.id}`,
				body: { draft: { kind: 'bullet', text: 'Did a thing' }, parentId: b.id },
			}),
		);
		const under = (role: string) => screen.getByRole('list', { name: `Bullets under ${role}` });
		await waitFor(() =>
			expect(within(under('Lead · Beta')).getByText('Did a thing')).toBeVisible(),
		);
		expect(within(under('Dev · Acme')).queryByText('Did a thing')).toBeNull();
		// The Move menu now checks the new role.
		await userEvent.click(screen.getByRole('button', { name: 'Move Did a thing' }));
		expect(screen.getByRole('menuitemradio', { name: /Lead · Beta/ })).toHaveAttribute(
			'aria-checked',
			'true',
		);
		expect(screen.getByRole('menuitemradio', { name: /Dev · Acme/ })).toHaveAttribute(
			'aria-checked',
			'false',
		);
	});

	it('review: bullet role picker lists import and existing roles and posts the pick', async () => {
		const existing = fact('role', { company: 'Acme', title: 'Engineer' });
		const items: ImportItem[] = [
			item({ key: 'r1', status: 'new', draft: { kind: 'role', company: 'Beta', title: 'Dev' } }),
			item({
				key: 'b1',
				status: 'new',
				parentKey: 'r1',
				draft: { kind: 'bullet', text: 'One' },
			}),
			item({
				key: 'b2',
				status: 'new',
				parentKey: 'r1',
				draft: { kind: 'bullet', text: 'Two' },
			}),
		];
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [existing] }),
			'POST /api/profile/import/resume': () => ({ source: 'resume_pdf', items }),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		await screen.findByRole('button', { name: 'Actions for Engineer · Acme' });
		await userEvent.upload(screen.getByLabelText('Import resume PDF file'), pdf());
		await userEvent.click(await screen.findByRole('button', { name: 'Move One' }));
		const options = screen.getAllByRole('menuitemradio');
		expect(options.map((o) => o.textContent)).toEqual(['Dev · Beta (new)', 'Engineer · Acme']);
		expect(options.map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false']);
		await userEvent.click(screen.getByRole('menuitemradio', { name: 'Engineer · Acme' }));
		await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
		await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
		const body = calls.at(-1)?.body as { items: Record<string, unknown>[] };
		const by = Object.fromEntries(body.items.map((i) => [i.key, i]));
		expect(by.b1).toMatchObject({ parentId: existing.id, parentKey: null });
		expect(by.b2).toMatchObject({ parentKey: 'r1' });
		expect(by.b2).not.toHaveProperty('parentId');
	});

	it('review: a bullet moved under an existing role posts without the import role row', async () => {
		const existing = fact('role', { company: 'Acme', title: 'Engineer' });
		const items: ImportItem[] = [
			item({ key: 'r1', status: 'new', draft: { kind: 'role', company: 'Beta', title: 'Dev' } }),
			item({ key: 'b1', status: 'new', parentKey: 'r1', draft: { kind: 'bullet', text: 'One' } }),
		];
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [existing] }),
			'POST /api/profile/import/resume': () => ({ source: 'resume_pdf', items }),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		await screen.findByRole('button', { name: 'Actions for Engineer · Acme' });
		await userEvent.upload(screen.getByLabelText('Import resume PDF file'), pdf());
		await userEvent.click(await screen.findByRole('button', { name: 'Move One' }));
		await userEvent.click(screen.getByRole('menuitemradio', { name: 'Engineer · Acme' }));
		await userEvent.click(screen.getByRole('checkbox', { name: /Dev · Beta/ }));
		await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
		await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
		const body = calls.at(-1)?.body as { items: Record<string, unknown>[] };
		expect(body.items.find((i) => i.key === 'b1')).toMatchObject({
			choice: 'incoming',
			parentId: existing.id,
		});
		expect(body.items.find((i) => i.key === 'r1')).toBeUndefined();
	});

	it('touch: moves a bullet through the ⋯ bottom sheet', async () => {
		mockHoverNone();
		const a = fact('role', { company: 'Acme', title: 'Dev' });
		const b = fact('role', { company: 'Beta', title: 'Lead' });
		const bullet = fact('bullet', { parentId: a.id, text: 'Did a thing' });
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [a, b, bullet] }),
			[`PATCH /api/profile/facts/${bullet.id}`]: () => bullet,
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for Did a thing' }));
		await userEvent.click(await screen.findByRole('button', { name: /Lead · Beta/ }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: `/api/profile/facts/${bullet.id}`,
				body: { draft: { kind: 'bullet', text: 'Did a thing' }, parentId: b.id },
			}),
		);
	});

	it('touch: Edit from the ⋯ sheet opens the Edit fact dialog and it stays open', async () => {
		mockHoverNone();
		mockRoutes({ 'GET /api/profile': () => ({ facts }) });
		renderPage();
		await userEvent.click(
			await screen.findByRole('button', { name: 'Actions for Cut deploy time by half' }),
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
		expect(await screen.findByRole('dialog', { name: 'Edit fact' })).toBeInTheDocument();
		// The closing sheet unmounts and returns focus; the dialog must outlive both.
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull());
		await waitFor(() => expect(screen.getByLabelText('Text')).toHaveFocus());
		expect(screen.getByRole('dialog', { name: 'Edit fact' })).toBeInTheDocument();
		expect(screen.getByLabelText('Text')).toHaveValue('Cut deploy time by half');
	});
});

describe('Import review', () => {
	// Profile has "Staff Engineer · Acme"; the import adds a new role "EM · Beta" with two bullets
	// and one bullet for the profile role, plus one change.
	const items = (): ImportItem[] => [
		item({
			key: 'rA',
			status: 'same',
			draft: { kind: 'role', company: 'Acme', title: 'Staff Engineer' },
			existing: role,
		}),
		item({ key: 'bA', status: 'new', parentKey: 'rA', draft: { kind: 'bullet', text: 'Zero' } }),
		item({ key: 'rB', status: 'new', draft: { kind: 'role', company: 'Beta', title: 'EM' } }),
		item({ key: 'b1', status: 'new', parentKey: 'rB', draft: { kind: 'bullet', text: 'One' } }),
		item({ key: 'b2', status: 'new', parentKey: 'rB', draft: { kind: 'bullet', text: 'Two' } }),
		item({
			key: 'c1',
			status: 'conflict',
			draft: { kind: 'headline', text: 'New headline' },
			existing: fact('headline', { text: 'Old headline' }),
			conflicts: ['text'],
			defaultChoice: 'existing',
		}),
	];
	async function open(list = items()) {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts: [role] }),
			'POST /api/profile/import/resume': () => ({ source: 'resume_pdf', items: list }),
			'POST /api/profile/import/apply': () => ({ facts }),
		});
		renderPage();
		await screen.findByRole('button', { name: 'Actions for Staff Engineer · Acme' });
		await userEvent.upload(screen.getByLabelText('Import resume PDF file'), pdf());
		await screen.findByRole('heading', { name: 'New' });
		return calls;
	}
	// A role group's name ends with its tag ("New role", "In your profile").
	const group = (name: string) =>
		screen.getByRole('group', {
			name: (n) => n === name || n === `${name} New role` || n === `${name} In your profile`,
		});
	const posted = async (calls: ReturnType<typeof mockRoutes>) => {
		await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
		await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/profile/import/apply'));
		const body = calls.at(-1)?.body as { items: Record<string, unknown>[] };
		return Object.fromEntries(body.items.map((i) => [i.key, i]));
	};

	it('shows count chips and groups new bullets by role with a tag', async () => {
		await open();
		expect(screen.getByRole('button', { name: '4 new' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: '1 changed' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: '1 unchanged' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /kept$/ })).toBeNull();
		const acme = group('Staff Engineer · Acme');
		expect(within(acme).getByText('In your profile')).toBeInTheDocument();
		expect(within(acme).getByRole('checkbox', { name: 'Zero' })).toBeInTheDocument();
		const beta = group('EM · Beta');
		expect(within(beta).getByText('New role')).toBeInTheDocument();
		expect(within(beta).getByRole('checkbox', { name: 'One' })).toBeInTheDocument();
		expect(within(beta).getByRole('checkbox', { name: 'Two' })).toBeInTheDocument();
	});

	it('a group checkbox ticks every bullet and shows the mixed state', async () => {
		await open();
		const cb = within(group('EM · Beta')).getByRole('checkbox', { name: 'EM · Beta New role' });
		expect(cb).toBeChecked();
		await userEvent.click(screen.getByRole('checkbox', { name: 'One' }));
		expect((cb as HTMLInputElement).indeterminate).toBe(true);
		await userEvent.click(cb);
		expect(cb).toBeChecked();
		expect((cb as HTMLInputElement).indeterminate).toBe(false);
		expect(screen.getByRole('checkbox', { name: 'One' })).toBeChecked();
		await userEvent.click(cb);
		expect(cb).not.toBeChecked();
		expect(screen.getByRole('checkbox', { name: 'One' })).not.toBeChecked();
		expect(screen.getByRole('checkbox', { name: 'Two' })).not.toBeChecked();
	});

	it('unticking a new role skips it and its bullets', async () => {
		const calls = await open();
		await userEvent.click(screen.getByRole('checkbox', { name: 'EM · Beta New role' }));
		const by = await posted(calls);
		expect(by.rB).toBeUndefined();
		expect(by.b1).toBeUndefined();
		expect(by.b2).toBeUndefined();
		expect(by.bA).toMatchObject({ choice: 'incoming' });
	});

	it('ticking a bullet under an unticked new role ticks the role again', async () => {
		const calls = await open();
		await userEvent.click(screen.getByRole('checkbox', { name: 'EM · Beta New role' }));
		await userEvent.click(screen.getByRole('checkbox', { name: 'Two' }));
		const by = await posted(calls);
		expect(by.rB).toMatchObject({ choice: 'incoming' });
		expect(by.b1).toBeUndefined();
		expect(by.b2).toMatchObject({ choice: 'incoming', parentKey: 'rB' });
	});

	it("a role group's checkbox and group are named with their tag, so twin labels differ", async () => {
		await open();
		expect(screen.getByRole('checkbox', { name: 'EM · Beta New role' })).toBeInTheDocument();
		expect(
			screen.getByRole('checkbox', { name: 'Staff Engineer · Acme In your profile' }),
		).toBeInTheDocument();
		expect(screen.getByRole('group', { name: 'EM · Beta New role' })).toBeInTheDocument();
	});

	it('Close follows the title in the DOM, and the sheet opens with focus on it', async () => {
		await open();
		const sheet = screen.getByRole('dialog', { name: 'Review import' });
		const close = within(sheet).getByRole('button', { name: 'Close' });
		const title = within(sheet).getByRole('heading', { name: 'Review import' });
		expect(title.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		await waitFor(() => expect(close).toHaveFocus());
		expect(screen.queryByRole('tooltip')).toBeNull();
	});

	it('a group stays in place when its last bullet moves out', async () => {
		await open();
		const before = screen.getAllByRole('group').map((g) => g.getAttribute('aria-labelledby'));
		await userEvent.click(screen.getByRole('button', { name: 'Move Zero' }));
		await userEvent.click(screen.getByRole('menuitemradio', { name: 'EM · Beta (new)' }));
		expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-labelledby'))).toEqual(
			before,
		);
		const acme = group('Staff Engineer · Acme');
		expect(within(acme).queryByRole('checkbox', { name: 'Zero' })).toBeNull();
		expect(within(acme).getByRole('checkbox', { name: /Staff Engineer/ })).toBeDisabled();
	});

	it('unticking every bullet of a new role unticks the role too', async () => {
		const calls = await open();
		await userEvent.click(screen.getByRole('checkbox', { name: 'One' }));
		await userEvent.click(screen.getByRole('checkbox', { name: 'Two' }));
		const cb = screen.getByRole('checkbox', { name: 'EM · Beta New role' });
		expect(cb).not.toBeChecked();
		expect((cb as HTMLInputElement).indeterminate).toBe(false);
		const by = await posted(calls);
		expect(by.rB).toBeUndefined();
	});

	it('moving a ticked bullet into an unticked new role ticks that role again', async () => {
		const calls = await open();
		await userEvent.click(screen.getByRole('checkbox', { name: 'EM · Beta New role' }));
		expect(screen.getByRole('checkbox', { name: 'Zero' })).toBeChecked();
		await userEvent.click(screen.getByRole('button', { name: 'Move Zero' }));
		await userEvent.click(screen.getByRole('menuitemradio', { name: 'EM · Beta (new)' }));
		const cb = screen.getByRole('checkbox', { name: 'EM · Beta New role' });
		expect((cb as HTMLInputElement).indeterminate).toBe(true);
		const by = await posted(calls);
		expect(by.rB).toMatchObject({ choice: 'incoming' });
		expect(by.bA).toMatchObject({ choice: 'incoming', parentKey: 'rB' });
		expect(by.b1).toBeUndefined();
	});

	it("touch: a bullet's Move button shows ⋯", async () => {
		mockHoverNone();
		await open();
		const move = screen.getByRole('button', { name: 'Move Two' });
		expect(move.querySelector('.lucide-ellipsis')).not.toBeNull();
		expect(move.querySelector('.lucide-arrow-right-left')).toBeNull();
	});

	it('a moved bullet is listed under its new group and tagged moved', async () => {
		await open();
		expect(screen.queryByText('moved')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Move Two' }));
		await userEvent.click(screen.getByRole('menuitemradio', { name: 'Staff Engineer · Acme' }));
		const acme = group('Staff Engineer · Acme');
		expect(within(acme).getByRole('checkbox', { name: 'Two' })).toBeInTheDocument();
		expect(within(acme).getByText('moved')).toBeInTheDocument();
		expect(within(group('EM · Beta')).queryByRole('checkbox', { name: 'Two' })).toBeNull();
	});

	it('footer counts selected new items and changes', async () => {
		await open();
		expect(screen.getByText('4 of 4 new selected · 1 change')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('checkbox', { name: 'One' }));
		expect(screen.getByText('3 of 4 new selected · 1 change')).toBeInTheDocument();
	});

	it('changes pick a side with the segmented control', async () => {
		const calls = await open();
		const choice = screen.getByRole('radiogroup', { name: 'Choice for Old headline' });
		await userEvent.click(within(choice).getByRole('radio', { name: 'Use imported' }));
		const by = await posted(calls);
		expect(by.c1).toMatchObject({ choice: 'incoming' });
	});

	it('keeps the safeguard copy in the header tooltip', async () => {
		await open();
		screen.getByRole('button', { name: 'About review import' }).focus();
		expect(await screen.findByRole('tooltip')).toHaveTextContent(
			'Nothing is saved until you accept. Facts you edited are never overwritten.',
		);
	});

	it('touch: the Move sheet is headed by the bullet text', async () => {
		mockHoverNone();
		const calls = await open();
		await userEvent.click(screen.getByRole('button', { name: 'Move Two' }));
		const sheet = await screen.findByRole('dialog', { name: 'Two' });
		expect(within(sheet).getByText('Save under')).toBeInTheDocument();
		await userEvent.click(within(sheet).getByRole('button', { name: 'Staff Engineer · Acme' }));
		const by = await posted(calls);
		expect(by.b2).toMatchObject({ parentKey: null, parentId: role.id });
	});

	it('Contact details saves through settings', async () => {
		const calls = mockRoutes({
			'GET /api/profile': () => ({ facts, companies: [] }),
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'PUT /api/settings': () => DEFAULT_SETTINGS,
		});
		renderPage();
		const card = (await screen.findByRole('heading', { name: 'Contact details' })).closest(
			'section',
		) as HTMLElement;
		// It comes before About me.
		const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
		expect(heads.indexOf('Contact details')).toBeLessThan(heads.indexOf('About me'));
		await userEvent.type(await within(card).findByLabelText('Name'), 'Renee');
		await userEvent.type(within(card).getByLabelText('Email'), 'a@b.co');
		await userEvent.click(within(card).getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeDefined());
		// Only the contact: a fuller body would overwrite other settings with what was loaded.
		expect(calls.find((c) => c.url === '/api/settings')?.body).toEqual({
			contact: { ...DEFAULT_SETTINGS.contact, name: 'Renee', email: 'a@b.co' },
		});
		// "Saved" is announced.
		expect(within(card).getByRole('status')).toHaveTextContent('Saved');
		expect(within(card).getByRole('status')).toHaveAttribute('data-pulse', 'ok');
	});

	it('Contact details: a failed load offers Retry, which loads them', async () => {
		let gets = 0;
		mockRoutes({
			'GET /api/profile': () => ({ facts, companies: [] }),
			'GET /api/settings': () => (++gets === 1 ? json(500, { error: 'x' }) : DEFAULT_SETTINGS),
		});
		renderPage();
		expect(await screen.findByText("Couldn't load contact details.")).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Retry contact details' }));
		expect(await screen.findByRole('heading', { name: 'Contact details' })).toBeInTheDocument();
		expect(screen.queryByText("Couldn't load contact details.")).toBeNull();
	});

	it('skills render under group headings', async () => {
		mockRoutes({
			'GET /api/profile': () => ({
				facts: [
					fact('skill', { text: 'TypeScript', groupLabel: 'Languages' }),
					fact('skill', { text: 'Go', groupLabel: 'Languages' }),
					fact('skill', { text: 'Postgres', groupLabel: 'Data' }),
					fact('skill', { text: 'Teamwork' }),
				],
				companies: [],
			}),
		});
		renderPage();
		await screen.findByText('TypeScript');
		const group = (name: string) =>
			screen.getByRole('heading', { name }).parentElement as HTMLElement;
		expect(within(group('Languages')).getByText('Go')).toBeInTheDocument();
		expect(within(group('Data')).getByText('Postgres')).toBeInTheDocument();
		expect(within(group('Other skills')).getByText('Teamwork')).toBeInTheDocument();
		const order = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
		expect(order.at(-1)).toBe('Other skills');
	});

	it('a role header edits company location', async () => {
		const r = fact('role', { company: 'Acme', title: 'Dev' });
		const calls = mockRoutes({
			'GET /api/profile': () => ({
				facts: [r],
				companies: [{ id: 1, name: 'acme', location: 'NYC', positioning: 'Ads' }],
			}),
			'PUT /api/profile/companies': () => ({
				facts: [r],
				companies: [{ id: 1, name: 'acme', location: 'Remote', positioning: 'Ads' }],
			}),
		});
		renderPage();
		expect(await screen.findByText('NYC · Ads')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Edit details for Acme' }));
		const loc = screen.getByLabelText('Location for Acme');
		expect(loc).toHaveValue('NYC');
		await userEvent.clear(loc);
		await userEvent.type(loc, 'Remote');
		await userEvent.click(screen.getByRole('button', { name: 'Save details for Acme' }));
		await waitFor(() => expect(screen.getByText('Remote · Ads')).toBeInTheDocument());
		expect(calls.find((c) => c.url === '/api/profile/companies')?.body).toEqual({
			name: 'Acme',
			location: 'Remote',
			positioning: 'Ads',
		});
	});

	it('On resume badge shows on base facts', async () => {
		const r = fact('role', { company: 'Acme', title: 'Dev', base: true, basePosition: 1 });
		mockRoutes({
			'GET /api/profile': () => ({
				facts: [
					r,
					fact('bullet', { parentId: r.id, text: 'Kept', base: true, basePosition: 2 }),
					fact('bullet', { parentId: r.id, text: 'Spare' }),
					fact('skill', { text: 'Go' }),
				],
				companies: [],
			}),
		});
		renderPage();
		const kept = (await screen.findByText('Kept')).closest('li') as HTMLElement;
		const spare = screen.getByText('Spare').closest('li') as HTMLElement;
		expect(within(kept).getByText('On resume')).toBeInTheDocument();
		expect(within(kept).queryByText('Swap-in candidate')).toBeNull();
		expect(within(spare).getByText('Swap-in candidate')).toBeInTheDocument();
		expect(screen.getAllByText('On resume')).toHaveLength(2);
	});
});

describe('Profile responds at once and confirms', () => {
	const chip = (text: string) => screen.getByText(text).closest('li') as HTMLElement;

	it('an added fact flashes once it shows up', async () => {
		const rust = fact('skill', { text: 'Rust' });
		let added = false;
		mockRoutes({
			'GET /api/profile': () => ({ facts: added ? [...facts, rust] : facts }),
			'POST /api/profile/facts': () => {
				added = true;
				return json(201, rust);
			},
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Add skill' }));
		await userEvent.type(screen.getByLabelText('Text'), 'Rust');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(chip('Rust')).toHaveAttribute('data-pulse', 'ok'));
		expect(chip('TypeScript')).not.toHaveAttribute('data-pulse');
	});

	it('an edited fact flashes once saved', async () => {
		mockRoutes({
			'GET /api/profile': () => ({ facts }),
			[`PATCH /api/profile/facts/${facts[2]?.id}`]: () => facts[2],
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for TypeScript' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(chip('TypeScript')).toHaveAttribute('data-pulse', 'ok'));
	});

	it('Delete folds the fact away at once, and brings it back with a note if it fails', async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		mockRoutes({
			'GET /api/profile': () => ({ facts }),
			[`DELETE /api/profile/facts/${facts[2]?.id}`]: async () => {
				await gate;
				return json(500, { error: 'internal' });
			},
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for TypeScript' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
		expect(chip('TypeScript')).toHaveAttribute('aria-hidden', 'true');
		release();
		expect(await screen.findByText("Couldn't delete that.")).toHaveAttribute('role', 'alert');
		expect(chip('TypeScript')).not.toHaveAttribute('aria-hidden');
	});

	it('About me Save says Saving… while it saves, and the text flashes once saved', async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		mockRoutes({
			'GET /api/profile': () => ({ facts }),
			'PUT /api/profile/about': async () => {
				await gate;
				return { facts };
			},
		});
		renderPage();
		await userEvent.click(await screen.findByRole('button', { name: 'Edit About me' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
		release();
		await waitFor(() => expect(screen.queryByRole('textbox', { name: 'About me' })).toBeNull());
		expect(screen.getByText('I like small teams')).toHaveAttribute('data-pulse', 'ok');
	});
});
