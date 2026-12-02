import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoverResponse, CoverReview, CoverView } from '../../../shared/cover';
import { json, mockRoutes } from '../../test-api';
import { CoverTab } from './CoverTab';

/** Draft again… in the menu, then Draft again in its dialog, with `instructions` typed. */
async function redraft(instructions = '') {
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again…' }));
	const box = await screen.findByRole('textbox', { name: 'What should change? (optional)' });
	if (instructions) await userEvent.type(box, instructions);
	await userEvent.click(screen.getByRole('button', { name: 'Draft again' }));
}

const review = (over: Partial<CoverReview> = {}): CoverReview => ({
	opening: { text: 'Hello', issues: [], fromJob: [] },
	proofs: [],
	close: { text: 'Thanks', issues: [], fromJob: [] },
	words: 2,
	blocking: 0,
	...over,
});
const version = (over: Partial<CoverView> = {}): CoverView => ({
	id: 50,
	kind: 'cover_letter',
	n: 1,
	cause: 'ai',
	restoredFrom: null,
	createdAt: 1,
	approvedAt: null,
	hasPdf: false,
	pdfSource: null,
	content: { opening: 'Hello', proofs: [], close: 'Thanks' },
	review: review(),
	profileChanged: false,
	...over,
});
const res = (over: Partial<CoverResponse> = {}): CoverResponse => ({
	generating: false,
	error: null,
	noProfile: false,
	latest: null,
	versions: [],
	docColor: { company: 'Acme', color: null, on: false },
	...over,
});
const BLOCKED_TEXT = 'Led a Kubernetes migration';
const blocked = (): CoverView =>
	version({
		content: {
			opening: 'Hello',
			proofs: [{ text: BLOCKED_TEXT, factIds: [] }],
			close: 'Thanks',
		},
		review: review({
			proofs: [{ text: BLOCKED_TEXT, factIds: [], issues: [{ kind: 'uncited' }], cited: [] }],
			blocking: 1,
		}),
	});
const echo = (b: unknown) => (b as { content: CoverView['content'] }).content;

function mount(r: CoverResponse, routes: Record<string, (b: unknown) => unknown> = {}) {
	const calls = mockRoutes({ 'GET /api/jobs/7/cover': () => r, ...routes });
	render(
		<MemoryRouter>
			<CoverTab jobId={7} />
		</MemoryRouter>,
	);
	return calls;
}

afterEach(() => vi.useRealTimers());

describe('CoverTab', () => {
	it("reads the letter again when Tailor's color switch changes, keeping it on screen", async () => {
		let r = res({ latest: version({ approvedAt: 5 }) });
		mockRoutes({ 'GET /api/jobs/7/cover': () => r });
		const ui = (colorOn: boolean) => (
			<MemoryRouter>
				<CoverTab jobId={7} colorOn={colorOn} />
			</MemoryRouter>
		);
		const { rerender } = render(ui(false));
		expect(await screen.findByText('Approved')).toBeInTheDocument();
		r = res({ latest: version({ approvedAt: 5, profileChanged: true }) });
		rerender(ui(true));
		expect(
			await screen.findByText('Your profile changed since you approved this'),
		).toBeInTheDocument();
	});

	it('a cover letter approved under a name you have since changed says so and offers Approve again', async () => {
		const calls = mount(res({ latest: version({ approvedAt: 5, profileChanged: true }) }), {
			'GET /api/pdf/status': () => ({ available: true }),
			'POST /api/versions/50/approve': () => version({ id: 51, n: 2, approvedAt: 6 }),
		});
		expect(
			await screen.findByText('Your profile changed since you approved this'),
		).toBeInTheDocument();
		const again = screen.getByRole('button', { name: 'Approve again' });
		expect(again).toBeEnabled();
		await userEvent.click(again);
		await waitFor(() => expect(calls.some((c) => c.url === '/api/versions/50/approve')).toBe(true));
		expect(await screen.findByText('Approved v2')).toBeInTheDocument();
	});

	it('shows Draft cover letter with no version; clicking posts /cover/draft and shows the working banner', async () => {
		const calls = mount(res(), {
			'POST /api/jobs/7/cover/draft': () => json(202, { generating: true }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Draft cover letter' }));
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/jobs/7/cover/draft']);
		expect(await screen.findByText('Drafting your cover letter…')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Drafting cover letter…' })).toBeDisabled();
	});

	it('Draft again shows Drafting… in place of the menu', async () => {
		mount(res({ latest: version() }), {
			'POST /api/jobs/7/cover/draft': () => json(202, { generating: true }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'More cover letter actions' }));
		await redraft();
		expect(await screen.findByText('Drafting…')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'More cover letter actions' })).toBeNull();
	});

	it('Draft again asks first when there are unsaved edits, and does nothing if they keep them', async () => {
		const calls = mount(res({ latest: version() }), {
			'POST /api/jobs/7/cover/draft': () => json(202, { generating: true }),
		});
		await userEvent.type(await screen.findByRole('textbox', { name: 'Close' }), '!');
		const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
		await userEvent.click(screen.getByRole('button', { name: 'More cover letter actions' }));
		await redraft();
		expect(ask).toHaveBeenCalledWith('Draft again? Your unsaved edits will be replaced.');
		expect(calls.some((c) => c.url === '/api/jobs/7/cover/draft')).toBe(false);
		ask.mockReturnValue(true);
		await userEvent.click(screen.getByRole('button', { name: 'More cover letter actions' }));
		await redraft();
		expect(calls.some((c) => c.url === '/api/jobs/7/cover/draft')).toBe(true);
		ask.mockRestore();
	});

	it('Draft again sends what they typed, and nothing when they leave it empty', async () => {
		const calls = mount(res({ latest: version() }), {
			'POST /api/jobs/7/cover/draft': () => json(202, { generating: true }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'More cover letter actions' }));
		await redraft('  Shorter, and lead with the team.  ');
		expect(calls.at(-1)).toMatchObject({
			url: '/api/jobs/7/cover/draft',
			body: { instructions: 'Shorter, and lead with the team.' },
		});
	});

	it('Cancel in the Draft again dialog starts nothing', async () => {
		const calls = mount(res({ latest: version() }), {});
		await userEvent.click(await screen.findByRole('button', { name: 'More cover letter actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again…' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(calls.some((c) => c.url === '/api/jobs/7/cover/draft')).toBe(false);
	});

	it('Draft again without edits starts straight away, without asking', async () => {
		mount(res({ latest: version() }), {
			'POST /api/jobs/7/cover/draft': () => json(202, { generating: true }),
		});
		const ask = vi.spyOn(window, 'confirm');
		await userEvent.click(await screen.findByRole('button', { name: 'More cover letter actions' }));
		await redraft();
		expect(await screen.findByText('Drafting…')).toBeInTheDocument();
		expect(ask).not.toHaveBeenCalled();
		ask.mockRestore();
	});

	it('marks job terms in the opening', async () => {
		const text = 'My kubernetes work and Kubernetes';
		mount(
			res({
				latest: version({
					content: { opening: text, proofs: [], close: 'Thanks' },
					review: review({ opening: { text, issues: [], fromJob: ['Kubernetes'] } }),
				}),
			}),
		);
		await screen.findByRole('button', { name: 'Approve cover letter' });
		const marks = document.querySelectorAll('mark[data-from-job]');
		expect([...marks].map((m) => m.textContent)).toEqual(['kubernetes', 'Kubernetes']);
		expect(screen.getByRole('button', { name: 'About the job marker' })).toBeInTheDocument();
	});

	it('marks job terms in the close', async () => {
		const close = 'I would welcome a talk about the Talent Discovery team.';
		mount(
			res({
				latest: version({
					content: { opening: 'Hello', proofs: [], close },
					review: review({ close: { text: close, issues: [], fromJob: ['Talent', 'Discovery'] } }),
				}),
			}),
		);
		await screen.findByRole('button', { name: 'Approve cover letter' });
		const marks = document.querySelectorAll('mark[data-from-job]');
		expect([...marks].map((m) => m.textContent)).toEqual(['Talent', 'Discovery']);
	});

	it("a blocked proof offers Remove and It's true; It's true posts a parentless bullet and re-cites the proof", async () => {
		const calls = mount(res({ latest: blocked() }), {
			'POST /api/profile/facts': () => ({ id: 99 }),
			'POST /api/versions/50/save': (b) => version({ id: 51, n: 2, content: echo(b) }),
		});
		expect(await screen.findByText('Not traced to your profile')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: "It's true, add to profile" }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			url: '/api/profile/facts',
			body: { draft: { kind: 'bullet', text: BLOCKED_TEXT } },
		});
		expect(calls[0]?.body).not.toHaveProperty('parentId');
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		await waitFor(() => expect(calls).toHaveLength(2));
		expect(calls[1]?.body).toMatchObject({
			content: { proofs: [{ text: BLOCKED_TEXT, factIds: [99] }] },
		});
	});

	it('Save changes and Discard show along the bottom only while there are unsaved edits', async () => {
		mount(res({ latest: blocked() }));
		await screen.findByText('Not traced to your profile');
		expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
		expect(screen.getByDisplayValue(BLOCKED_TEXT)).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
	});

	it('an unapproved letter has its print page link and says to approve for a PDF', async () => {
		mount(res({ latest: blocked() }), { 'GET /api/pdf/status': () => ({ available: true }) });
		expect(await screen.findByText('Approve the cover letter to make a PDF.')).toBeInTheDocument();
		expect(
			screen.getByRole('link', { name: 'Open print page (opens in a new tab)' }),
		).toHaveAttribute('href', '/api/versions/50/print');
		expect(screen.queryByRole('button', { name: 'Make PDF' })).toBeNull();
	});

	it('Remove deletes the proof from the draft', async () => {
		mount(res({ latest: blocked() }));
		await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
		expect(screen.queryByDisplayValue(BLOCKED_TEXT)).not.toBeInTheDocument();
	});

	it('Approve is disabled while blocking and enabled after an edit; approve posts the edited content', async () => {
		const calls = mount(res({ latest: blocked() }), {
			'GET /api/pdf/status': () => ({ available: true }),
			'POST /api/versions/50/approve': (b) =>
				version({ id: 51, n: 2, approvedAt: 5, content: echo(b) }),
		});
		const approve = await screen.findByRole('button', { name: 'Approve cover letter' });
		expect(approve).toBeDisabled();
		await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
		expect(approve).toBeEnabled();
		await userEvent.click(approve);
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toEqual({ content: { opening: 'Hello', proofs: [], close: 'Thanks' } });
		expect(await screen.findByText('Approved v2')).toBeInTheDocument();
		expect(await screen.findByRole('button', { name: 'Make PDF' })).toBeInTheDocument();
	});

	it('a blocked PDF points to the Cover letter tab, not Changes', async () => {
		mount(res({ latest: version({ approvedAt: 5 }) }), {
			'GET /api/pdf/status': () => ({ available: true }),
			'POST /api/versions/50/pdf': () => json(409, { error: 'blocked' }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Make PDF' }));
		expect(
			await screen.findByText(
				'Your profile changed since this was approved. Resolve the issues marked blocked in the Cover letter tab.',
			),
		).toBeInTheDocument();
		expect(screen.queryByText(/in Changes/)).toBeNull();
	});

	it('a 409 blocked response shows the returned review', async () => {
		const still = review({
			close: {
				text: 'Thanks',
				issues: [{ kind: 'stock_phrase', term: 'passionate' }],
				fromJob: [],
			},
			blocking: 1,
		});
		mount(res({ latest: version() }), {
			'POST /api/versions/50/approve': () => json(409, { error: 'blocked', review: still }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Approve cover letter' }));
		expect(await screen.findByText('"passionate" is a stock phrase')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Approve cover letter' })).toBeDisabled();
	});

	it('editing one blocked part keeps the other blocked: issue shown, not ready, Approve disabled', async () => {
		mount(
			res({
				latest: version({
					review: review({
						close: {
							text: 'Thanks',
							issues: [{ kind: 'stock_phrase', term: 'passionate' }],
							fromJob: [],
						},
						proofs: [{ text: BLOCKED_TEXT, factIds: [], issues: [{ kind: 'uncited' }], cited: [] }],
						blocking: 2,
					}),
					content: {
						opening: 'Hello',
						proofs: [{ text: BLOCKED_TEXT, factIds: [] }],
						close: 'Thanks',
					},
				}),
			}),
		);
		expect(await screen.findByText('2 issues to resolve')).toBeInTheDocument();
		await userEvent.type(screen.getByRole('textbox', { name: 'Close' }), '!');
		expect(screen.getByText('Not traced to your profile')).toBeInTheDocument();
		expect(screen.getByText('1 issue to resolve')).toBeInTheDocument();
		expect(screen.queryByText('Ready to approve')).toBeNull();
		expect(screen.getByRole('button', { name: 'Approve cover letter' })).toBeDisabled();
	});

	it('each issue says how to fix it, with the real total on a span', async () => {
		const opening = 'I am passionate about it, with 15 years of work';
		mount(
			res({
				latest: version({
					content: {
						opening,
						proofs: [{ text: BLOCKED_TEXT, factIds: [] }],
						close: 'Thanks',
					},
					review: review({
						opening: {
							text: opening,
							issues: [
								{ kind: 'stock_phrase', term: 'passionate' },
								{ kind: 'bad_span', term: '15 years', months: 177 },
							],
							fromJob: [],
						},
						proofs: [{ text: BLOCKED_TEXT, factIds: [], issues: [{ kind: 'uncited' }], cited: [] }],
						blocking: 3,
					}),
				}),
			}),
		);
		expect(
			await screen.findByText('Reword "passionate" in the box above, in your own words.'),
		).toBeInTheDocument();
		expect(
			screen.getByText('"15 years" is longer than your time in your roles (about 14 years)'),
		).toBeInTheDocument();
		expect(screen.getByText('Change the number in the box above.')).toBeInTheDocument();
		expect(
			screen.getByText("Remove it or add it to your profile if it's true."),
		).toBeInTheDocument();
		expect(screen.getByText('Fix the 3 issues below to approve.')).toBeInTheDocument();
	});

	it('Show next scrolls to each blocked part in turn', async () => {
		const scrolled: string[] = [];
		const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
			this: Element,
		) {
			scrolled.push((this as HTMLElement).dataset.blocked ?? '');
		});
		mount(
			res({
				latest: version({
					content: {
						opening: 'Hello',
						proofs: [{ text: BLOCKED_TEXT, factIds: [] }],
						close: 'Thanks',
					},
					review: review({
						close: {
							text: 'Thanks',
							issues: [{ kind: 'stock_phrase', term: 'passionate' }],
							fromJob: [],
						},
						proofs: [{ text: BLOCKED_TEXT, factIds: [], issues: [{ kind: 'uncited' }], cited: [] }],
						blocking: 2,
					}),
				}),
			}),
		);
		const next = await screen.findByRole('button', { name: 'Show next' });
		await userEvent.click(next);
		await userEvent.click(next);
		expect(scrolled).toEqual(['Proof point 1', 'Close']);
		spy.mockRestore();
	});

	it('an edited blocked part keeps its issue crossed out until saved', async () => {
		mount(
			res({
				latest: version({
					review: review({
						close: {
							text: 'Thanks',
							issues: [{ kind: 'stock_phrase', term: 'passionate' }],
							fromJob: [],
						},
						blocking: 1,
					}),
				}),
			}),
		);
		await userEvent.type(await screen.findByRole('textbox', { name: 'Close' }), '!');
		expect(screen.getByText('"passionate" is a stock phrase').closest('s')).not.toBeNull();
		expect(screen.getByText('Edited. Checked again when you save.')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Show next' })).toBeNull();
	});

	it('Keep this phrase clears a stock phrase and approve sends it with the content', async () => {
		const calls = mount(
			res({
				latest: version({
					review: review({
						close: {
							text: 'Thanks',
							issues: [{ kind: 'stock_phrase', term: 'passionate' }],
							fromJob: [],
						},
						blocking: 1,
					}),
				}),
			}),
			{ 'POST /api/versions/50/approve': () => version({ approvedAt: 1 }) },
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Keep this phrase' }));
		expect(screen.getByText('"passionate" kept')).toBeInTheDocument();
		expect(screen.queryByText(/to resolve/)).toBeNull();
		expect(screen.getByRole('button', { name: 'Approve cover letter' })).toBeEnabled();
		await userEvent.click(screen.getByRole('button', { name: 'Approve cover letter' }));
		expect(
			(calls.at(-1)?.body as { content?: { notClaims?: unknown } } | undefined)?.content?.notClaims,
		).toEqual([{ text: 'Thanks', term: 'passionate' }]);
	});

	it('a part that cites nothing offers no keep button', async () => {
		mount(res({ latest: blocked() }));
		expect(await screen.findByText('Not traced to your profile')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Not a claim, keep it' })).toBeNull();
	});

	it('a read-only version with two identical proofs shows both, with no duplicate-key warning', async () => {
		const twin = version({
			id: 49,
			content: {
				opening: 'Hello',
				proofs: [
					{ text: 'Same proof.', factIds: [] },
					{ text: 'Same proof.', factIds: [] },
				],
				close: 'Thanks',
			},
		});
		mount(res({ latest: version(), versions: [version(), twin] }), {
			'GET /api/versions/49': () => twin,
		});
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		await userEvent.click(await screen.findByRole('button', { name: 'Versions (2)' }));
		await userEvent.click(screen.getByRole('button', { name: 'Open' }));
		expect(await screen.findAllByText('Same proof.')).toHaveLength(2);
		const keyWarnings = errors.mock.calls.filter((c) => String(c[0]).includes('same key'));
		errors.mockRestore();
		expect(keyWarnings).toEqual([]);
	});

	it('the latest version says Edit; an older one opens read-only with a note by Approve', async () => {
		const old = version({ id: 49, n: 1 });
		const latest = version({ id: 50, n: 2 });
		mount(res({ latest, versions: [latest, old] }), { 'GET /api/versions/49': () => old });
		await userEvent.click(await screen.findByRole('button', { name: 'Versions (2)' }));
		await userEvent.click(screen.getByRole('button', { name: 'Open' }));
		expect(
			await screen.findByText('Viewing v1 read-only. Choose Back to approve v2.'),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Versions (2)' }));
		await userEvent.click(screen.getByRole('button', { name: 'Versions (2)' }));
		await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
		expect(screen.queryByText(/read-only/)).toBeNull();
		expect(screen.getByRole('textbox', { name: 'Opening' })).toBeInTheDocument();
	});

	it('a new version landing closes an older one left open', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const old = version({ id: 49, n: 1 });
		const v2 = version({ id: 50, n: 2 });
		let state = res({ latest: v2, versions: [v2, old] });
		mount(state, {
			'GET /api/jobs/7/cover': () => state,
			'GET /api/versions/49': () => old,
			'POST /api/jobs/7/cover/draft': () => {
				state = { ...state, generating: true };
				return json(202, { generating: true });
			},
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Versions (2)' }));
		await userEvent.click(screen.getByRole('button', { name: 'Open' }));
		await screen.findByRole('button', { name: 'Restore' });
		await userEvent.click(screen.getByRole('button', { name: 'More cover letter actions' }));
		await redraft();
		const v3 = version({ id: 51, n: 3 });
		state = res({ latest: v3, versions: [v3, v2, old] });
		vi.advanceTimersByTime(2000);
		expect(await screen.findByText('v3 is ready')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
	});

	it('shows the word count', async () => {
		mount(res({ latest: version() }));
		expect(await screen.findByText('2 words')).toBeInTheDocument();
	});

	it('noProfile shows Import your resume first', async () => {
		mount(res({ noProfile: true }));
		const link = await screen.findByRole('link', { name: 'Import your resume first' });
		expect(link).toHaveAttribute('href', '/profile');
		expect(screen.queryByRole('button', { name: 'Draft cover letter' })).toBeNull();
	});

	it('a poll that fails says so, and a later poll that works clears it', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let reply: () => unknown = () => res({ latest: version(), generating: true });
		mount(res(), { 'GET /api/jobs/7/cover': () => reply() });
		expect(await screen.findByText('Drafting…')).toBeInTheDocument();
		reply = () => json(500, { error: 'unknown' });
		vi.advanceTimersByTime(2000);
		expect(await screen.findByText("Couldn't load the cover letter.")).toBeInTheDocument();
		reply = () => res({ latest: version(), generating: true });
		vi.advanceTimersByTime(2000);
		await waitFor(() => expect(screen.queryByText("Couldn't load the cover letter.")).toBeNull());
	});

	it('polling stops once the draft lands, and when the tab unmounts', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const gets = () =>
			vi.mocked(fetch).mock.calls.filter(([u]) => u === '/api/jobs/7/cover').length;
		let state = res({ latest: version(), generating: true });
		mockRoutes({
			'GET /api/jobs/7/cover': () => state,
			'POST /api/jobs/7/cover/draft': () => json(202, { generating: true }),
		});
		const view = render(
			<MemoryRouter>
				<CoverTab jobId={7} />
			</MemoryRouter>,
		);
		expect(await screen.findByText('Drafting…')).toBeInTheDocument();
		state = res({ latest: version({ id: 51, n: 2 }) });
		vi.advanceTimersByTime(2000);
		expect(await screen.findByText('v2 is ready')).toBeInTheDocument();
		const landed = gets();
		vi.advanceTimersByTime(6000);
		expect(gets()).toBe(landed);
		// Running again, then unmounted: no more polls.
		state = res({ latest: version({ id: 51, n: 2 }), generating: true });
		await userEvent.click(screen.getByRole('button', { name: 'More cover letter actions' }));
		await redraft();
		vi.advanceTimersByTime(2000);
		await waitFor(() => expect(gets()).toBe(landed + 1));
		view.unmount();
		vi.advanceTimersByTime(6000);
		expect(gets()).toBe(landed + 1);
	});

	it('while there are unsaved edits, the PDF card says the print page shows the saved version and offers to save first', async () => {
		mount(res({ latest: version({ approvedAt: 5 }) }), {
			'GET /api/pdf/status': () => ({ available: true }),
		});
		await screen.findByRole('button', { name: 'Make PDF' });
		const note = 'The print page shows your last saved version. Save your changes to see them.';
		expect(screen.queryByText(note)).toBeNull();
		expect(
			screen.getByRole('link', { name: 'Open print page (opens in a new tab)' }),
		).toBeInTheDocument();
		await userEvent.type(screen.getByRole('textbox', { name: 'Close' }), '!');
		expect(screen.getByText(note)).toBeInTheDocument();
		expect(screen.queryByRole('link', { name: /Open print page/ })).toBeNull();
		expect(
			screen.getByRole('button', { name: 'Save and open print page (opens in a new tab)' }),
		).toBeInTheDocument();
	});

	it('PDF copy names the cover letter and its tab', async () => {
		mount(res({ latest: version({ approvedAt: 5 }) }), {
			'GET /api/pdf/status': () => ({ available: true }),
			'POST /api/versions/50/pdf': () => json(409, { error: 'profile_changed' }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Make PDF' }));
		expect(
			await screen.findByText(
				'Your profile changed since this was approved. Approve it again in the Cover letter tab to make a new PDF.',
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole('link', { name: 'Open print page (opens in a new tab)' }),
		).toHaveAttribute('target', '_blank');
	});

	it('the marked copy of the opening is hidden from screen readers; the box has the text', async () => {
		const text = 'My Kubernetes work';
		mount(
			res({
				latest: version({
					content: { opening: text, proofs: [], close: 'Thanks' },
					review: review({ opening: { text, issues: [], fromJob: ['Kubernetes'] } }),
				}),
			}),
		);
		const mark = await screen.findByText('Kubernetes', { selector: 'mark' });
		expect(mark.closest('[aria-hidden="true"]')).not.toBeNull();
		expect(screen.getByRole('textbox', { name: 'Opening' })).toHaveValue(text);
	});

	it('Restore makes the restored copy the current version', async () => {
		const old = version({ id: 49, n: 1, content: { opening: 'Old', proofs: [], close: 'Bye' } });
		const latest = version({ id: 50, n: 2 });
		const calls = mount(res({ latest, versions: [latest, old] }), {
			'GET /api/versions/49': () => old,
			'POST /api/versions/49/restore': () =>
				version({ id: 51, n: 3, cause: 'restore', restoredFrom: 1, content: old.content }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Versions (2)' }));
		await userEvent.click(screen.getByRole('button', { name: 'Open' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Restore' }));
		expect(await screen.findByText('Restored as v3')).toBeInTheDocument();
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/versions/49/restore']);
		expect(screen.getByRole('textbox', { name: 'Opening' })).toHaveValue('Old');
		expect(screen.getByRole('button', { name: 'Versions (3)' })).toBeInTheDocument();
	});

	it('a draft refused as already running shows it running; no_profile shows the import link', async () => {
		mount(res({ latest: version() }), {
			'POST /api/jobs/7/cover/draft': () => json(409, { error: 'conflict' }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'More cover letter actions' }));
		await redraft();
		expect(await screen.findByText('Drafting your cover letter…')).toBeInTheDocument();
	});

	it('a draft refused for no profile shows Import your resume first', async () => {
		mount(res(), {
			'POST /api/jobs/7/cover/draft': () => json(409, { error: 'no_profile' }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Draft cover letter' }));
		expect(await screen.findByRole('link', { name: 'Import your resume first' })).toHaveAttribute(
			'href',
			'/profile',
		);
	});
});
