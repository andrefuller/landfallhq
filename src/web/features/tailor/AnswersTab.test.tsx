import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnswersResponse, AnswersReview, AnswersView } from '../../../shared/answers';
import { json, mockRoutes } from '../../test-api';
import { AnswersTab } from './AnswersTab';

const std = [
	{ key: 'workAuthorization' as const, label: 'Work authorization', text: 'US citizen' },
	{ key: 'salary' as const, label: 'Salary expectations', text: '$150k' },
];
const review = (over: Partial<AnswersReview> = {}): AnswersReview => ({
	written: [],
	blocking: 0,
	...over,
});
const version = (over: Partial<AnswersView> = {}): AnswersView => ({
	id: 60,
	kind: 'answers',
	n: 1,
	cause: 'ai',
	restoredFrom: null,
	createdAt: 1,
	approvedAt: null,
	hasPdf: false,
	content: { factual: std, written: [] },
	review: review(),
	...over,
});
const res = (over: Partial<AnswersResponse> = {}): AnswersResponse => ({
	generating: false,
	error: null,
	noProfile: false,
	standard: std,
	latest: null,
	versions: [],
	...over,
});
const BAD = 'Led a Kubernetes migration';
const blocked = (): AnswersView =>
	version({
		content: {
			factual: std,
			written: [{ question: 'Tell us about you', kind: 'about_me', text: BAD, factIds: [] }],
		},
		review: review({ written: [{ issues: [{ kind: 'uncited' }], fromJob: [] }], blocking: 1 }),
	});
const echo = (b: unknown) => (b as { content: AnswersView['content'] }).content;

function mount(r: AnswersResponse, routes: Record<string, (b: unknown) => unknown> = {}) {
	const calls = mockRoutes({ 'GET /api/jobs/7/answers': () => r, ...routes });
	render(
		<MemoryRouter>
			<AnswersTab jobId={7} />
		</MemoryRouter>,
	);
	return calls;
}

afterEach(() => vi.useRealTimers());

describe('AnswersTab', () => {
	it('shows the stored standard answers before any version, with a link to edit them', async () => {
		mount(res());
		expect(await screen.findByText('US citizen')).toBeInTheDocument();
		expect(screen.getByText('$150k')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Copy Work authorization' })).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Edit standard answers' })).toHaveAttribute(
			'href',
			'/settings/answers',
		);
		expect(screen.getByRole('button', { name: 'Use standard answers only' })).toBeInTheDocument();
	});

	it('before a version exists the standard answers are read-only, with the note, and Copy works', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
		mount(res());
		await screen.findByText('US citizen');
		expect(screen.queryByDisplayValue('US citizen')).toBeNull();
		expect(screen.getAllByRole('textbox').map((t) => t.getAttribute('aria-label'))).toEqual([
			'Questions',
		]);
		expect(
			screen.getByText(/Draft answers or use your standard answers to edit them for this job/),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Copy Work authorization' }));
		expect(writeText).toHaveBeenCalledWith('US citizen');
	});

	it('Draft answers posts the pasted questions', async () => {
		const calls = mount(res(), {
			'POST /api/jobs/7/answers/draft': () => json(202, { generating: true }),
		});
		await userEvent.type(await screen.findByRole('textbox', { name: 'Questions' }), 'Why us?');
		await userEvent.click(screen.getByRole('button', { name: 'Draft answers' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			url: '/api/jobs/7/answers/draft',
			body: { questions: 'Why us?' },
		});
		expect(await screen.findByText('Drafting your answers…')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Drafting answers…' })).toBeDisabled();
	});

	it('Use standard answers only posts /standard and shows the version', async () => {
		const calls = mount(res(), { 'POST /api/jobs/7/answers/standard': () => json(201, version()) });
		await userEvent.click(await screen.findByRole('button', { name: 'Use standard answers only' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(await screen.findByRole('button', { name: 'Approve answers' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Use standard answers only' })).toBeNull();
	});

	it('a 409 no_standard_answers asks them to add them in Settings', async () => {
		mount(res(), {
			'POST /api/jobs/7/answers/standard': () => json(409, { error: 'no_standard_answers' }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Use standard answers only' }));
		expect(
			await screen.findByText('Add your standard answers in Settings first'),
		).toBeInTheDocument();
	});

	it('hides Use standard answers only when none are stored', async () => {
		mount(res({ standard: [] }));
		await screen.findByRole('button', { name: 'Draft answers' });
		expect(screen.queryByRole('button', { name: 'Use standard answers only' })).toBeNull();
	});

	it('a why_here answer marks its job terms, and about_me issues use the default wording', async () => {
		const text = 'I like your kubernetes work';
		mount(
			res({
				latest: version({
					content: {
						factual: std,
						written: [
							{ question: 'Why us?', kind: 'why_here', text, factIds: [] },
							{ question: 'Tell me about yourself', kind: 'about_me', text: 'x', factIds: [] },
						],
					},
					review: review({
						written: [
							{
								issues: [{ kind: 'bad_span', term: '5 years', months: 50 }],
								fromJob: ['Kubernetes'],
							},
							{ issues: [{ kind: 'bad_span', term: '9 years', months: 93 }], fromJob: [] },
						],
						blocking: 2,
					}),
				}),
			}),
		);
		await screen.findByRole('button', { name: 'Approve answers' });
		expect([...document.querySelectorAll('mark[data-from-job]')].map((m) => m.textContent)).toEqual(
			['kubernetes'],
		);
		expect(screen.getByText('Why here')).toBeInTheDocument();
		expect(screen.getByText('About you')).toBeInTheDocument();
		expect(
			screen.getByText('"5 years" is longer than your time in your roles (about 4 years)'),
		).toBeInTheDocument();
		expect(
			screen.getByText('"9 years" is longer than your time in the cited roles (about 7 years)'),
		).toBeInTheDocument();
	});

	it('editing a factual answer and saving posts the edited factual text; settings is not called', async () => {
		const calls = mount(res({ latest: version() }), {
			'POST /api/versions/60/save': (b) => version({ id: 61, n: 2, content: echo(b) }),
		});
		const field = await screen.findByDisplayValue('$150k');
		await userEvent.clear(field);
		await userEvent.type(field, '$160k');
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/versions/60/save' });
		expect(echo(calls[0]?.body).factual).toEqual([std[0], { ...std[1], text: '$160k' }]);
		expect(calls.some((c) => c.url.includes('/api/settings'))).toBe(false);
	});

	it("a blocked answer offers Remove and It's true; It's true posts a parentless bullet and re-cites", async () => {
		const calls = mount(res({ latest: blocked() }), {
			'POST /api/profile/facts': () => ({ id: 99 }),
			'POST /api/versions/60/save': (b) => version({ id: 61, n: 2, content: echo(b) }),
		});
		expect(await screen.findByText('Not traced to your profile')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: "It's true, add to profile" }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			url: '/api/profile/facts',
			body: { draft: { kind: 'bullet', text: BAD } },
		});
		expect(calls[0]?.body).not.toHaveProperty('parentId');
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		await waitFor(() => expect(calls).toHaveLength(2));
		expect(echo(calls[1]?.body).written).toEqual([
			{ question: 'Tell us about you', kind: 'about_me', text: BAD, factIds: [99] },
		]);
	});

	it('editing one blocked answer keeps the other blocked; Remove drops only its own issue', async () => {
		mount(
			res({
				latest: version({
					content: {
						factual: std,
						written: [
							{ question: 'Q1', kind: 'about_me', text: 'one', factIds: [] },
							{ question: 'Q2', kind: 'about_me', text: 'two', factIds: [] },
						],
					},
					review: review({
						written: [
							{ issues: [{ kind: 'uncited' }], fromJob: [] },
							{ issues: [{ kind: 'stock_phrase', term: 'passionate' }], fromJob: [] },
						],
						blocking: 2,
					}),
				}),
			}),
		);
		expect(await screen.findByText('2 issues to resolve')).toBeInTheDocument();
		await userEvent.type(screen.getByRole('textbox', { name: 'Answer 1' }), '!');
		expect(screen.getByText('1 issue to resolve')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Approve answers' })).toBeDisabled();
		// Removing the edited (now clean) answer's neighbour: the first Remove is on the stock-phrase row.
		await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
		expect(screen.queryByText('"passionate" is a stock phrase')).toBeNull();
		expect(screen.getByRole('textbox', { name: 'Answer 1' })).toHaveValue('one!');
		expect(screen.queryByText('Not traced to your profile')).toBeNull();
	});

	it('Draft again asks first when there are unsaved edits, and does nothing if they keep them', async () => {
		const calls = mount(
			res({
				latest: version({
					content: {
						factual: std,
						written: [{ question: 'Why us?', kind: 'why_here', text: 'one', factIds: [] }],
					},
					review: review({ written: [{ issues: [], fromJob: [] }] }),
				}),
			}),
			{ 'POST /api/jobs/7/answers/draft': () => json(202, { generating: true }) },
		);
		await userEvent.type(await screen.findByRole('textbox', { name: 'Answer 1' }), '!');
		await userEvent.type(screen.getByRole('textbox', { name: 'Questions' }), 'Why us?');
		const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
		await userEvent.click(screen.getByRole('button', { name: 'More answers actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again' }));
		expect(ask).toHaveBeenCalledWith('Draft again? Your unsaved edits will be replaced.');
		expect(calls.some((c) => c.url === '/api/jobs/7/answers/draft')).toBe(false);
		expect(screen.getByRole('textbox', { name: 'Answer 1' })).toHaveValue('one!');
		ask.mockRestore();
	});

	it('Keep this phrase clears only that answer, and uncited offers no keep button', async () => {
		mount(
			res({
				latest: version({
					content: {
						factual: std,
						written: [
							{ question: 'Q1', kind: 'about_me', text: 'one', factIds: [] },
							{ question: 'Q2', kind: 'about_me', text: 'two', factIds: [] },
						],
					},
					review: review({
						written: [
							{ issues: [{ kind: 'uncited' }], fromJob: [] },
							{ issues: [{ kind: 'stock_phrase', term: 'passionate' }], fromJob: [] },
						],
						blocking: 2,
					}),
				}),
			}),
		);
		expect(await screen.findByText('2 issues to resolve')).toBeInTheDocument();
		expect(screen.getAllByRole('button', { name: 'Keep this phrase' })).toHaveLength(1);
		expect(screen.queryByRole('button', { name: 'Not a claim, keep it' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Keep this phrase' }));
		expect(screen.getByText('1 issue to resolve')).toBeInTheDocument();
		expect(screen.getByText('"passionate" kept')).toBeInTheDocument();
	});

	it('removing a row keeps the remaining rows with their own issues', async () => {
		mount(
			res({
				latest: version({
					content: {
						factual: std,
						written: [
							{ question: 'Q1', kind: 'about_me', text: 'one', factIds: [] },
							{ question: 'Q2', kind: 'about_me', text: 'two', factIds: [] },
						],
					},
					review: review({
						written: [
							{ issues: [{ kind: 'uncited' }], fromJob: [] },
							{ issues: [{ kind: 'stock_phrase', term: 'passionate' }], fromJob: [] },
						],
						blocking: 2,
					}),
				}),
			}),
		);
		await userEvent.click(
			(await screen.findAllByRole('button', { name: 'Remove' }))[0] as HTMLElement,
		);
		expect(screen.getByText('"passionate" is a stock phrase')).toBeInTheDocument();
		expect(screen.getByText('1 issue to resolve')).toBeInTheDocument();
	});

	it('a 409 blocked response shows the returned review', async () => {
		const still = review({
			written: [{ issues: [{ kind: 'stock_phrase', term: 'passionate' }], fromJob: [] }],
			blocking: 1,
		});
		mount(
			res({
				latest: version({
					content: {
						factual: std,
						written: [{ question: 'Q', kind: 'about_me', text: 'hi', factIds: [] }],
					},
					review: review({ written: [{ issues: [], fromJob: [] }] }),
				}),
			}),
			{ 'POST /api/versions/60/approve': () => json(409, { error: 'blocked', review: still }) },
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Approve answers' }));
		expect(await screen.findByText('"passionate" is a stock phrase')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Approve answers' })).toBeDisabled();
	});

	it('approve posts the edited content and shows Approved', async () => {
		const calls = mount(res({ latest: version() }), {
			'POST /api/versions/60/approve': (b) =>
				version({ id: 61, n: 2, approvedAt: 5, content: echo(b) }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Approve answers' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(await screen.findByText('Approved v2')).toBeInTheDocument();
	});

	it('each written answer has a Copy button, and the version has a print link', async () => {
		mount(res({ latest: blocked() }));
		expect(await screen.findByRole('button', { name: 'Copy answer 1' })).toBeInTheDocument();
		const link = screen.getByRole('link', { name: 'Open print page (opens in a new tab)' });
		expect(link).toHaveAttribute('href', '/api/versions/60/print');
		expect(link).toHaveAttribute('target', '_blank');
		expect(link).toHaveAttribute('rel', 'noopener noreferrer');
	});

	it('the latest version says Edit; an older one opens read-only with a note by Approve', async () => {
		const old = version({ id: 59, n: 1 });
		const latest = version({ id: 60, n: 2 });
		mount(res({ latest, versions: [latest, old] }), { 'GET /api/versions/59': () => old });
		await userEvent.click(await screen.findByRole('button', { name: 'Versions (2)' }));
		expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Open' }));
		expect(
			await screen.findByText('Viewing v1 read-only. Choose Back to approve v2.'),
		).toBeInTheDocument();
	});

	it('noProfile shows Import your resume first', async () => {
		mount(res({ noProfile: true }));
		expect(await screen.findByRole('link', { name: 'Import your resume first' })).toHaveAttribute(
			'href',
			'/profile',
		);
	});

	it('while drafting it polls, and the drafted version replaces the empty state', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let state = res({ generating: true });
		mount(state, { 'GET /api/jobs/7/answers': () => state });
		expect(await screen.findByText('Drafting your answers…')).toBeInTheDocument();
		state = res({ latest: blocked(), versions: [blocked()] });
		// The poll starts in an effect after the banner shows: move the clock once it exists.
		await waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
		vi.advanceTimersByTime(2000);
		expect(await screen.findByRole('textbox', { name: 'Answer 1' })).toHaveValue(BAD);
		expect(screen.queryByText('Drafting your answers…')).toBeNull();
	});

	it('a poll that fails says so, and a later poll that works clears it', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let reply: () => unknown = () => res({ generating: true });
		mount(res(), { 'GET /api/jobs/7/answers': () => reply() });
		expect(await screen.findByText('Drafting your answers…')).toBeInTheDocument();
		reply = () => json(500, { error: 'unknown' });
		await waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
		vi.advanceTimersByTime(2000);
		expect(await screen.findByText("Couldn't load the answers.")).toBeInTheDocument();
		reply = () => res({ generating: true });
		vi.advanceTimersByTime(2000);
		await waitFor(() => expect(screen.queryByText("Couldn't load the answers.")).toBeNull());
	});

	it('Draft again with no questions pasted says what to do', async () => {
		const calls = mount(res({ latest: version() }));
		await userEvent.click(await screen.findByRole('button', { name: 'More answers actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again' }));
		expect(
			await screen.findByText('Paste the questions to draft answers to first.'),
		).toBeInTheDocument();
		expect(calls).toHaveLength(0);
	});

	it('a 409 blocked approve keeps edits made while it was on its way', async () => {
		const two = version({
			content: {
				factual: std,
				written: [
					{ question: 'Q1', kind: 'about_me', text: 'one', factIds: [10] },
					{ question: 'Q2', kind: 'about_me', text: 'two', factIds: [11] },
				],
			},
			review: review({
				written: [
					{ issues: [], fromJob: [] },
					{ issues: [], fromJob: [] },
				],
			}),
		});
		const still = review({
			written: [
				{ issues: [{ kind: 'unknown_term', term: 'one' }], fromJob: [] },
				{ issues: [], fromJob: [] },
			],
			blocking: 1,
		});
		let answer: (r: Response) => void = () => {};
		mount(res({ latest: two }), {
			'POST /api/versions/60/approve': () =>
				new Promise<Response>((resolve) => {
					answer = resolve;
				}),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Approve answers' }));
		await userEvent.type(screen.getByRole('textbox', { name: 'Answer 2' }), ' more');
		answer(json(409, { error: 'blocked', review: still }));
		expect(await screen.findByText('"one" isn\'t in your profile')).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: 'Answer 2' })).toHaveValue('two more');
		expect(screen.getByRole('textbox', { name: 'Answer 1' })).toHaveValue('one');
	});

	it('the print link says it shows the saved version while there are unsaved edits', async () => {
		mount(res({ latest: blocked() }));
		const note = "The print page shows the saved version. Your unsaved edits aren't in it.";
		await screen.findByRole('textbox', { name: 'Answer 1' });
		expect(screen.queryByText(note)).toBeNull();
		await userEvent.type(screen.getByRole('textbox', { name: 'Answer 1' }), '!');
		expect(screen.getByText(note)).toBeInTheDocument();
	});

	it('Use standard answers only while a draft is running shows the draft running', async () => {
		mount(res(), {
			'POST /api/jobs/7/answers/standard': () => json(409, { error: 'conflict' }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Use standard answers only' }));
		expect(await screen.findByText('Drafting your answers…')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('the marked copy of a why-here answer is hidden from screen readers', async () => {
		const text = 'Your Kubernetes platform';
		mount(
			res({
				latest: version({
					content: {
						factual: std,
						written: [{ question: 'Why us?', kind: 'why_here', text, factIds: [] }],
					},
					review: review({ written: [{ issues: [], fromJob: ['Kubernetes'] }] }),
				}),
			}),
		);
		const mark = await screen.findByText('Kubernetes', { selector: 'mark' });
		expect(mark.closest('[aria-hidden="true"]')).not.toBeNull();
	});
});
