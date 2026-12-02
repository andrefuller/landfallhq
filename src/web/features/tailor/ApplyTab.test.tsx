import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { JobListItem } from '../../../shared/api';
import type { ApplyPackage } from '../../../shared/apply';
import { json, mockRoutes } from '../../test-api';
import { ApplyTab } from './ApplyTab';

const job = {
	id: 7,
	title: 'Engineer',
	applyMethod: 'web',
	applyTarget: null,
	company: { id: 1, name: 'Acme', logoUrl: null },
} as unknown as JobListItem;
const pkg = (over: Partial<ApplyPackage> = {}): ApplyPackage => ({
	applyMethod: 'web',
	applyTarget: 'https://jobs.example.com/1',
	ready: true,
	notReady: null,
	blocked: [],
	resume: { versionId: 11, n: 2, hasPdf: true },
	cover: { versionId: 21, n: 1, hasPdf: false },
	answers: null,
	answersWaiting: false,
	standard: [{ label: 'Start date', text: 'Two weeks' }],
	email: null,
	application: null,
	...over,
});
function setup(p: ApplyPackage, extra: Parameters<typeof mockRoutes>[0] = {}) {
	const calls = mockRoutes({ 'GET /api/jobs/7/apply': () => p, ...extra });
	render(
		<MemoryRouter>
			<ApplyTab job={job} timeZone="UTC" onApplied={() => {}} />
		</MemoryRouter>,
	);
	return calls;
}

describe('ApplyTab', () => {
	it('not ready shows Approve your resume first and no submit button', async () => {
		setup(pkg({ ready: false, notReady: 'resume' }));
		expect(await screen.findByText('Approve your resume first')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'I submitted it' })).toBeNull();
	});

	it('opens an http(s) apply target in a new tab with noopener', async () => {
		setup(pkg());
		const a = await screen.findByRole('link', { name: 'Open application (opens in a new tab)' });
		expect(a).toHaveAttribute('href', 'https://jobs.example.com/1');
		expect(a.getAttribute('rel')).toContain('noopener');
		expect(a).toHaveAttribute('target', '_blank');
	});

	it('shows a javascript: target as text with Copy, not a link', async () => {
		setup(pkg({ applyTarget: 'javascript:alert(1)' }));
		expect(await screen.findByText('javascript:alert(1)')).toBeInTheDocument();
		expect(screen.queryByRole('link', { name: /Open application/ })).toBeNull();
		expect(screen.getByRole('button', { name: 'Copy Application link' })).toBeInTheDocument();
	});

	it('a long unbroken target wraps instead of widening the card', async () => {
		const target = `jobs.example.com/apply/${'x'.repeat(80)}`;
		setup(pkg({ applyTarget: target }));
		expect(await screen.findByText(target)).toHaveClass('[overflow-wrap:anywhere]');
	});

	it('shows nothing for an empty target', async () => {
		setup(pkg({ applyTarget: null }));
		await screen.findByText('Start date');
		expect(screen.queryByRole('link', { name: /Open application/ })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Copy Application link' })).toBeNull();
	});

	it('links PDFs or points to where to make them', async () => {
		setup(pkg());
		expect(await screen.findByRole('link', { name: 'Resume PDF' })).toHaveAttribute(
			'href',
			'/api/versions/11/pdf',
		);
		expect(
			screen.getByText('No cover letter PDF yet. Make it in the Cover letter tab.'),
		).toBeInTheDocument();
	});

	it('email jobs show To, Subject, Body with copy buttons and no mailto link', async () => {
		setup(
			pkg({
				applyMethod: 'email',
				applyTarget: 'hr@acme.com',
				email: { to: 'hr@acme.com', subject: 'Engineer application, Casey', body: 'Hello there' },
			}),
		);
		expect(await screen.findByText('hr@acme.com')).toBeInTheDocument();
		for (const l of ['To', 'Subject', 'Body'])
			expect(screen.getByRole('button', { name: `Copy ${l}` })).toBeInTheDocument();
		expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
	});

	it('email without an address says so', async () => {
		setup(
			pkg({
				applyMethod: 'email',
				applyTarget: null,
				email: { to: '', subject: 'S', body: 'B' },
			}),
		);
		expect(await screen.findByText('No email address on this job')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Copy To' })).toBeNull();
	});

	it('I submitted it posts pins with the approved version ids', async () => {
		const calls = setup(pkg(), { 'POST /api/jobs/7/applied': () => ({}) });
		await userEvent.click(await screen.findByRole('button', { name: 'I submitted it' }));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByRole('heading', { name: 'I submitted it' })).toBeInTheDocument();
		expect(within(dialog).queryByRole('button', { name: 'I applied' })).toBeNull();
		await userEvent.click(within(dialog).getByRole('button', { name: 'I submitted it' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toMatchObject({ pins: { resume: 11, cover: 21 } });
		expect((calls[0]?.body as { pins: unknown } | undefined)?.pins).toEqual({
			resume: 11,
			cover: 21,
		});
		// No answers version: the standard answers shown go along, so the record is what they saw.
		expect((calls[0]?.body as { standardShown?: unknown } | undefined)?.standardShown).toEqual([
			{ label: 'Start date', text: 'Two weeks' },
		]);
	});

	it('with an approved answers version, no standard answers are sent', async () => {
		const calls = setup(
			pkg({ answers: { versionId: 31, n: 1, items: [{ label: 'Q', text: 'A' }] } }),
			{ 'POST /api/jobs/7/applied': () => ({}) },
		);
		await userEvent.click(await screen.findByRole('button', { name: 'I submitted it' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'I submitted it' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).not.toHaveProperty('standardShown');
	});

	it('bad_pin asks to reload and reloads the package', async () => {
		let gets = 0;
		const calls = mockRoutes({
			'GET /api/jobs/7/apply': () => {
				gets++;
				return pkg();
			},
			'POST /api/jobs/7/applied': () => json(409, { error: 'bad_pin' }),
		});
		render(
			<MemoryRouter>
				<ApplyTab job={job} timeZone="UTC" onApplied={() => {}} />
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'I submitted it' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'I submitted it' }));
		expect(
			await screen.findByText('Something changed since you opened this. Reload and try again.'),
		).toBeInTheDocument();
		await waitFor(() => expect(gets).toBe(2));
		expect(calls).toHaveLength(1);
	});

	it('already applied shows the date and pinned versions instead of the button', async () => {
		setup(
			pkg({
				application: {
					date: '2026-11-01',
					method: 'Web site',
					resume: { versionId: 11, n: 2, hasPdf: true },
					cover: null,
					answers: null,
					standardAnswers: [{ label: 'Start date', text: 'One month, as sent' }],
				},
			}),
		);
		expect(await screen.findByText(/Submitted Nov 1/)).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Resume v2 (opens in a new tab)' })).toHaveAttribute(
			'href',
			'/api/versions/11/print',
		);
		// The same card as the job's Overview, with the PDF.
		expect(screen.getByRole('link', { name: 'Resume v2 PDF' })).toHaveAttribute(
			'href',
			'/api/versions/11/pdf',
		);
		expect(screen.queryByRole('button', { name: 'I submitted it' })).toBeNull();
		expect(screen.getByText('Standard answers shown')).toBeInTheDocument();
		expect(screen.getByText('One month, as sent')).toBeInTheDocument();
	});

	it('an approved cover that now blocks names it', async () => {
		setup(pkg({ ready: false, notReady: 'blocked', blocked: ['cover_letter'], cover: null }));
		expect(
			await screen.findByText(
				'Facts changed since you approved your cover letter. Review it again before applying.',
			),
		).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'I submitted it' })).toBeNull();
	});

	it('a blocked resume and cover are both named', async () => {
		setup(pkg({ ready: false, notReady: 'blocked', blocked: ['resume', 'cover_letter'] }));
		expect(
			await screen.findByText(
				'Facts changed since you approved your resume and cover letter. Review them again before applying.',
			),
		).toBeInTheDocument();
	});

	it('a blocked resume with an unapproved cover says the resume is blocked', async () => {
		setup(pkg({ ready: false, notReady: 'cover', blocked: ['resume'], resume: null }));
		expect(
			await screen.findByText(
				'Facts changed since you approved your resume. Review it again and approve your cover letter before applying.',
			),
		).toBeInTheDocument();
		expect(screen.queryByText('Approve your resume and cover letter first')).toBeNull();
	});

	it('a blocked cover with an unapproved resume says the cover is blocked', async () => {
		setup(pkg({ ready: false, notReady: 'resume', blocked: ['cover_letter'], cover: null }));
		expect(
			await screen.findByText(
				'Facts changed since you approved your cover letter. Review it again and approve your resume before applying.',
			),
		).toBeInTheDocument();
	});

	it('an unapproved resume and cover with nothing blocked ask for both', async () => {
		setup(pkg({ ready: false, notReady: 'resume_and_cover' }));
		expect(
			await screen.findByText('Approve your resume and cover letter first'),
		).toBeInTheDocument();
	});

	it('an approved, passing resume with an unapproved cover asks only for the cover', async () => {
		setup(pkg({ ready: false, notReady: 'cover', cover: null }));
		expect(await screen.findByText('Approve your cover letter first')).toBeInTheDocument();
		expect(screen.queryByText('Approve your resume and cover letter first')).toBeNull();
	});

	it('bad_pin with a not-ready reload still says why nothing was logged', async () => {
		let gets = 0;
		mockRoutes({
			'GET /api/jobs/7/apply': () => {
				gets++;
				return gets === 1
					? pkg()
					: pkg({ ready: false, notReady: 'blocked', blocked: ['cover_letter'], cover: null });
			},
			'POST /api/jobs/7/applied': () => json(409, { error: 'bad_pin' }),
		});
		render(
			<MemoryRouter>
				<ApplyTab job={job} timeZone="UTC" onApplied={() => {}} />
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'I submitted it' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'I submitted it' }));
		await waitFor(() => expect(gets).toBe(2));
		expect(
			await screen.findByText(
				'Facts changed since you approved your cover letter. Review it again before applying.',
			),
		).toBeInTheDocument();
		expect(screen.getByRole('alert')).toHaveTextContent(
			'Something changed since you opened this, so nothing was logged.',
		);
	});

	it('waiting written answers ask to be approved, above the standard answers', async () => {
		setup(pkg({ answersWaiting: true }));
		const note = await screen.findByText('Approve your answers to include them');
		expect(screen.getByText('Two weeks')).toBeInTheDocument();
		expect(
			note.compareDocumentPosition(screen.getByText('Two weeks')) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it('no waiting note when there are no answers to approve', async () => {
		setup(pkg());
		await screen.findByText('Two weeks');
		expect(screen.queryByText('Approve your answers to include them')).toBeNull();
	});

	it('two answers with the same label both render, with no duplicate-key warning', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		setup(
			pkg({
				answers: {
					versionId: 31,
					n: 1,
					items: [
						{ label: 'Why us?', text: 'First answer' },
						{ label: 'Why us?', text: 'Second answer' },
					],
				},
			}),
		);
		expect(await screen.findByText('First answer')).toBeInTheDocument();
		expect(screen.getByText('Second answer')).toBeInTheDocument();
		const keyWarnings = errors.mock.calls.filter((c) => String(c[0]).includes('same key'));
		errors.mockRestore();
		expect(keyWarnings).toEqual([]);
	});

	it('an uppercase http target is a link; a malformed one is text', async () => {
		setup(pkg({ applyTarget: 'HTTPS://Jobs.Example.com/1' }));
		expect(
			await screen.findByRole('link', { name: 'Open application (opens in a new tab)' }),
		).toHaveAttribute('href', 'https://jobs.example.com/1');
	});

	it.each(['http//jobs.example.com', 'https://', 'jobs.example.com/apply', 'ftp://x.example'])(
		'shows %j as text with Copy',
		async (target) => {
			setup(pkg({ applyTarget: target }));
			expect(await screen.findByText(target)).toBeInTheDocument();
			expect(screen.queryByRole('link', { name: /Open application/ })).toBeNull();
		},
	);

	it('a failed first load offers Retry, which loads it', async () => {
		let fail = true;
		mockRoutes({ 'GET /api/jobs/7/apply': () => (fail ? json(500, { error: 'x' }) : pkg()) });
		render(
			<MemoryRouter>
				<ApplyTab job={job} timeZone="UTC" />
			</MemoryRouter>,
		);
		expect(await screen.findByText("Couldn't load the application.")).toBeInTheDocument();
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(await screen.findByRole('button', { name: 'I submitted it' })).toBeInTheDocument();
		expect(screen.queryByText("Couldn't load the application.")).toBeNull();
	});

	it('a failed reload after submitting says so and keeps what was shown', async () => {
		let gets = 0;
		mockRoutes({
			'GET /api/jobs/7/apply': () => (++gets === 1 ? pkg() : json(500, { error: 'x' })),
			'POST /api/jobs/7/applied': () => ({}),
		});
		render(
			<MemoryRouter>
				<ApplyTab job={job} timeZone="UTC" />
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'I submitted it' }));
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'I submitted it' }));
		await within(dialog).findByText('Logged for DOL');
		const close = within(dialog).getAllByRole('button', { name: 'Close' });
		await userEvent.click(close.at(-1) as HTMLElement);
		expect(await screen.findByText("Couldn't reload the application.")).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
		expect(screen.getByText('Downloads')).toBeInTheDocument();
	});

	it('calls onApplied once the submission is logged', async () => {
		const onApplied = vi.fn();
		mockRoutes({ 'GET /api/jobs/7/apply': () => pkg(), 'POST /api/jobs/7/applied': () => ({}) });
		render(
			<MemoryRouter>
				<ApplyTab job={job} timeZone="UTC" onApplied={onApplied} />
			</MemoryRouter>,
		);
		await userEvent.click(await screen.findByRole('button', { name: 'I submitted it' }));
		const dialog = await screen.findByRole('dialog');
		expect(onApplied).not.toHaveBeenCalled();
		await userEvent.click(within(dialog).getByRole('button', { name: 'I submitted it' }));
		await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
	});
});
