import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { JobListItem, StatusRow } from '../../shared/api';
import { PREFETCH_FRESH_MS } from '../features/jobs/prefetch';
import { JOB_MORPH } from '../features/jobs/useJobMorph';
import { Announcer } from '../features/moments/announce';
import { OFFER_MS } from '../features/moments/FlagRaised';
import { LANDFALL_MS } from '../features/moments/Landfall';
import { wrapUpItem } from '../features/wrapup/fixtures';
import { MORPH_WAIT_MS } from '../lib/useRowMorph';
import { Pipeline } from './Pipeline';

const motion = vi.hoisted(() => ({ still: false }));
vi.mock('motion/react', async (original) => ({
	...(await original<typeof import('motion/react')>()),
	useReducedMotion: () => motion.still,
}));

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});

const st = (id: number, label: string, role: string | null, extra: Partial<StatusRow> = {}) => ({
	id,
	label,
	role,
	position: id,
	isEnd: false,
	hidden: false,
	...extra,
});
const saved = st(1, 'Saved', 'saved');
const applied = st(2, 'Applied', 'applied');
const screen_ = st(3, 'Recruiter Screen', 'screen');
const secret = st(4, 'Secret Stage', null, { hidden: true });
const rejected = st(5, 'Rejected', 'rejected', { isEnd: true });
const statuses: StatusRow[] = [saved, applied, screen_, secret, rejected];

function job(id: number, title: string, status: StatusRow, extra: Partial<JobListItem> = {}) {
	return {
		id,
		companyId: id,
		title,
		location: 'NYC',
		workMode: 'hybrid',
		salaryMin: null,
		salaryMax: null,
		description: null,
		applyMethod: 'web',
		applyTarget: 'https://acme.test/apply',
		source: null,
		sourceUrl: null,
		mustHaves: [],
		niceToHaves: [],
		fitScore: null,
		fitBreakdown: null,
		fitScoredAt: null,
		statusId: status.id,
		createdAt: 0,
		updatedAt: 0,
		lastActivityAt: 0,
		status,
		company: { id, name: `Co${id}`, logoUrl: null },
		nextStep: null,
		people: [],
		lastContact: '2026-11-01',
		daysQuiet: 1,
		closedOn: status.isEnd ? '2026-11-01' : null,
		...extra,
	} as JobListItem;
}

type Calls = { method: string; url: string; body: unknown }[];

// The server allows a plain move to Applied only when a DOL row already records the application.
const useFlow = () => json(409, { error: 'use_applied_flow' });

function mockApi(
	jobs: JobListItem[],
	onApplied: () => Response = () => json(200, { ok: true }),
	onMoveToApplied: () => Response = useFlow,
	later: JobListItem[] = [],
	settings: object = {},
) {
	const calls: Calls = [];
	let lists = 0;
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = String(input);
		const method = init?.method ?? 'GET';
		if (method !== 'GET') calls.push({ method, url, body: JSON.parse(String(init?.body)) });
		if (url === '/api/jobs' && method === 'GET')
			return json(200, { jobs: lists++ > 0 ? [...jobs, ...later] : jobs });
		if (url === '/api/statuses') return json(200, { statuses });
		if (url === '/api/settings')
			return json(200, { dol: { timeZone: 'America/New_York' }, ...settings });
		if (url.endsWith('/applied')) return onApplied();
		if (url.endsWith('/status') && JSON.parse(String(init?.body)).statusId === applied.id)
			return onMoveToApplied();
		const detail = /^\/api\/jobs\/(\d+)$/.exec(url);
		if (detail && method === 'GET') {
			const found = [...jobs, ...later].find((j) => j.id === Number(detail[1]));
			return json(200, { ...found, history: [], contacts: [], interactions: [], tasks: [] });
		}
		if (/^\/api\/companies\/\d+$/.test(url) && method === 'GET')
			return json(200, {
				id: 1,
				name: 'Co',
				website: null,
				websiteSource: null,
				size: null,
				industry: null,
				description: null,
				editedFields: [],
				logoUrl: null,
				fetchedAt: null,
				fetchError: null,
			});
		if (url.endsWith('/interviews')) return json(200, { interviews: [] });
		return json(200, {});
	});
	return calls;
}

function Search() {
	return <output data-testid="search">{useLocation().search}</output>;
}

function mount(path: string | { pathname: string; search: string; state?: unknown } = '/pipeline') {
	render(
		<MemoryRouter initialEntries={[path]}>
			<Pipeline />
			<Search />
		</MemoryRouter>,
	);
}

async function chooseStatus(
	jobTitle: string,
	label: string,
	user: Pick<typeof userEvent, 'click'> = userEvent,
) {
	await user.click(await screen.findByRole('button', { name: `Change status for ${jobTitle}` }));
	await user.click(await screen.findByRole('menuitem', { name: label }));
}

/** Fake timers that still let userEvent and findBy run: the moments are timed, not waited for. */
function fakeTime() {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const closedSwitch = () => screen.getByRole('switch', { name: /^Show closed/ });

/** The browser's Back, and where the router is. */
function History() {
	const navigate = useNavigate();
	const l = useLocation();
	return (
		<>
			<button type="button" onClick={() => navigate(-1)}>
				Browser back
			</button>
			<button type="button" onClick={() => navigate(1)}>
				Browser forward
			</button>
			<output data-testid="at">{l.pathname + l.search}</output>
		</>
	);
}

/** What carries the shared name: `li#7` for job 7's row, `article` for the job's page. */
const morphing = () =>
	Array.from(document.querySelectorAll<HTMLElement>('li, article'))
		.filter((el) => el.style.viewTransitionName === JOB_MORPH)
		.map((el) => (el.dataset.jobId ? `li#${el.dataset.jobId}` : el.tagName.toLowerCase()));

/**
 * A stand-in for the browser's view transitions (jsdom has none): it notes what carries the
 * shared name when the old view is captured and when the new one is, as the browser would.
 */
function fakeViewTransitions() {
	const seen: { old: string[]; new: string[] }[] = [];
	/** What the job page showed when each new view was captured: its title, or "Loading…". */
	const pages: (string | null)[] = [];
	/** Whether the job page had its company card when each new view was captured. */
	const cards: boolean[] = [];
	const start = vi.fn((update: () => Promise<void> | void) => {
		const shot = { old: morphing(), new: [] as string[] };
		seen.push(shot);
		const done = Promise.resolve()
			.then(update)
			.then(() => {
				shot.new = morphing();
				const article = document.querySelector('article');
				cards.push(!!article?.querySelector('section[aria-label="Company"]'));
				pages.push(
					article && /Loading…/.test(article.textContent ?? '')
						? 'Loading…'
						: (article?.querySelector('h1')?.textContent ?? null),
				);
			});
		return { finished: done, ready: done, updateCallbackDone: done, skipTransition: () => {} };
	});
	Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
	return { start, seen, pages, cards };
}

/**
 * Holds one GET until `release()`, as a slow server would; the rest answers as before.
 * `fail`: the held answer is an error.
 */
function hold(url: string) {
	const answer = vi.mocked(fetch).getMockImplementation();
	let release: () => void = () => {};
	const held = new Promise<void>((r) => {
		release = r;
	});
	let failing = false;
	vi.mocked(fetch).mockImplementation(async (input, init) => {
		if (String(input) === url && (init?.method ?? 'GET') === 'GET') {
			await held;
			if (failing) return new Response(null, { status: 500 });
		}
		return (answer as typeof fetch)(input, init);
	});
	return {
		release,
		fail: () => {
			failing = true;
			release();
		},
	};
}

describe('growing a row into its job page', () => {
	afterEach(() => {
		delete (document as { startViewTransition?: unknown }).startViewTransition;
		motion.still = false;
	});

	it('opening a job morphs its row into the page, and ← Pipeline morphs the page back into the row', async () => {
		const { start, seen } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied), job(2, 'Other Job', applied)]);
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		const page = await screen.findByRole('article', { name: 'Staff Engineer' });
		expect(start).toHaveBeenCalledTimes(1);
		// Only the clicked row is named in the old view; only the page in the new one.
		await waitFor(() => expect(seen[0]).toEqual({ old: ['li#1'], new: ['article'] }));
		await waitFor(() => expect(within(page).getByRole('heading', { level: 1 })).toHaveFocus());

		await userEvent.click(within(page).getByRole('button', { name: '← Pipeline' }));
		await screen.findByRole('heading', { name: 'Pipeline' });
		expect(start).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(seen[1]).toEqual({ old: ['article'], new: ['li#1'] }));
		// Once it has played, the row gives the name up, and focus is back on it.
		await waitFor(() => expect(morphing()).toEqual([]));
		expect(screen.getByRole('button', { name: /^Staff Engineer/ })).toHaveFocus();
	});

	const backAt = (entries: string[]) =>
		render(
			<MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
				<Pipeline />
				<History />
			</MemoryRouter>,
		);

	it("the browser's Back shrinks the page back into its row too", async () => {
		const { start, seen } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied), job(2, 'Other Job', applied)]);
		backAt(['/', '/pipeline']);
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		await screen.findByRole('article', { name: 'Staff Engineer' });
		await waitFor(() => expect(seen[0]?.new).toEqual(['article']));

		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await screen.findByRole('heading', { name: 'Pipeline' });
		expect(start).toHaveBeenCalledTimes(2);
		// The page was still up when the browser captured the old view; the row has the name after.
		await waitFor(() => expect(seen[1]).toEqual({ old: ['article'], new: ['li#1'] }));
		expect(screen.getByTestId('at')).toHaveTextContent(/^\/pipeline$/);
		await waitFor(() => expect(morphing()).toEqual([]));
		expect(screen.queryByRole('article')).toBeNull();
		expect(screen.getByRole('button', { name: /^Staff Engineer/ })).toHaveFocus();
	});

	it("the browser's Forward grows the row back into the page", async () => {
		const { start, seen } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied), job(2, 'Other Job', applied)]);
		backAt(['/', '/pipeline']);
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		await screen.findByRole('article', { name: 'Staff Engineer' });
		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await screen.findByRole('heading', { name: 'Pipeline' });
		await waitFor(() => expect(morphing()).toEqual([]));

		await userEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
		const page = await screen.findByRole('article', { name: 'Staff Engineer' });
		expect(start).toHaveBeenCalledTimes(3);
		// The list was still up when the browser captured the old view, the row named in it.
		await waitFor(() => expect(seen[2]).toEqual({ old: ['li#1'], new: ['article'] }));
		expect(screen.getByTestId('at')).toHaveTextContent('/pipeline?job=1');
		await waitFor(() => expect(within(page).getByRole('heading', { level: 1 })).toHaveFocus());
	});

	it('the row grows into the loaded page, not its "Loading…" state', async () => {
		const { seen, pages } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		const slow = hold('/api/jobs/1');
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		// The page is up, loading: the browser hasn't captured the new view yet.
		await screen.findByRole('article');
		await act(async () => new Promise((r) => setTimeout(r, 200)));
		expect(pages).toEqual([]);
		slow.release();
		await waitFor(() => expect(pages).toEqual(['Staff Engineer']));
		expect(seen[0]).toEqual({ old: ['li#1'], new: ['article'] });
		await waitFor(() =>
			expect(screen.getByRole('heading', { level: 1, name: 'Staff Engineer' })).toHaveFocus(),
		);
	});

	it("the browser's Forward grows into the loaded page too", async () => {
		const { pages } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		backAt(['/', '/pipeline']);
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		await screen.findByRole('article', { name: 'Staff Engineer' });
		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await screen.findByRole('heading', { name: 'Pipeline' });
		const slow = hold('/api/jobs/1');
		await userEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
		await act(async () => new Promise((r) => setTimeout(r, 200)));
		expect(pages).toHaveLength(2);
		slow.release();
		await waitFor(() => expect(pages).toEqual(['Staff Engineer', null, 'Staff Engineer']));
	});

	it('a job that fails to load is captured with its error, without waiting out the cap', async () => {
		const { pages } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		const slow = hold('/api/jobs/1');
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		await screen.findByRole('article');
		const at = Date.now();
		slow.fail();
		await waitFor(() => expect(pages).toHaveLength(1));
		expect(Date.now() - at).toBeLessThan(MORPH_WAIT_MS / 2);
		expect(pages[0]).not.toBe('Loading…');
		expect(
			within(screen.getByRole('article')).getByText(/Couldn.t load this job/),
		).toBeInTheDocument();
	});

	it(`a job slower than ${MORPH_WAIT_MS} ms still opens: the morph stops waiting at the cap`, async () => {
		const { pages } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		const slow = hold('/api/jobs/1');
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		await waitFor(() => expect(pages).toEqual(['Loading…']), { timeout: MORPH_WAIT_MS + 500 });
		slow.release();
		expect(
			await screen.findByRole('heading', { level: 1, name: 'Staff Engineer' }),
		).toBeInTheDocument();
	});

	it("doesn't wait for the job's interviews: they fill in after the morph", async () => {
		const { pages } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		const slow = hold('/api/jobs/1/interviews');
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		// The job is drawn and captured while its interviews are still out.
		await waitFor(() => expect(pages).toEqual(['Staff Engineer']));
		slow.release();
		await screen.findByRole('article', { name: 'Staff Engineer' });
	});

	/** The GETs of one job's own detail so far. */
	const jobReads = (id: number) =>
		vi
			.mocked(fetch)
			.mock.calls.filter(
				([url, init]) => String(url) === `/api/jobs/${id}` && (init?.method ?? 'GET') === 'GET',
			).length;

	it('pressing a row starts loading its job, and the page uses that read', async () => {
		fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		mount();
		const row = await screen.findByRole('button', { name: /^Staff Engineer/ });
		fireEvent.pointerDown(row);
		// Asked for as the press begins, before the click lands.
		expect(jobReads(1)).toBe(1);
		await userEvent.click(row);
		await screen.findByRole('heading', { level: 1, name: 'Staff Engineer' });
		expect(jobReads(1)).toBe(1);
	});

	it('a press long before the click (or a save since) reads the job again', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			fakeViewTransitions();
			mockApi([job(1, 'Staff Engineer', applied)]);
			mount();
			const row = await screen.findByRole('button', { name: /^Staff Engineer/ });
			fireEvent.pointerDown(row);
			await act(async () => vi.advanceTimersByTime(PREFETCH_FRESH_MS + 1));
			fireEvent.click(row);
			await screen.findByRole('heading', { level: 1, name: 'Staff Engineer' });
			expect(jobReads(1)).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});

	/**
	 * Watches the page: true if the job's title was ever on screen without its company card above
	 * it (the card arriving later would push Fit and the rest down).
	 */
	function titleWithoutCard() {
		let seen = false;
		const check = () => {
			const article = document.querySelector('article');
			const titled = article?.querySelector('h1')?.textContent === 'Staff Engineer';
			if (titled && !article?.querySelector('section[aria-label="Company"]')) seen = true;
		};
		const watch = new MutationObserver(check);
		watch.observe(document.body, { childList: true, subtree: true, characterData: true });
		return () => {
			watch.disconnect();
			return seen;
		};
	}

	/** As on a screen 1280px or wider, where the job, with its company card, is the opening view. */
	function wide() {
		const real = window.matchMedia;
		window.matchMedia = (q: string) => ({ ...real(q), matches: q === '(min-width: 80rem)' });
		onTestFinished(() => {
			window.matchMedia = real;
		});
	}

	it('the job page first draws with its company card in place, so nothing below it jumps', async () => {
		wide();
		const { pages, cards } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		const slow = hold('/api/companies/1');
		const stop = titleWithoutCard();
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		// The job is in, its company isn't: the page waits rather than drawing without the card.
		await act(async () => new Promise((r) => setTimeout(r, 200)));
		expect(screen.queryByRole('heading', { level: 1, name: 'Staff Engineer' })).toBeNull();
		slow.release();
		const page = await screen.findByRole('article', { name: 'Staff Engineer' });
		expect(within(page).getByRole('region', { name: 'Company' })).toBeInTheDocument();
		expect(stop()).toBe(false);
		// The row grew into the page with the card in it.
		await waitFor(() => expect(pages).toEqual(['Staff Engineer']));
		expect(cards).toEqual([true]);
	});

	/** The GETs of one path so far. */
	const reads = (path: string) =>
		vi
			.mocked(fetch)
			.mock.calls.filter(([url, init]) => String(url) === path && (init?.method ?? 'GET') === 'GET')
			.length;

	it('pressing a row starts reading its company too, and the card uses that read', async () => {
		wide();
		fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		mount();
		const row = await screen.findByRole('button', { name: /^Staff Engineer/ });
		fireEvent.pointerDown(row);
		expect(reads('/api/companies/1')).toBe(1);
		await userEvent.click(row);
		const page = await screen.findByRole('article', { name: 'Staff Engineer' });
		expect(within(page).getByRole('region', { name: 'Company' })).toBeInTheDocument();
		await act(async () => new Promise((r) => setTimeout(r, 100)));
		expect(reads('/api/companies/1')).toBe(1);
	});

	it("a company that can't be read doesn't stop the job opening; its card says so", async () => {
		wide();
		fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		hold('/api/companies/1').fail();
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		const page = await screen.findByRole('article', { name: 'Staff Engineer' });
		expect(await within(page).findByText("Couldn't load the company.")).toBeInTheDocument();
	});

	it('Forward with Reduce Motion on shows the job at once, with no transition', async () => {
		motion.still = true;
		const { start } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		backAt(['/', '/pipeline']);
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		await screen.findByRole('article', { name: 'Staff Engineer' });
		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await screen.findByRole('heading', { name: 'Pipeline' });
		await userEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
		await screen.findByRole('article', { name: 'Staff Engineer' });
		expect(start).not.toHaveBeenCalled();
	});

	it('Back with Reduce Motion on shows the list at once, with no transition', async () => {
		motion.still = true;
		const { start } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		backAt(['/', '/pipeline']);
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		await screen.findByRole('article', { name: 'Staff Engineer' });
		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await screen.findByRole('heading', { name: 'Pipeline' });
		expect(screen.queryByRole('article')).toBeNull();
		expect(start).not.toHaveBeenCalled();
	});

	it('with Reduce Motion on, the job just opens: no transition, focus still on its title', async () => {
		motion.still = true;
		const { start } = fakeViewTransitions();
		mockApi([job(1, 'Staff Engineer', applied)]);
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		const page = await screen.findByRole('article', { name: 'Staff Engineer' });
		await waitFor(() => expect(within(page).getByRole('heading', { level: 1 })).toHaveFocus());
		expect(start).not.toHaveBeenCalled();
	});

	it('without view transitions in the browser, the job opens and closes as before', async () => {
		mockApi([job(1, 'Staff Engineer', applied)]);
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
		const page = await screen.findByRole('article', { name: 'Staff Engineer' });
		await waitFor(() => expect(within(page).getByRole('heading', { level: 1 })).toHaveFocus());
		await userEvent.click(within(page).getByRole('button', { name: '← Pipeline' }));
		await waitFor(() =>
			expect(screen.getByRole('button', { name: /^Staff Engineer/ })).toHaveFocus(),
		);
		expect(morphing()).toEqual([]);
	});
});

describe('Pipeline links', () => {
	it('Update this job opens the job with the pasted text already reading', async () => {
		const calls = mockApi([job(1, 'Linked Job', applied)]);
		mount({
			pathname: '/pipeline',
			search: '?job=1&update=1',
			state: { update: { text: 'Hi Alex, a new salary range' } },
		});
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'POST',
				url: '/api/jobs/1/update/read',
				body: { text: 'Hi Alex, a new salary range' },
			}),
		);
		await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?job=1$/));
	});

	it('?update=1 without the hand-off state opens nothing', async () => {
		const calls = mockApi([job(1, 'Linked Job', applied)]);
		mount('/pipeline?job=1&update=1');
		await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?job=1$/));
		expect(calls.filter((c) => c.url.endsWith('/update/read'))).toEqual([]);
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
	});

	it('?tailor=1 opens the job with its tailoring sheet and stays while it is open', async () => {
		mockApi([job(7, 'Linked Job', applied)]);
		mount('/pipeline?job=7&tailor=1');
		expect(
			await screen.findByRole('dialog', { name: 'Tailor · Co7, Linked Job' }),
		).toBeInTheDocument();
		expect(screen.getByTestId('search')).toHaveTextContent('?job=7&tailor=1');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?job=7$/));
	});

	it('closing the job drops its tab and tailoring from the URL', async () => {
		mockApi([job(7, 'Linked Job', applied)]);
		mount('/pipeline?job=7&tab=activity');
		const panel = await screen.findByRole('article', { name: 'Linked Job' });
		expect(await within(panel).findByRole('tab', { name: 'Activity' })).toHaveAttribute(
			'aria-selected',
			'true',
		);
		await userEvent.click(within(panel).getByRole('button', { name: '← Pipeline' }));
		await waitFor(() => expect(screen.getByTestId('search')).toBeEmptyDOMElement());
	});

	it('?job= opens that job, refetching when the list lacks it', async () => {
		mockApi([job(1, 'Other Job', applied)], undefined, undefined, [job(7, 'Linked Job', applied)]);
		mount('/pipeline?job=7');
		const panel = await screen.findByRole('article', { name: 'Linked Job' });
		expect(
			within(panel).getByRole('heading', { level: 1, name: 'Linked Job' }),
		).toBeInTheDocument();
		// Its status control waits for the refetched list.
		expect(
			await screen.findByRole('button', { name: 'Change status for Linked Job' }),
		).toBeInTheDocument();
	});

	describe('the browser Back button', () => {
		const mountAt = (entries: string[]) =>
			render(
				<MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
					<Pipeline />
					<History />
				</MemoryRouter>,
			);
		const at = () => screen.getByTestId('at').textContent;

		it('from a job opened on the list, Back returns to the list', async () => {
			mockApi([job(1, 'Staff Engineer', applied)]);
			mountAt(['/', '/pipeline']);
			await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
			await screen.findByRole('article', { name: 'Staff Engineer' });
			expect(at()).toBe('/pipeline?job=1');
			await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
			await waitFor(() => expect(at()).toBe('/pipeline'));
			expect(screen.queryByRole('article')).toBeNull();
			expect(screen.getByRole('heading', { name: 'Pipeline' })).toBeInTheDocument();
		});

		it('← Pipeline steps back to the list, so Back then leaves Pipeline', async () => {
			mockApi([job(1, 'Staff Engineer', applied)]);
			mountAt(['/', '/pipeline']);
			await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
			const page = await screen.findByRole('article', { name: 'Staff Engineer' });
			await userEvent.click(within(page).getByRole('button', { name: '← Pipeline' }));
			await waitFor(() => expect(at()).toBe('/pipeline'));
			await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
			await waitFor(() => expect(at()).toBe('/'));
		});

		it('after switching tabs on the job, ← Pipeline still steps back to the list', async () => {
			mockApi([job(1, 'Staff Engineer', applied)]);
			mountAt(['/', '/pipeline']);
			await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
			const page = await screen.findByRole('article', { name: 'Staff Engineer' });
			await userEvent.click(within(page).getByRole('tab', { name: 'People' }));
			await waitFor(() => expect(at()).toBe('/pipeline?job=1&tab=people'));
			await userEvent.click(within(page).getByRole('button', { name: '← Pipeline' }));
			await waitFor(() => expect(at()).toBe('/pipeline'));
			await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
			await waitFor(() => expect(at()).toBe('/'));
		});

		it('a job opened from a link elsewhere: ← Pipeline shows the list, and Back returns there', async () => {
			mockApi([job(1, 'Staff Engineer', applied)]);
			mountAt(['/', '/pipeline?job=1']);
			const page = await screen.findByRole('article', { name: 'Staff Engineer' });
			await userEvent.click(within(page).getByRole('button', { name: '← Pipeline' }));
			await waitFor(() => expect(at()).toBe('/pipeline'));
			await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
			await waitFor(() => expect(at()).toBe('/'));
		});

		it('back on the list, it is scrolled where it was', async () => {
			mockApi([job(1, 'Staff Engineer', applied)]);
			const scrollTo = vi.fn();
			vi.stubGlobal('scrollTo', scrollTo);
			Object.defineProperty(window, 'scrollY', { value: 640, configurable: true });
			mountAt(['/', '/pipeline']);
			await userEvent.click(await screen.findByRole('button', { name: /^Staff Engineer/ }));
			await screen.findByRole('article', { name: 'Staff Engineer' });
			await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
			await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(0, 640));
			vi.unstubAllGlobals();
			Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
		});
	});

	it('?add=1 opens the manual form', async () => {
		mockApi([job(1, 'Other Job', applied)]);
		mount('/pipeline?add=1');
		expect(await screen.findByRole('heading', { name: 'Add job' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Save job' })).toBeInTheDocument();
		expect(screen.getByTestId('search')).toHaveTextContent('');
		expect(screen.getByTestId('search').textContent).toBe('');
	});
});

describe('Pipeline', () => {
	it('shows a company logo image when there is one, initials otherwise', async () => {
		mockApi([
			job(1, 'With Logo', applied, {
				company: { id: 1, name: 'Northwind Ads', logoUrl: '/api/companies/1/logo?v=1' },
			}),
			job(2, 'No Logo', applied, { company: { id: 2, name: 'Acme', logoUrl: null } }),
		]);
		mount();
		await screen.findByText('With Logo');
		const logo = document.querySelector('img[src="/api/companies/1/logo?v=1"]');
		expect(logo).toHaveAttribute('alt', '');
		expect(screen.getByText('A')).toBeInTheDocument();
		expect(document.querySelectorAll('img')).toHaveLength(1);
	});

	it('groups jobs by status in position order and hides hidden statuses', async () => {
		mockApi([
			job(1, 'Screen Job', screen_),
			job(2, 'Applied Job', applied),
			job(3, 'Hidden Job', secret),
		]);
		mount();
		await screen.findByText('Applied Job');
		const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
		expect(heads).toEqual([
			expect.stringContaining('Saved'),
			expect.stringContaining('Applied'),
			expect.stringContaining('Recruiter Screen'),
		]);
		expect(screen.queryByText('Hidden Job')).toBeNull();
		expect(screen.queryByText(/Secret Stage/)).toBeNull();
	});

	it('starts saved and end-state groups collapsed', async () => {
		mockApi([
			job(1, 'Saved Job', saved),
			job(2, 'Rejected Job', rejected),
			job(3, 'Applied Job', applied),
		]);
		mount();
		await screen.findByText('Applied Job');
		expect(screen.queryByText('Saved Job')).toBeNull();
		expect(screen.queryByText('Rejected Job')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: /Saved/ }));
		expect(screen.getByText('Saved Job')).toBeInTheDocument();
	});

	it('one toggle collapses every group, then expands every group', async () => {
		mockApi([
			job(1, 'Saved Job', saved),
			job(2, 'Rejected Job', rejected),
			job(3, 'Applied Job', applied),
		]);
		mount();
		await screen.findByText('Applied Job');
		await userEvent.click(closedSwitch());
		// Applied is open, so the one toggle offers Collapse all, and there is no Expand all.
		expect(screen.queryByRole('button', { name: 'Expand all' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
		for (const t of ['Saved Job', 'Rejected Job', 'Applied Job'])
			expect(screen.queryByText(t)).toBeNull();
		expect(screen.queryByRole('button', { name: 'Collapse all' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
		for (const t of ['Saved Job', 'Rejected Job', 'Applied Job'])
			expect(screen.getByText(t)).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
		// One group can still be opened on its own afterwards.
		await userEvent.click(screen.getByRole('button', { name: /^Applied/ }));
		expect(screen.getByText('Applied Job')).toBeInTheDocument();
		expect(screen.queryByText('Saved Job')).toBeNull();
	});

	it('the toggle sits on the Show closed line', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		const toggle = screen.getByRole('button', { name: 'Collapse all' });
		expect(toggle.parentElement).toContainElement(closedSwitch());
	});

	it('collapsing one group shrinks it, then removes its rows', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		const head = screen.getByRole('button', { name: /^Applied\s*1$/ });
		await userEvent.click(head);
		expect(head).toHaveAttribute('aria-expanded', 'false');
		await waitFor(() => expect(screen.queryByText('Applied Job')).toBeNull());
	});

	it('a tapped group animates; Expand all and Collapse all do not', async () => {
		mockApi([job(1, 'Saved Job', saved), job(3, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		await userEvent.click(screen.getByRole('button', { name: /^Saved/ }));
		const body = (t: string) => screen.getByText(t).closest('[data-group-body]');
		expect(body('Saved Job')).toHaveAttribute('data-animate', 'true');
		expect(body('Applied Job')).toHaveAttribute('data-animate', 'false');
		await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
		await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
		expect(body('Saved Job')).toHaveAttribute('data-animate', 'false');
		expect(body('Applied Job')).toHaveAttribute('data-animate', 'false');
	});

	it('choosing Applied opens the applied dialog and posts date/method', async () => {
		const calls = mockApi([job(1, 'Saved Job', saved)]);
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /Saved/ }));
		await chooseStatus('Saved Job', 'Applied');
		const dialog = await screen.findByRole('dialog');
		const tried = { method: 'POST', url: '/api/jobs/1/status', body: { statusId: 2 } };
		expect(calls).toEqual([tried]);
		expect(within(dialog).getByLabelText('Method')).toHaveValue('Web site');
		expect(within(dialog).getByLabelText('Contact info')).toHaveValue('https://acme.test/apply');
		const date = within(dialog).getByLabelText('Date applied') as HTMLInputElement;
		expect(date.max).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(date.value).toBe(date.max);
		await userEvent.selectOptions(within(dialog).getByLabelText('Method'), 'Email');
		await userEvent.click(within(dialog).getByRole('button', { name: 'I applied' }));
		expect(await screen.findByText('Logged for DOL')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: /DOL/ })).toHaveAttribute('href', '/dol');
		expect(calls).toEqual([
			tried,
			{
				method: 'POST',
				url: '/api/jobs/1/applied',
				body: { date: date.value, method: 'Email', contactInfo: 'https://acme.test/apply' },
			},
		]);
	});

	it('409 already_applied shows "Already marked as applied"', async () => {
		mockApi([job(1, 'Saved Job', saved)], () => json(409, { error: 'already_applied' }));
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /Saved/ }));
		await chooseStatus('Saved Job', 'Applied');
		await userEvent.click(await screen.findByRole('button', { name: 'I applied' }));
		expect(await screen.findByText('Already marked as applied')).toBeInTheDocument();
	});

	it('back to Applied, while DOL still records the application, moves without the dialog', async () => {
		const calls = mockApi([job(1, 'Screen Job', screen_)], undefined, () => json(200, {}));
		mount();
		await chooseStatus('Screen Job', 'Applied');
		await vi.waitFor(() =>
			expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/status', body: { statusId: 2 } }]),
		);
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('rejected asks for confirmation', async () => {
		const calls = mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await chooseStatus('Applied Job', 'Rejected');
		expect(await screen.findByText('Mark as rejected?')).toBeInTheDocument();
		expect(calls).toEqual([]);
		await userEvent.click(screen.getByRole('button', { name: 'Mark rejected' }));
		await vi.waitFor(() =>
			expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/status', body: { statusId: 5 } }]),
		);
	});

	it('other statuses post immediately', async () => {
		const calls = mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await chooseStatus('Applied Job', 'Recruiter Screen');
		await vi.waitFor(() =>
			expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/status', body: { statusId: 3 } }]),
		);
	});

	it('quiet > 7 days shows amber badge', async () => {
		mockApi([
			job(1, 'Quiet Applied', applied, { daysQuiet: 12, lastContact: '2025-10-29' }),
			job(2, 'Fresh Applied', applied, { daysQuiet: 3 }),
		]);
		mount();
		expect(await screen.findByText('12d quiet')).toHaveAttribute('data-tone', 'warn');
		expect(screen.getByText('12d quiet')).toHaveAttribute('title', 'Last contact Oct 29, 2025');
		expect(screen.getByText('3d quiet')).not.toHaveAttribute('data-tone', 'warn');
	});

	/** A Rejected job on screen: Show closed on, its group expanded. */
	async function showRejected() {
		mount();
		await screen.findByText('Applied Job');
		await userEvent.click(closedSwitch());
		await userEvent.click(screen.getByRole('button', { name: /Rejected/ }));
		await screen.findByText('Rejected Job');
	}

	it('a closed job shows days quiet by default, never in the warning tone', async () => {
		mockApi([
			job(1, 'Applied Job', applied),
			job(2, 'Rejected Job', rejected, {
				daysQuiet: 30,
				lastContact: '2025-10-10',
				closedOn: '2025-10-30',
			}),
		]);
		await showRejected();
		const badge = screen.getByText('30d quiet');
		expect(badge).not.toHaveAttribute('data-tone');
		expect(badge).toHaveAttribute('title', 'Last contact Oct 10, 2025');
	});

	it('set to days since closed, a closed job counts from its closing day', async () => {
		fakeTime();
		vi.setSystemTime(new Date('2026-11-09T17:00:00Z'));
		mockApi(
			[
				job(1, 'Applied Job', applied),
				job(2, 'Rejected Job', rejected, { daysQuiet: 30, closedOn: '2026-10-30' }),
			],
			undefined,
			undefined,
			[],
			{ pipeline: { startStatusId: null, closedQuiet: 'closed' } },
		);
		await showRejected();
		const badge = await screen.findByText('closed 10d ago');
		expect(badge).toHaveAttribute('title', 'Closed Oct 30');
		expect(screen.queryByText('30d quiet')).toBeNull();
		vi.useRealTimers();
	});

	it('set to nothing, a closed job has no badge and an open one keeps its own', async () => {
		mockApi(
			[
				job(1, 'Applied Job', applied, { daysQuiet: 4 }),
				job(2, 'Rejected Job', rejected, { daysQuiet: 30, closedOn: '2026-10-30' }),
			],
			undefined,
			undefined,
			[],
			{ pipeline: { startStatusId: null, closedQuiet: 'off' } },
		);
		await showRejected();
		expect(screen.getByText('4d quiet')).toBeInTheDocument();
		await vi.waitFor(() => expect(screen.queryByText('30d quiet')).toBeNull());
		expect(screen.queryByText(/^closed \d+d ago$/)).toBeNull();
	});

	it('clicking a row opens the job panel', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await userEvent.click(await screen.findByRole('button', { name: /^Applied Job/ }));
		// The job replaces the list, as a page of its own.
		const panel = await screen.findByRole('article', { name: 'Applied Job' });
		expect(screen.queryByRole('switch', { name: /^Show closed/ })).toBeNull();
		expect(within(panel).getByRole('tab', { name: 'Summary' })).toBeInTheDocument();
	});
});

const co = (id: number, name: string) => ({ id, name, logoUrl: null });

async function pick(typed: string, option: RegExp) {
	await userEvent.type(screen.getByRole('combobox', { name: 'Search jobs' }), typed);
	await userEvent.click(await screen.findByRole('option', { name: option }));
}

describe('Pipeline filters', () => {
	it('hides an end-status job and keeps a Saved one; Show closed shows it', async () => {
		mockApi([
			job(1, 'Saved Job', saved),
			job(2, 'Rejected Job', rejected),
			job(3, 'Applied Job', applied),
		]);
		mount();
		await screen.findByText('Applied Job');
		await userEvent.click(screen.getByRole('button', { name: /Saved/ }));
		expect(screen.getByText('Saved Job')).toBeInTheDocument();
		expect(screen.queryByText('Rejected Job')).toBeNull();
		await userEvent.click(closedSwitch());
		await userEvent.click(screen.getByRole('button', { name: /Rejected/ }));
		expect(screen.getByText('Rejected Job')).toBeInTheDocument();
	});

	it('a Status chip for an end status shows its jobs while closed jobs are hidden', async () => {
		mockApi([job(2, 'Rejected Job', rejected), job(3, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		await pick('rej', /Status\s*Rejected/);
		expect(closedSwitch()).not.toBeChecked();
		expect(screen.getByText('Rejected Job')).toBeInTheDocument();
		expect(screen.queryByText('Applied Job')).toBeNull();
	});

	it('same-kind chips widen, other kinds narrow, and the count reads 1 of 4 jobs', async () => {
		mockApi([
			job(1, 'A1', applied, { company: co(1, 'Stripe') }),
			job(2, 'A2', screen_, { company: co(2, 'GitLab') }),
			job(3, 'A3', applied, { company: co(2, 'GitLab') }),
			job(4, 'A4', applied, { company: co(4, 'Other') }),
		]);
		mount();
		await screen.findByText('A1');
		await pick('stri', /Company\s*Stripe/);
		await pick('gitl', /Company\s*GitLab/);
		expect(screen.getByText('A1')).toBeInTheDocument();
		expect(screen.getByText('A2')).toBeInTheDocument();
		expect(screen.getByText('A3')).toBeInTheDocument();
		expect(screen.queryByText('A4')).toBeNull();
		await pick('appl', /Status\s*Applied/);
		expect(screen.queryByText('A2')).toBeNull();
		expect(screen.getByText('A1')).toBeInTheDocument();
		expect(screen.getByText('A3')).toBeInTheDocument();
		expect(screen.getByText('2 of 4 jobs')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Remove Company: GitLab' }));
		expect(screen.getByText('1 of 4 jobs')).toBeInTheDocument();
	});

	it("typing a person's name, without picking, shows that person's job", async () => {
		mockApi([
			job(1, 'Has Person', applied, {
				people: [{ id: 9, name: 'Robert Half', role: 'recruiter' }],
			}),
			job(2, 'No Person', applied),
		]);
		mount();
		await screen.findByText('Has Person');
		await userEvent.type(screen.getByRole('combobox', { name: 'Search jobs' }), 'obert');
		expect(screen.getByText('Has Person')).toBeInTheDocument();
		expect(screen.queryByText('No Person')).toBeNull();
		expect(screen.getByText('1 of 2 jobs')).toBeInTheDocument();
	});

	it('while filtering, a collapsed Saved group with a match opens and an empty group is not rendered', async () => {
		mockApi([job(1, 'Saved Match', saved), job(2, 'Applied Other', applied)]);
		mount();
		await screen.findByText('Applied Other');
		expect(screen.queryByText('Saved Match')).toBeNull();
		await userEvent.type(screen.getByRole('combobox', { name: 'Search jobs' }), 'match');
		expect(screen.getByRole('button', { name: /^Saved Match/ })).toBeInTheDocument();
		const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
		expect(heads).toEqual([expect.stringContaining('Saved')]);
	});

	it('opening and closing groups while filtering leaves the unfiltered open state alone', async () => {
		mockApi([job(1, 'Match Saved', saved), job(2, 'Match Applied', applied)]);
		mount();
		await screen.findByText('Match Applied');
		const row = (title: string) => screen.queryByRole('button', { name: new RegExp(`^${title}`) });
		const box = screen.getByRole('combobox', { name: 'Search jobs' });
		await userEvent.type(box, 'match');
		expect(row('Match Saved')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /^Applied/ }));
		// A group closed on its own shrinks first, then its rows go.
		await waitFor(() => expect(row('Match Applied')).toBeNull());
		await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
		expect(row('Match Saved')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
		expect(row('Match Saved')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: /^Saved/ }));
		await userEvent.clear(box);
		// As before the filter: Applied open, Saved collapsed.
		expect(row('Match Applied')).toBeInTheDocument();
		// A group closed on its own shrinks first, then its rows go.
		await waitFor(() => expect(row('Match Saved')).toBeNull());
	});

	it('a new filter starts with every matching group open', async () => {
		mockApi([job(1, 'Match Saved', saved), job(2, 'Match Applied', applied)]);
		mount();
		await screen.findByText('Match Applied');
		const row = (title: string) => screen.queryByRole('button', { name: new RegExp(`^${title}`) });
		const box = screen.getByRole('combobox', { name: 'Search jobs' });
		await userEvent.type(box, 'mat');
		await userEvent.click(screen.getByRole('button', { name: /^Applied/ }));
		// A group closed on its own shrinks first, then its rows go.
		await waitFor(() => expect(row('Match Applied')).toBeNull());
		await userEvent.type(box, 'ch');
		expect(row('Match Applied')).toBeInTheDocument();
	});

	it('Expand all ignores end groups that are hidden', async () => {
		mockApi([job(1, 'Applied Job', applied), job(2, 'Rejected Job', rejected)]);
		mount();
		await screen.findByText('Applied Job');
		await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
		await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
		await userEvent.click(closedSwitch());
		// It opened only what was on screen: Rejected still starts collapsed.
		expect(screen.getByText('Applied Job')).toBeInTheDocument();
		expect(screen.queryByText('Rejected Job')).toBeNull();
	});

	it('shows Nothing matches with a Clear that keeps the scope', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		await userEvent.click(closedSwitch());
		await userEvent.type(screen.getByRole('combobox', { name: 'Search jobs' }), 'zzz');
		expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
		expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
		// Only the box's own Clear: Nothing matches has none of its own.
		await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
		expect(screen.getByText('Applied Job')).toBeInTheDocument();
		expect(closedSwitch()).toBeChecked();
	});

	it('drops remembered chips for a company with no jobs and for a status with none', async () => {
		localStorage.setItem(
			'landfallhq.filters.pipeline',
			JSON.stringify({
				scope: 'all',
				chips: [
					{ kind: 'company', kindLabel: 'Company', value: '99', label: 'Gone Inc' },
					{ kind: 'status', kindLabel: 'Status', value: '3', label: 'Recruiter Screen' },
				],
			}),
		);
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
		expect(screen.queryByText(/of 1 jobs/)).toBeNull();
		expect(closedSwitch()).toBeChecked();
		expect(
			JSON.parse(localStorage.getItem('landfallhq.filters.pipeline') ?? '{}').chips,
		).toHaveLength(0);
	});

	it('keeps the remembered chips when the jobs fail to load', async () => {
		const remembered = {
			scope: 'all',
			chips: [{ kind: 'company', kindLabel: 'Company', value: '1', label: 'Co1' }],
		};
		localStorage.setItem('landfallhq.filters.pipeline', JSON.stringify(remembered));
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = String(input);
			if (url === '/api/jobs') return json(500, { error: 'boom' });
			if (url === '/api/statuses') return json(200, { statuses });
			if (url === '/api/settings') return json(200, { dol: { timeZone: 'America/New_York' } });
			return json(200, {});
		});
		mount();
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your jobs.");
		expect(JSON.parse(localStorage.getItem('landfallhq.filters.pipeline') ?? '{}')).toEqual(
			remembered,
		);
		expect(screen.getByRole('button', { name: 'Remove Company: Co1' })).toBeInTheDocument();
	});

	it('drops a remembered Status chip for a hidden status', async () => {
		localStorage.setItem(
			'landfallhq.filters.pipeline',
			JSON.stringify({
				scope: 'all',
				chips: [{ kind: 'status', kindLabel: 'Status', value: '4', label: 'Secret Stage' }],
			}),
		);
		mockApi([job(1, 'Applied Job', applied), job(3, 'Hidden Job', secret)]);
		mount();
		await screen.findByText('Applied Job');
		expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
		expect(screen.queryByText('Nothing matches.')).toBeNull();
		expect(
			JSON.parse(localStorage.getItem('landfallhq.filters.pipeline') ?? '{}').chips,
		).toHaveLength(0);
	});

	it('keeps only well-formed remembered chips', async () => {
		localStorage.setItem(
			'landfallhq.filters.pipeline',
			JSON.stringify({
				scope: 'active',
				chips: [null, {}, { kind: 'company', kindLabel: 'Company', value: '1', label: 'Co1' }],
			}),
		);
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await screen.findByRole('button', { name: 'Remove Company: Co1' });
		expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(1);
		expect(screen.getByText('Applied Job')).toBeInTheDocument();
	});

	it('hides end-status groups until Show closed is on', async () => {
		mockApi([job(1, 'Applied Job', applied), job(2, 'Rejected Job', rejected)]);
		mount();
		await screen.findByText('Applied Job');
		const heads = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
		expect(heads().some((h) => h?.includes('Rejected'))).toBe(false);
		await userEvent.click(closedSwitch());
		expect(heads().some((h) => h?.includes('Rejected'))).toBe(true);
	});

	it('Show closed counts the closed jobs, is a 44px switch on phones and is remembered', async () => {
		mockApi([
			job(1, 'Applied Job', applied),
			job(2, 'Rejected Job', rejected),
			job(3, 'Old Job', rejected),
			job(4, 'Hidden Job', secret),
		]);
		mount();
		await screen.findByText('Applied Job');
		const sw = screen.getByRole('switch', { name: 'Show closed (2)' });
		expect(sw).not.toBeChecked();
		expect(sw.closest('label')).toHaveClass('min-h-11');
		await userEvent.click(sw);
		expect(sw).toBeChecked();
		expect(JSON.parse(localStorage.getItem('landfallhq.filters.pipeline') ?? '{}').scope).toBe(
			'all',
		);
	});

	it('with every job closed, says so and offers Show closed', async () => {
		mockApi([job(2, 'Rejected Job', rejected), job(3, 'Old Job', rejected)]);
		mount();
		expect(await screen.findByText(/No open jobs\./)).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Show closed (2)' }));
		expect(closedSwitch()).toBeChecked();
		expect(screen.queryByText(/No open jobs/)).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: /^Rejected/ }));
		expect(screen.getByText('Old Job')).toBeInTheDocument();
	});

	it('?job= still opens a closed job while closed jobs are hidden', async () => {
		mockApi([job(1, 'Applied Job', applied), job(2, 'Rejected Job', rejected)]);
		mount('/pipeline?job=2');
		const panel = await screen.findByRole('article', { name: 'Rejected Job' });
		expect(
			within(panel).getByRole('heading', { level: 1, name: 'Rejected Job' }),
		).toBeInTheDocument();
		// Back on the list, closed jobs are still hidden.
		await userEvent.click(within(panel).getByRole('button', { name: '← Pipeline' }));
		expect(await screen.findByRole('switch', { name: /^Show closed/ })).not.toBeChecked();
		expect(screen.queryByText('Rejected Job')).toBeNull();
	});

	it('falls back to the defaults when the remembered value is malformed', async () => {
		localStorage.setItem(
			'landfallhq.filters.pipeline',
			JSON.stringify({ chips: 'x', scope: 'nope' }),
		);
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		expect(closedSwitch()).not.toBeChecked();
	});

	it('brings the scope and chips back after a remount', async () => {
		mockApi([job(1, 'A1', applied, { company: co(1, 'Stripe') }), job(2, 'A2', applied)]);
		const first = render(
			<MemoryRouter initialEntries={['/pipeline']}>
				<Pipeline />
			</MemoryRouter>,
		);
		await screen.findByText('A1');
		await userEvent.click(closedSwitch());
		await pick('stri', /Company\s*Stripe/);
		first.unmount();
		mount();
		await screen.findByRole('button', { name: 'Remove Company: Stripe' });
		expect(closedSwitch()).toBeChecked();
		expect(screen.queryByText('A2')).toBeNull();
	});
});

describe('Pipeline: the offer moment', () => {
	const offer = st(6, 'Offer', 'offer');
	const withOffer: StatusRow[] = [...statuses, offer];

	/** One job that moves with the status POST, so the refetch shows it in its new group. */
	function mockMove(start: JobListItem) {
		let current = start;
		const calls: Calls = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (method !== 'GET') calls.push({ method, url, body: JSON.parse(String(init?.body)) });
			if (url === '/api/jobs' && method === 'GET') return json(200, { jobs: [current] });
			if (url === '/api/statuses') return json(200, { statuses: withOffer });
			if (url === '/api/settings') return json(200, { dol: { timeZone: 'America/New_York' } });
			if (url === `/api/jobs/${start.id}/status`) {
				const to = withOffer.find((s) => s.id === JSON.parse(String(init?.body)).statusId);
				if (to) current = { ...current, statusId: to.id, status: to };
				return json(200, { ...current, history: [{ id: 41, jobId: start.id }] });
			}
			// The job page loads the job itself.
			if (url === `/api/jobs/${start.id}`)
				return json(200, { ...current, history: [], contacts: [], interactions: [], tasks: [] });
			if (url.endsWith('/interviews')) return json(200, { interviews: [] });
			if (url.startsWith('/api/companies/'))
				return json(200, { ...start.company, editedFields: [] });
			return json(200, {});
		});
		return calls;
	}

	afterEach(() => {
		vi.useRealTimers();
	});

	const FOLLOW = 'Offer from Acme. Add the numbers to compare it.';
	const acme = { company: { id: 1, name: 'Acme', logoUrl: null } };

	it('choosing Offer plays on the row and shows the toast with Add offer details', async () => {
		const user = fakeTime();
		const calls = mockMove(job(1, 'Staff Engineer', screen_, acme));
		mount();
		await chooseStatus('Staff Engineer', 'Offer', user);
		await screen.findByRole('button', { name: 'Change status for Staff Engineer' });
		expect(screen.queryByText(FOLLOW)).toBeNull();
		await wait(OFFER_MS.done);
		expect(screen.getByText(FOLLOW)).toBeInTheDocument();
		expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/status', body: { statusId: 6 } }]);
		expect(localStorage.getItem('lf_moment:offer:1:41')).not.toBeNull();
		await user.click(screen.getByRole('button', { name: 'Add offer details' }));
		expect(await screen.findByText('Staff Engineer at Acme')).toBeInTheDocument();
		await user.click(screen.getByRole('button', { name: 'Cancel' }));
		await user.click(screen.getByRole('button', { name: 'Later' }));
		expect(screen.queryByText(FOLLOW)).toBeNull();
	});

	it('the toast is a labelled region that takes focus, and Later gives it back to the status button', async () => {
		const user = fakeTime();
		mockMove(job(1, 'Staff Engineer', screen_, acme));
		mount();
		await chooseStatus('Staff Engineer', 'Offer', user);
		await screen.findByRole('button', { name: 'Change status for Staff Engineer' });
		await wait(OFFER_MS.done);
		const toast = screen.getByRole('region', { name: 'Offer next step' });
		expect(within(toast).getByRole('button', { name: 'Add offer details' })).toHaveFocus();
		await user.click(within(toast).getByRole('button', { name: 'Later' }));
		expect(screen.queryByRole('region', { name: 'Offer next step' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Change status for Staff Engineer' })).toHaveFocus();
	});

	it('a tap on the row mid-moment only skips: the job panel stays closed', async () => {
		const user = fakeTime();
		mockMove(job(1, 'Staff Engineer', screen_, acme));
		mount();
		await chooseStatus('Staff Engineer', 'Offer', user);
		await screen.findByRole('button', { name: 'Change status for Staff Engineer' });
		await waitFor(() => expect(document.querySelector('svg[data-raised]')).not.toBeNull());
		await user.click(screen.getByRole('button', { name: /^Staff Engineer/, pressed: false }));
		// Skipped to the end: the follow-up is up, and no job was opened.
		expect(await screen.findByText(FOLLOW)).toBeInTheDocument();
		expect(screen.getByTestId('search')).toHaveTextContent('');
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('a tap on the status button mid-moment only skips: its menu stays closed', async () => {
		const user = fakeTime();
		mockMove(job(1, 'Staff Engineer', screen_, acme));
		mount();
		await chooseStatus('Staff Engineer', 'Offer', user);
		const button = await screen.findByRole('button', { name: 'Change status for Staff Engineer' });
		await waitFor(() => expect(document.querySelector('svg[data-raised]')).not.toBeNull());
		// Radix opens the menu on pointer-down, before any click (the follow-up taking focus would
		// close it again, so look while the press is down).
		await user.pointer({ keys: '[MouseLeft>]', target: button });
		expect(screen.queryByRole('menu')).toBeNull();
		await user.pointer({ keys: '[/MouseLeft]', target: button });
		expect(await screen.findByText(FOLLOW)).toBeInTheDocument();
		expect(screen.queryByRole('menu')).toBeNull();
		expect(screen.queryByRole('dialog')).toBeNull();
	});

	it('the row keeps its layout while the flag shows in its status button: no gutter is added', async () => {
		const user = fakeTime();
		mockMove(job(1, 'Staff Engineer', screen_, acme));
		mount();
		const row = () => document.querySelector('li[data-job-id="1"]') as HTMLElement;
		const layout = () => row().querySelector('[aria-pressed]')?.parentElement?.className;
		await screen.findByRole('button', { name: 'Change status for Staff Engineer' });
		const before = layout();
		await chooseStatus('Staff Engineer', 'Offer', user);
		await waitFor(() => expect(row().querySelector('svg[data-raised]')).not.toBeNull());
		// The flag runs up in the status button, not in a corner of its own.
		expect(
			screen
				.getByRole('button', { name: 'Change status for Staff Engineer' })
				.querySelector('svg[data-raised]'),
		).not.toBeNull();
		expect(layout()).toBe(before);
		expect(row().querySelector('.pr-9')).toBeNull();
		await wait(OFFER_MS.done);
		expect(row().querySelector('svg[data-raised]')).toBeNull();
		expect(layout()).toBe(before);
	});

	it('choosing Offer on the job page plays the flag in its Status card, then shows the toast', async () => {
		const user = fakeTime();
		mockMove(job(1, 'Staff Engineer', screen_, acme));
		mount('/pipeline?job=1');
		const card = await screen.findByRole('region', { name: 'Status' });
		await chooseStatus('Staff Engineer', 'Offer', user);
		await waitFor(() => expect(card.querySelector('svg[data-raised]')).not.toBeNull());
		expect(screen.queryByText(FOLLOW)).toBeNull();
		await wait(OFFER_MS.done);
		expect(card.querySelector('svg[data-raised]')).toBeNull();
		expect(screen.getByText(FOLLOW)).toBeInTheDocument();
	});

	it('moving to any other status shows no toast', async () => {
		const user = fakeTime();
		mockMove(job(1, 'Staff Engineer', applied));
		mount();
		await chooseStatus('Staff Engineer', 'Recruiter Screen', user);
		await screen.findByRole('button', { name: 'Change status for Staff Engineer' });
		await wait(OFFER_MS.done + 500);
		expect(screen.queryByText(/Add the numbers to compare it/)).toBeNull();
		expect(screen.queryByRole('button', { name: 'Add offer details' })).toBeNull();
	});

	it('a move already played on this device plays nothing', async () => {
		const user = fakeTime();
		localStorage.setItem('lf_moment:offer:1:41', '1');
		const calls = mockMove(job(1, 'Staff Engineer', screen_));
		mount();
		await chooseStatus('Staff Engineer', 'Offer', user);
		await waitFor(() => expect(calls).toHaveLength(1));
		await wait(OFFER_MS.done + 500);
		expect(document.querySelector('svg[data-raised]')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Add offer details' })).toBeNull();
	});
});

describe('Pipeline: Landfall on accepting an offer', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	const accepted = st(7, 'Accepted', 'accepted', { isEnd: true });
	const withAccepted: StatusRow[] = [...statuses, accepted];

	function mockAccept(start: JobListItem) {
		let current = start;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			if (url === '/api/jobs' && method === 'GET') return json(200, { jobs: [current] });
			if (url === '/api/statuses') return json(200, { statuses: withAccepted });
			if (url === '/api/settings') return json(200, { dol: { timeZone: 'America/New_York' } });
			if (url === '/api/wrapup') return json(200, { items: [wrapUpItem()] });
			if (url === `/api/jobs/${start.id}/status`) {
				const to = withAccepted.find((s) => s.id === JSON.parse(String(init?.body)).statusId);
				if (to) current = { ...current, statusId: to.id, status: to };
				return json(200, { ...current, history: [{ id: 51, jobId: start.id }] });
			}
			return json(200, {});
		});
	}

	function mountWithAnnouncer() {
		render(
			<MemoryRouter initialEntries={['/pipeline']}>
				<Announcer>
					<Pipeline />
				</Announcer>
			</MemoryRouter>,
		);
	}

	const acme = { company: { id: 1, name: 'Acme', logoUrl: null } };

	it('choosing Accepted opens Landfall, which carries the result itself; Not now closes it', async () => {
		const user = fakeTime();
		mockAccept(job(1, 'Staff Engineer', screen_, acme));
		mountWithAnnouncer();
		await chooseStatus('Staff Engineer', 'Accepted', user);
		const dialog = await screen.findByRole('dialog', { name: 'Landfall' });
		expect(dialog).toHaveAccessibleDescription('You accepted Staff Engineer at Acme');
		// Nothing in the Announcer all through the scene: the dialog carries the result.
		await wait(LANDFALL_MS.end);
		expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
		await user.click(await within(dialog).findByRole('button', { name: 'Not now' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('choosing any other status opens no Landfall', async () => {
		const user = fakeTime();
		mockAccept(job(1, 'Staff Engineer', applied, acme));
		mountWithAnnouncer();
		await chooseStatus('Staff Engineer', 'Recruiter Screen', user);
		await screen.findByRole('button', { name: 'Change status for Staff Engineer' });
		await wait(LANDFALL_MS.end);
		expect(screen.queryByRole('dialog', { name: 'Landfall' })).toBeNull();
		// Only the plain move is said, nothing of Landfall.
		expect(screen.getByTestId('announcer').textContent).toBe(
			'Staff Engineer moved to Recruiter Screen',
		);
	});
});

describe('Pipeline: loading and errors', () => {
	it('shows Loading… and no group headers until the jobs arrive', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^Applied/ })).toBeNull();
		expect(await screen.findByText('Applied Job')).toBeInTheDocument();
		expect(screen.queryByText('Loading…')).toBeNull();
	});

	it('a failed load offers Try again, which loads the jobs', async () => {
		let fail = true;
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
			const url = String(input);
			if (url === '/api/jobs')
				return fail
					? json(500, { error: 'boom' })
					: json(200, { jobs: [job(1, 'Applied Job', applied)] });
			if (url === '/api/statuses') return json(200, { statuses });
			return json(200, { dol: { timeZone: 'America/New_York' } });
		});
		mount();
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your jobs.");
		fail = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('Applied Job')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('with no jobs at all, says how to add one', async () => {
		mockApi([]);
		mount();
		expect(await screen.findByText('No jobs yet. Add one or paste a posting.')).toBeInTheDocument();
	});

	it('the status button says Moving… while a move that waits is in flight', async () => {
		let release: () => void = () => {};
		// Back to Applied waits for the server (it may need the applied dialog).
		const base = mockApi([job(1, 'Applied Job', screen_)]);
		const fetchMock = vi.mocked(fetch);
		const inner = fetchMock.getMockImplementation();
		fetchMock.mockImplementation(async (input, init) => {
			if (String(input).endsWith('/status')) {
				base.push({ method: 'POST', url: String(input), body: null });
				await new Promise<void>((r) => {
					release = r;
				});
				return json(200, { id: 1, history: [] });
			}
			return inner?.(input, init) as Promise<Response>;
		});
		mount();
		await chooseStatus('Applied Job', 'Applied');
		const button = screen.getByRole('button', { name: 'Change status for Applied Job' });
		await waitFor(() => expect(button).toBeDisabled());
		expect(button).toHaveTextContent('Moving…');
		await act(async () => release());
		await waitFor(() => expect(button).toBeEnabled());
	});

	it('a tap outside the Add job sheet keeps it open, so nothing typed is lost', async () => {
		mockApi([]);
		mount('/pipeline?add=1');
		expect(await screen.findByRole('heading', { name: 'Add job' })).toBeInTheDocument();
		await new Promise((r) => setTimeout(r, 0));
		const overlay = document.querySelector('[data-slot="sheet-overlay"]') as HTMLElement;
		fireEvent.pointerDown(overlay);
		fireEvent.click(overlay);
		await new Promise((r) => setTimeout(r, 10));
		expect(screen.getByRole('heading', { name: 'Add job' })).toBeInTheDocument();
	});
});

/**
 * A server whose status moves wait for the test: `answer(id, ok)` lets job `id`'s pending move
 * finish. A move that succeeds changes the list later GETs return.
 */
function heldMoves(start: JobListItem[]) {
	const calls = mockApi(start);
	let list = start;
	const pending = new Map<number, (ok: boolean) => void>();
	const all = [saved, applied, screen_, secret, rejected];
	const fetchMock = vi.mocked(fetch);
	const inner = fetchMock.getMockImplementation();
	fetchMock.mockImplementation(async (input, init) => {
		const url = String(input);
		const move = /^\/api\/jobs\/(\d+)\/status$/.exec(url);
		if (move) {
			const id = Number(move[1]);
			const { statusId } = JSON.parse(String(init?.body));
			calls.push({ method: 'POST', url, body: { statusId } });
			const ok = await new Promise<boolean>((r) => pending.set(id, r));
			if (!ok) return json(500, { error: 'boom' });
			const to = all.find((s) => s.id === statusId) as StatusRow;
			list = list.map((j) => (j.id === id ? { ...j, statusId, status: to } : j));
			return json(200, { id, history: [{ id: 99 }] });
		}
		if (url === '/api/jobs' && (init?.method ?? 'GET') === 'GET') return json(200, { jobs: list });
		return inner?.(input, init) as Promise<Response>;
	});
	return {
		calls,
		answer: async (id: number, ok: boolean) => {
			await vi.waitFor(() => expect(pending.has(id)).toBe(true));
			const r = pending.get(id);
			pending.delete(id);
			await act(async () => r?.(ok));
		},
	};
}

/** The label of the group a job's row sits in. */
function groupOf(title: string) {
	const row = screen.getByText(title).closest('li') as HTMLElement;
	let group = row.parentElement as HTMLElement;
	while (!group.querySelector(':scope > h2')) group = group.parentElement as HTMLElement;
	return group.querySelector('h2 button')?.childNodes[1]?.textContent;
}

describe('Pipeline: moves respond at once', () => {
	it('a move shows in its new group before the save answers', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		mount();
		await chooseStatus('Applied Job', 'Recruiter Screen');
		expect(groupOf('Applied Job')).toBe('Recruiter Screen');
		const button = screen.getByRole('button', { name: 'Change status for Applied Job' });
		expect(button).toHaveTextContent('Recruiter Screen');
		expect(button).toBeDisabled();
		await server.answer(1, true);
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Change status for Applied Job' })).toBeEnabled(),
		);
		expect(groupOf('Applied Job')).toBe('Recruiter Screen');
	});

	it('a failed move goes back to its group and says so', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		mount();
		await chooseStatus('Applied Job', 'Recruiter Screen');
		expect(groupOf('Applied Job')).toBe('Recruiter Screen');
		await server.answer(1, false);
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't move Applied Job. Try again.",
		);
		await waitFor(() => expect(groupOf('Applied Job')).toBe('Applied'));
	});

	it('a list answer that left before the move does not undo it', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		let release: (r: Response) => void = () => {};
		let moveOk: (r: Response) => void = () => {};
		const fetchMock = vi.mocked(fetch);
		const inner = fetchMock.getMockImplementation();
		let gets = 0;
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === '/api/jobs' && (init?.method ?? 'GET') === 'GET') {
				gets++;
				if (gets === 2)
					// A refresh in flight from before the move: it answers with the old status.
					return new Promise<Response>((r) => {
						release = r;
					});
			}
			if (url.endsWith('/status'))
				return new Promise<Response>((r) => {
					moveOk = r;
				});
			return inner?.(input, init) as Promise<Response>;
		});
		mount('/pipeline?add=1');
		await screen.findByText('Applied Job');
		// Saving the Add job form starts a list refresh that hangs until released.
		await userEvent.type(screen.getByLabelText('Title'), 'Other');
		await userEvent.type(screen.getByLabelText('Company'), 'Acme');
		await userEvent.click(screen.getByRole('button', { name: /^Save/ }));
		await vi.waitFor(() => expect(gets).toBe(2));
		await chooseStatus('Applied Job', 'Recruiter Screen');
		await act(async () => release(json(200, { jobs: [job(1, 'Applied Job', applied)] })));
		expect(groupOf('Applied Job')).toBe('Recruiter Screen');
		await act(async () => moveOk(json(200, { id: 1, history: [] })));
	});

	it('two jobs moved at once each land, and one failing leaves the other moved', async () => {
		const server = heldMoves([job(1, 'First Job', applied), job(2, 'Second Job', applied)]);
		mount();
		await chooseStatus('First Job', 'Recruiter Screen');
		await chooseStatus('Second Job', 'Recruiter Screen');
		expect(groupOf('First Job')).toBe('Recruiter Screen');
		expect(groupOf('Second Job')).toBe('Recruiter Screen');
		await server.answer(2, false);
		await waitFor(() => expect(groupOf('Second Job')).toBe('Applied'));
		expect(groupOf('First Job')).toBe('Recruiter Screen');
		await server.answer(1, true);
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Change status for First Job' })).toBeEnabled(),
		);
		expect(groupOf('First Job')).toBe('Recruiter Screen');
		expect(groupOf('Second Job')).toBe('Applied');
	});

	it('Rejected moves only after Mark rejected', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		mount();
		await userEvent.click(closedSwitch());
		await chooseStatus('Applied Job', 'Rejected');
		await screen.findByText('Mark as rejected?');
		expect(groupOf('Applied Job')).toBe('Applied');
		await userEvent.click(screen.getByRole('button', { name: 'Mark rejected' }));
		// The Rejected group starts collapsed: the row has left Applied.
		await waitFor(() => expect(screen.queryByText('Applied Job')).toBeNull());
		expect(screen.getByRole('button', { name: /^Rejected/ })).toHaveTextContent('Rejected1');
		await server.answer(1, true);
	});
});

describe('Pipeline: a saved move pulses', () => {
	function mountSpoken() {
		render(
			<MemoryRouter initialEntries={['/pipeline']}>
				<Announcer>
					<Pipeline />
				</Announcer>
			</MemoryRouter>,
		);
	}
	const header = (label: RegExp) => screen.getByRole('button', { name: label });

	it('a confirmed move pulses the row, then the pulse goes', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		mountSpoken();
		await chooseStatus('Applied Job', 'Recruiter Screen');
		const row = () => screen.getByText('Applied Job').closest('li') as HTMLElement;
		expect(row()).not.toHaveAttribute('data-pulse');
		await server.answer(1, true);
		await waitFor(() => expect(row()).toHaveAttribute('data-pulse', 'ok'));
		expect(screen.getByTestId('announcer')).toHaveTextContent(
			'Applied Job moved to Recruiter Screen',
		);
		await waitFor(() => expect(row()).not.toHaveAttribute('data-pulse'), { timeout: 2000 });
	});

	it('a move into a collapsed group pulses its header', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		mountSpoken();
		await chooseStatus('Applied Job', 'Saved');
		await server.answer(1, true);
		await waitFor(() => expect(header(/^Saved/)).toHaveAttribute('data-pulse', 'ok'));
	});

	it('a move into a hidden end group pulses nothing and is announced', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied), job(2, 'Other Job', applied)]);
		mountSpoken();
		await chooseStatus('Applied Job', 'Rejected');
		await userEvent.click(await screen.findByRole('button', { name: 'Mark rejected' }));
		await server.answer(1, true);
		await waitFor(() =>
			expect(screen.getByTestId('announcer')).toHaveTextContent('Applied Job moved to Rejected'),
		);
		expect(document.querySelector('[data-pulse]')).toBeNull();
	});

	it('a failed move does not pulse', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		mountSpoken();
		await chooseStatus('Applied Job', 'Recruiter Screen');
		await server.answer(1, false);
		await screen.findByRole('alert');
		expect(document.querySelector('[data-pulse]')).toBeNull();
	});

	it('an added job pulses where it lands', async () => {
		mockApi([job(1, 'Applied Job', applied)], undefined, undefined, [job(9, 'New Job', saved)]);
		const fetchMock = vi.mocked(fetch);
		const inner = fetchMock.getMockImplementation();
		fetchMock.mockImplementation(async (input, init) =>
			String(input) === '/api/jobs' && init?.method === 'POST'
				? json(201, { id: 9 })
				: (inner?.(input, init) as Promise<Response>),
		);
		mount('/pipeline?add=1');
		await userEvent.type(await screen.findByLabelText('Title'), 'New Job');
		await userEvent.type(screen.getByLabelText('Company'), 'Acme');
		await userEvent.click(screen.getByRole('button', { name: 'Save job' }));
		await waitFor(() => expect(header(/^Saved/)).toHaveAttribute('data-pulse', 'ok'));
	});
});

describe('Pipeline: the status menu', () => {
	/** The open menu's items and separators, in order ('—' for a separator). */
	async function menuFor(title: string) {
		await userEvent.click(
			await screen.findByRole('button', { name: `Change status for ${title}` }),
		);
		const menu = await screen.findByRole('menu');
		return [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) =>
			el.getAttribute('role') === 'separator' ? '—' : el.textContent,
		);
	}

	it('puts the next open status first, then the other open ones, a divider, then end ones', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		expect(await menuFor('Applied Job')).toEqual(['Recruiter Screen', 'Saved', '—', 'Rejected']);
	});

	it('promotes nothing when the next status is an end status', async () => {
		mockApi([job(1, 'Screen Job', screen_)]);
		mount();
		expect(await menuFor('Screen Job')).toEqual(['Saved', 'Applied', '—', 'Rejected']);
	});

	it('a closed job lists the open statuses with no divider when no other end status shows', async () => {
		mockApi([job(1, 'Applied Job', applied), job(2, 'Rejected Job', rejected)]);
		mount();
		await screen.findByText('Applied Job');
		await userEvent.click(closedSwitch());
		await userEvent.click(screen.getByRole('button', { name: /^Rejected/ }));
		expect(await menuFor('Rejected Job')).toEqual(['Saved', 'Applied', 'Recruiter Screen']);
	});

	it("a row's status button is a big target on every screen", async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		const button = await screen.findByRole('button', { name: 'Change status for Applied Job' });
		expect(button).toHaveClass('h-11', 'min-w-36');
		expect(button).not.toHaveClass('md:h-9');
	});
});

describe('Pipeline: what stands out', () => {
	it('Add job is the one filled button; the toggle and Show closed are muted', async () => {
		mockApi([job(1, 'Applied Job', applied)]);
		mount();
		await screen.findByText('Applied Job');
		const filled = [...document.querySelectorAll('[data-slot="button"]')].filter(
			(b) => (b.getAttribute('data-variant') ?? 'default') === 'default',
		);
		expect(filled.map((b) => b.textContent?.trim())).toEqual(['Add job']);
		expect(screen.getByRole('button', { name: 'Collapse all' })).toHaveClass(
			'text-muted-foreground',
		);
		expect(closedSwitch().closest('label')).toHaveClass('text-muted-foreground');
	});
});

describe('Pipeline: overlapping saves', () => {
	it('a refresh overtaken by a newer one keeps the moved row where it went', async () => {
		mockApi([job(1, 'First Job', applied), job(2, 'Second Job', applied)]);
		let list = [job(1, 'First Job', applied), job(2, 'Second Job', applied)];
		const held: ((r: Response) => void)[] = [];
		let mounted = false;
		const fetchMock = vi.mocked(fetch);
		const inner = fetchMock.getMockImplementation();
		fetchMock.mockImplementation(async (input, init) => {
			const url = String(input);
			const move = /^\/api\/jobs\/(\d+)\/status$/.exec(url);
			if (move) {
				const id = Number(move[1]);
				list = list.map((j) => (j.id === id ? { ...j, statusId: 3, status: screen_ } : j));
				return json(200, { id, history: [] });
			}
			if (url === '/api/jobs' && (init?.method ?? 'GET') === 'GET') {
				if (!mounted) {
					mounted = true;
					return json(200, { jobs: list });
				}
				// Each move's refresh waits until the test lets it answer.
				return new Promise<Response>((r) => held.push(r));
			}
			return inner?.(input, init) as Promise<Response>;
		});
		mount();
		await chooseStatus('First Job', 'Recruiter Screen');
		await vi.waitFor(() => expect(held).toHaveLength(1));
		await chooseStatus('Second Job', 'Recruiter Screen');
		await vi.waitFor(() => expect(held).toHaveLength(2));
		// The first refresh answers after the second started: it is dropped as stale.
		await act(async () => held[0]?.(json(200, { jobs: list })));
		expect(groupOf('First Job')).toBe('Recruiter Screen');
		await act(async () => held[1]?.(json(200, { jobs: list })));
		expect(groupOf('First Job')).toBe('Recruiter Screen');
		expect(groupOf('Second Job')).toBe('Recruiter Screen');
	});

	it('moving a job again before its pulse ends does not flash the unsaved move', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		mount();
		await chooseStatus('Applied Job', 'Recruiter Screen');
		await server.answer(1, true);
		await waitFor(() =>
			expect(screen.getByText('Applied Job').closest('li')).toHaveAttribute('data-pulse', 'ok'),
		);
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Change status for Applied Job' })).toBeEnabled(),
		);
		await chooseStatus('Applied Job', 'Saved');
		expect(document.querySelector('[data-pulse]')).toBeNull();
		await server.answer(1, true);
	});
});

describe('Pipeline: smaller fixes', () => {
	it('a failed move never says Moving… while the list reloads', async () => {
		const server = heldMoves([job(1, 'Applied Job', applied)]);
		const fetchMock = vi.mocked(fetch);
		const inner = fetchMock.getMockImplementation();
		let hold = false;
		let release: (r: Response) => void = () => {};
		fetchMock.mockImplementation(async (input, init) => {
			if (hold && String(input) === '/api/jobs' && (init?.method ?? 'GET') === 'GET')
				return new Promise<Response>((r) => {
					release = r;
				});
			return inner?.(input, init) as Promise<Response>;
		});
		mount();
		await chooseStatus('Applied Job', 'Recruiter Screen');
		hold = true;
		await server.answer(1, false);
		await screen.findByRole('alert');
		const button = screen.getByRole('button', { name: 'Change status for Applied Job' });
		expect(button).not.toHaveTextContent('Moving…');
		expect(button).toBeEnabled();
		expect(groupOf('Applied Job')).toBe('Applied');
		await act(async () => release(json(200, { jobs: [job(1, 'Applied Job', applied)] })));
	});

	it("a second job's pulse doesn't cut the first one short", async () => {
		const server = heldMoves([job(1, 'First Job', applied), job(2, 'Second Job', applied)]);
		mount();
		await chooseStatus('First Job', 'Recruiter Screen');
		await chooseStatus('Second Job', 'Recruiter Screen');
		const row = (t: string) => screen.getByText(t).closest('li') as HTMLElement;
		await server.answer(1, true);
		await waitFor(() => expect(row('First Job')).toHaveAttribute('data-pulse', 'ok'));
		await server.answer(2, true);
		await waitFor(() => expect(row('Second Job')).toHaveAttribute('data-pulse', 'ok'));
		expect(row('First Job')).toHaveAttribute('data-pulse', 'ok');
		await waitFor(() => expect(document.querySelector('[data-pulse]')).toBeNull(), {
			timeout: 2000,
		});
	});

	it('a group tapped earlier just appears when a filter brings it back', async () => {
		mockApi([job(1, 'Match Applied', applied)]);
		mount();
		await screen.findByText('Match Applied');
		await userEvent.click(screen.getByRole('button', { name: /^Applied\s*1$/ }));
		await waitFor(() => expect(screen.queryByText('Match Applied')).toBeNull());
		await userEvent.type(screen.getByRole('combobox', { name: 'Search jobs' }), 'match');
		const body = (await screen.findByRole('button', { name: /^Match Applied/ })).closest(
			'[data-group-body]',
		);
		expect(body).toHaveAttribute('data-animate', 'false');
	});
});
