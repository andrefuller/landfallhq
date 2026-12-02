import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ThreadApplied, ThreadApply, ThreadDol } from '../../../shared/thread';
import { DATE_FLAG } from '../../../shared/thread-values';
import { json, mockRoutes } from '../../test-api';
import { NORTHWIND_REVIEW, NORTHWIND_WITH_DOL } from './northwind-review';
import { ThreadReviewSheet } from './ThreadReview';

const applied: ThreadApplied = {
	contactId: 3,
	jobId: 7,
	created: { interactions: 1, dol: 0, task: true, interview: false },
};

function mount(review = NORTHWIND_REVIEW, reply: () => unknown = () => applied) {
	const calls = mockRoutes({ 'POST /api/paste/thread/apply': reply });
	const onApplied = vi.fn();
	render(<ThreadReviewSheet review={review} onApplied={onApplied} onClose={() => {}} />);
	const body = () => calls[calls.length - 1]?.body as ThreadApply;
	return { calls, onApplied, body };
}

const region = (name: string) => screen.getByRole('region', { name });

describe('ThreadReviewSheet', () => {
	it('shows the Northwind proposals: contact, company, the date flag, no DOL, a ticked task', () => {
		mount();
		expect(screen.getByDisplayValue('Jordan Lee')).toBeInTheDocument();
		expect(within(region('Companies')).getByDisplayValue('Northwind Ads')).toBeInTheDocument();
		expect(screen.getByText(DATE_FLAG)).toBeInTheDocument();
		expect(
			screen.getByText('Nothing to log for DOL — only things you did count.'),
		).toBeInTheDocument();
		expect(within(region('Next step')).getByRole('checkbox', { name: 'Add task' })).toBeChecked();
		expect(screen.queryByRole('region', { name: 'Status' })).toBeNull();
	});

	it('says part of the thread is already in the app when a stored email was found', () => {
		mount({ ...NORTHWIND_REVIEW, storedSubject: 'Re: Staff Engineer' });
		expect(
			screen.getByText(
				'Part of this thread is already in the app (Re: Staff Engineer). Tasks you already have open and rounds already scheduled at the same time are skipped when you save.',
			),
		).toBeInTheDocument();
	});

	it('no job title and several jobs there: asks which, and saves nothing on no job or contact', async () => {
		const { calls, body } = mount({
			...NORTHWIND_REVIEW,
			contact: null,
			job: null,
			employer: { existingId: 3, name: 'Close', website: null },
			jobChoices: [
				{ id: 7, title: 'Staff Engineer', status: 'Applied' },
				{ id: 9, title: 'Senior Software Engineer – Marketing', status: 'Withdrawn' },
			],
		});
		const picker = within(region('Which job is this about?')).getByLabelText('Job');
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items?$/ }));
		expect(
			screen.getByText('Pick the job this is about, or save it on a contact.'),
		).toBeInTheDocument();
		expect(calls).toEqual([]);
		await userEvent.selectOptions(picker, '9');
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items?$/ }));
		expect(body().job).toEqual({ id: 9, set: {} });
		expect(body().interactions).toHaveLength(1);
	});

	it('names the email waiting in Unmatched, and saving it on a job attaches that email', async () => {
		const { body } = mount({
			...NORTHWIND_REVIEW,
			unmatched: { mailId: 151, subject: 'Thank you, Renée' },
		});
		expect(
			screen.getByText(
				'This is the email waiting in Unmatched (“Thank you, Renée”). Saving it on a job takes it off that list.',
			),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body().unmatchedMailId).toBe(151);
	});

	it('a rejection is proposed unticked and needs their tick', async () => {
		const { body } = mount({ ...NORTHWIND_REVIEW, rejection: true });
		const box = within(region('Status')).getByRole('checkbox', { name: 'Move to Rejected' });
		expect(box).not.toBeChecked();
		expect(screen.getByText('Only if they said no. Needs your tick.')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body()).not.toHaveProperty('rejection');
		await userEvent.click(box);
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body().rejection).toBe(true);
	});

	it('Confirm posts the ticked items with no DOL rows', async () => {
		const { body, onApplied } = mount();
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(onApplied).toHaveBeenCalledWith(applied);
		expect(body().dol).toEqual([]);
		expect(body().interactions).toHaveLength(1);
		expect(body().task?.title).toContain('booking.example');
		expect(body()).not.toHaveProperty('agency');
	});

	it('shows each DOL row unticked with the message it comes from; ticking one posts only that one', async () => {
		const { body } = mount(NORTHWIND_WITH_DOL);
		const dol = region('DOL');
		const boxes = within(dol).getAllByRole('checkbox');
		expect(boxes).toHaveLength(2);
		for (const b of boxes) expect(b).not.toBeChecked();
		expect(
			within(dol).getByText('From: You sent "Replied that I am interested"'),
		).toBeInTheDocument();
		expect(within(dol).getByText('From: Call "Intro call with Jordan"')).toBeInTheDocument();
		await userEvent.click(boxes[1] as HTMLElement);
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body().dol.map((d) => d.interactionKey)).toEqual(['m2']);
		expect(body().dol[0]).not.toHaveProperty('dateFlagged');
	});

	it('DOL rows suggest from their jobs and contacts and fill contact info from a picked person', async () => {
		mockRoutes({
			'GET /api/jobs': () => ({
				jobs: [
					{ id: 1, title: 'Senior Engineer', company: { id: 1, name: 'Globex', logoUrl: null } },
					{
						id: 2,
						title: 'Staff Engineer',
						company: { id: 2, name: 'Northwind Ads', logoUrl: null },
					},
				],
			}),
			'GET /api/contacts': () => ({
				contacts: [
					{ id: 4, name: 'Sam Roe', title: null, company: 'Globex', phone: '555-0102', jobs: [] },
					{
						id: 3,
						name: 'Jordan Lee',
						title: 'Senior Talent Acquisition Sourcer',
						company: 'Northwind Ads',
						email: 'jordan@northwind.example',
						jobs: [],
					},
				],
			}),
		});
		render(
			<ThreadReviewSheet review={NORTHWIND_WITH_DOL} onApplied={() => {}} onClose={() => {}} />,
		);
		const dol = region('DOL');
		const options = (input: HTMLElement) =>
			[
				...(document.getElementById(input.getAttribute('list') ?? '')?.querySelectorAll('option') ??
					[]),
			].map((o) => o.value);
		const [employer] = within(dol).getAllByLabelText('Employer');
		const [position] = within(dol).getAllByLabelText('Position');
		const [person] = within(dol).getAllByLabelText('Person (name, title)');
		const [info] = within(dol).getAllByLabelText('Contact info');
		if (!employer || !position || !person || !info) throw new Error('no DOL row');
		await vi.waitFor(() => expect(options(employer)).toEqual(['Globex', 'Northwind Ads']));
		// The row's employer is Northwind Ads: its title and people come first.
		expect(options(position)).toEqual(['Staff Engineer', 'Senior Engineer']);
		expect(options(person)).toEqual(['Jordan Lee, Senior Talent Acquisition Sourcer', 'Sam Roe']);

		// The proposed person is already Jordan; picking again fills the empty contact info.
		await userEvent.clear(person);
		await userEvent.type(person, 'Jordan Lee, Senior Talent Acquisition Sourcer');
		expect(info).toHaveValue('jordan@northwind.example');
		expect(options(info)).toEqual(['jordan@northwind.example']);
		// Another pick replaces what the first one filled.
		await userEvent.clear(person);
		await userEvent.type(person, 'Sam Roe');
		expect(info).toHaveValue('555-0102');
		// Their own text is kept.
		await userEvent.clear(info);
		await userEvent.type(info, 'via LinkedIn');
		await userEvent.clear(person);
		await userEvent.type(person, 'Jordan Lee, Senior Talent Acquisition Sourcer');
		expect(info).toHaveValue('via LinkedIn');
	});

	it('editing a message to inbound disables its DOL tick; back to outbound re-enables it', async () => {
		const { body } = mount(NORTHWIND_WITH_DOL);
		const dol = region('DOL');
		const box = within(dol).getAllByRole('checkbox')[0] as HTMLElement;
		const dir = screen.getAllByLabelText('Direction')[1] as HTMLSelectElement;
		await userEvent.click(box);
		expect(box).toBeChecked();
		await userEvent.selectOptions(dir, 'inbound');
		expect(box).toBeDisabled();
		expect(within(dol).getByText('Only for messages you sent.')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body().dol).toEqual([]);
		await userEvent.selectOptions(dir, 'outbound');
		expect(box).toBeEnabled();
		// Switched back, the row starts unticked again: they tick it again if it really was theirs.
		expect(box).not.toBeChecked();
		expect(within(dol).queryByText('Only for messages you sent.')).toBeNull();
	});

	it('a DOL row takes its interaction date, edited there', async () => {
		const { body } = mount(NORTHWIND_WITH_DOL);
		const dol = region('DOL');
		const date = screen.getAllByLabelText('Date')[1] as HTMLInputElement;
		await userEvent.clear(date);
		await userEvent.type(date, '2026-11-03');
		expect(within(dol).getByText('2026-11-03')).toBeInTheDocument();
		await userEvent.click(within(dol).getAllByRole('checkbox')[0] as HTMLElement);
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body().dol).toEqual([
			expect.objectContaining({ interactionKey: 'm1', date: '2026-11-03' }),
		]);
	});

	it('leaves out a DOL row whose message is not in the review', () => {
		mount({
			...NORTHWIND_WITH_DOL,
			dol: [{ ...(NORTHWIND_WITH_DOL.dol[0] as ThreadDol), interactionKey: 'm9' }],
		});
		expect(screen.queryByText('From: You sent ""')).toBeNull();
		expect(
			screen.getByText('Nothing to log for DOL — only things you did count.'),
		).toBeInTheDocument();
	});

	it('names conflict fields in words', () => {
		mount({
			...NORTHWIND_REVIEW,
			contact: {
				existingId: 3,
				draft: { name: 'Jordan Lee', linkedinUrl: 'https://linkedin.example/in/jl' },
				fill: [],
				conflicts: [
					{
						field: 'linkedinUrl',
						existing: 'https://linkedin.example/in/old',
						incoming: 'https://linkedin.example/in/jl',
					},
				],
			},
			job: {
				...(NORTHWIND_REVIEW.job as NonNullable<typeof NORTHWIND_REVIEW.job>),
				existingId: 4,
				conflicts: [{ field: 'workMode', existing: 'onsite', incoming: 'remote' }],
			},
		});
		expect(screen.getByText('LinkedIn:')).toBeInTheDocument();
		expect(screen.getByRole('radiogroup', { name: 'Which LinkedIn' })).toBeInTheDocument();
		expect(screen.getByText('Work mode:')).toBeInTheDocument();
		expect(screen.queryByText(/linkedinUrl|workMode/)).toBeNull();
	});

	it('a disabled Move to Rejected says it needs the job', async () => {
		mount({ ...NORTHWIND_REVIEW, rejection: true });
		await userEvent.click(within(region('Job')).getByRole('checkbox', { name: 'Save job' }));
		expect(
			within(region('Status')).getByRole('checkbox', { name: 'Move to Rejected' }),
		).toBeDisabled();
		expect(within(region('Status')).getByText('Needs the job ticked.')).toBeInTheDocument();
	});

	it('names an interview on a video call as an interview, from its kind', () => {
		const review = structuredClone(NORTHWIND_WITH_DOL);
		const ix = review.interactions[2];
		if (ix) Object.assign(ix, { kind: 'interview', channel: 'video', summary: 'Panel interview' });
		mount(review);
		expect(
			within(region('DOL')).getByText('From: Interview "Panel interview"'),
		).toBeInTheDocument();
	});

	it('picking the message side of a conflict sends that field', async () => {
		const review = {
			...NORTHWIND_REVIEW,
			contact: {
				existingId: 3,
				draft: { name: 'Jordan Lee', phone: '556' },
				fill: [],
				conflicts: [{ field: 'phone', existing: '555', incoming: '556' }],
			},
		};
		const { body } = mount(review);
		expect(screen.getByText('In your contacts: 555 · In the message: 556')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('radio', { name: 'Message' }));
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body().contact).toEqual({ id: 3, set: { phone: '556' } });
	});

	it('on a refused apply, keeps the sheet and the edits, and says so', async () => {
		const { onApplied } = mount(NORTHWIND_REVIEW, () => json(400, { error: 'bad_request' }));
		const name = screen.getByDisplayValue('Jordan Lee');
		await userEvent.clear(name);
		await userEvent.type(name, 'Jordan B. Lee');
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't save these. Check no date is in the future, or paste the thread again.",
		);
		expect(onApplied).not.toHaveBeenCalled();
		expect(screen.getByDisplayValue('Jordan B. Lee')).toBeInTheDocument();
	});

	it('unticking the employer of a new job unticks the job and its link', async () => {
		mount();
		await userEvent.click(
			within(region('Companies')).getByRole('checkbox', { name: 'Save employer' }),
		);
		expect(within(region('Job')).getByRole('checkbox', { name: 'Save job' })).not.toBeChecked();
		expect(within(region('Job')).getByRole('checkbox', { name: 'Save job' })).toBeDisabled();
	});

	// A recruiter's message often doesn't name the client: they type it, or the job can't be saved.
	it('a new job with no employer in the message gets an empty employer to type in', async () => {
		const { body } = mount({
			...NORTHWIND_REVIEW,
			employer: null,
			agency: { existingId: null, name: 'Example Staffing', website: null },
		});
		const companies = region('Companies');
		const name = within(companies).getByRole('textbox', { name: 'Employer name' });
		expect(name).toHaveValue('');
		expect(name).toHaveAttribute(
			'placeholder',
			'Not named in the message (recruiter at Example Staffing)',
		);
		const save = within(region('Job')).getByRole('checkbox', { name: 'Save job' });
		expect(save).toBeDisabled();
		expect(
			within(region('Job')).getByText("Type the employer's name under Companies to save this job."),
		).toBeInTheDocument();

		await userEvent.type(name, '  Dental Co ');
		expect(save).toBeEnabled();
		expect(save).toBeChecked();
		await userEvent.click(screen.getByRole('button', { name: /^Save \d+ items$/ }));
		expect(body().employer).toEqual({ id: null, name: 'Dental Co' });
		expect(body().job).toMatchObject({ id: null });
	});

	it('an existing job needs no employer, so none is added', () => {
		mount({
			...NORTHWIND_REVIEW,
			employer: null,
			job: { ...(NORTHWIND_REVIEW.job as NonNullable<typeof NORTHWIND_REVIEW.job>), existingId: 4 },
		});
		expect(screen.queryByRole('textbox', { name: 'Employer name' })).toBeNull();
	});

	it('shows a proposed portfolio review as Portfolio review', () => {
		mount({
			...NORTHWIND_REVIEW,
			interview: {
				kind: 'portfolio_review',
				date: '2026-11-12',
				time: '13:00',
				people: 'Jordan Lee',
				location: 'Zoom',
			},
		});
		const type = within(region('Interview')).getByLabelText('Type');
		expect(type).toHaveDisplayValue('Portfolio review');
	});
});
