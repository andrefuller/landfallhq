import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Loading } from '../load-error';
import { KEEP_MAX_MS, KeptPages } from './KeptPages';

/** Loads resolved by the test, by name. */
const loads = new Map<string, () => void>();
const release = (name: string) => act(async () => loads.get(name)?.());

/** A page that says Loading… until the test releases its load, then its title and location. */
function SlowPage({ name }: { name: string }) {
	const [done, setDone] = useState(false);
	const { pathname, search } = useLocation();
	useEffect(() => {
		loads.set(name, () => setDone(true));
	}, [name]);
	if (!done) return <Loading />;
	return (
		<section aria-label={name}>
			<h1>{name}</h1>
			<output>{pathname + search}</output>
		</section>
	);
}

/** A page with nothing to load. */
const Plain = ({ name }: { name: string }) => (
	<section aria-label={name}>
		<h1>{name}</h1>
	</section>
);

/** Counts how often each page mounted. */
const mounts: Record<string, number> = {};
function Counted({ name }: { name: string }) {
	useEffect(() => {
		mounts[name] = (mounts[name] ?? 0) + 1;
	}, [name]);
	return <SlowPage name={name} />;
}

let codeArrives: () => void = () => {};
const LazyPage = lazy(
	() =>
		new Promise<{ default: () => React.JSX.Element }>((r) => {
			codeArrives = () => r({ default: () => <SlowPage name="Lazy" /> });
		}),
);

function Back() {
	const navigate = useNavigate();
	return (
		<button type="button" onClick={() => navigate(-1)}>
			Back
		</button>
	);
}

function mount(path = '/a') {
	render(
		<MemoryRouter initialEntries={[path]}>
			<nav>
				<Link to="/a">to a</Link>
				<Link to="/b">to b</Link>
				<Link to="/b?x=1">to b x</Link>
				<Link to="/plain">to plain</Link>
				<Link to="/lazy">to lazy</Link>
				<Link to="/ask">to ask</Link>
				<Link to="/ask/7">to chat</Link>
				<Back />
			</nav>
			<KeptPages>
				{(at) => (
					<Suspense fallback={<Loading />}>
						<Routes location={at}>
							<Route path="/a" element={<Counted name="A" />} />
							<Route path="/b" element={<SlowPage name="B" />} />
							<Route path="/plain" element={<Plain name="Plain" />} />
							<Route path="/lazy" element={<LazyPage />} />
							<Route path="/ask/:id?" element={<Counted name="Ask" />} />
						</Routes>
					</Suspense>
				)}
			</KeptPages>
		</MemoryRouter>,
	);
}

/** "Loading…" that someone could see: on screen, not in a page waiting out of sight. */
const loadingOnScreen = () =>
	screen.queryAllByText('Loading…').filter((el) => !el.closest('[aria-hidden="true"]'));

/** Watches the page: true if a Loading… was ever on screen once the first page had drawn. */
function watchForLoading() {
	let seen = false;
	const watch = new MutationObserver(() => {
		if (loadingOnScreen().length > 0) seen = true;
	});
	watch.observe(document.body, { childList: true, subtree: true, attributes: true });
	return () => {
		watch.disconnect();
		return seen;
	};
}

afterEach(() => {
	loads.clear();
	for (const k of Object.keys(mounts)) delete mounts[k];
	vi.useRealTimers();
});

describe('KeptPages', () => {
	it('keeps the last page on screen while the next loads, then swaps without a Loading… flash', async () => {
		mount();
		await release('A');
		const stop = watchForLoading();
		await userEvent.click(screen.getByRole('link', { name: 'to b' }));
		// A is still what you see and can use (no animation runs here, so not toBeVisible); B
		// loads out of sight and out of reach.
		expect(screen.getByRole('region', { name: 'A' }).closest('[aria-hidden]')).toBeNull();
		const waiting = screen.getByText('Loading…').closest('[aria-hidden="true"]');
		expect(waiting).toHaveAttribute('inert');
		expect(waiting).toHaveClass('invisible', 'absolute', 'h-0', 'overflow-hidden');
		expect(screen.queryByRole('region', { name: 'B' })).toBeNull();
		await release('B');
		expect(screen.getByRole('region', { name: 'B' })).toBeInTheDocument();
		expect(screen.queryByRole('region', { name: 'A' })).toBeNull();
		expect(document.querySelector('[aria-hidden="true"]')).toBeNull();
		expect(stop()).toBe(false);
	});

	it('the page being left keeps its own location, not the new URL', async () => {
		mount('/b?x=1');
		await release('B');
		await userEvent.click(screen.getByRole('link', { name: 'to a' }));
		expect(screen.getByRole('region', { name: 'B' })).toHaveTextContent('/b?x=1');
	});

	it('says the page is busy while the next one loads', async () => {
		mount();
		await release('A');
		const box = screen.getByRole('region', { name: 'A' }).closest('.relative');
		expect(box).not.toHaveAttribute('aria-busy');
		await userEvent.click(screen.getByRole('link', { name: 'to b' }));
		expect(box).toHaveAttribute('aria-busy', 'true');
		await release('B');
		expect(box).not.toHaveAttribute('aria-busy');
	});

	it('a page with nothing to load replaces the last one at once', async () => {
		mount();
		await release('A');
		await userEvent.click(screen.getByRole('link', { name: 'to plain' }));
		expect(screen.getByRole('region', { name: 'Plain' })).toBeInTheDocument();
		expect(screen.queryByRole('region', { name: 'A' })).toBeNull();
	});

	it(`a slow page shows anyway after ${KEEP_MAX_MS} ms, with its own Loading…`, async () => {
		mount();
		await release('A');
		vi.useFakeTimers({ shouldAdvanceTime: true });
		await userEvent.click(screen.getByRole('link', { name: 'to b' }));
		await act(async () => vi.advanceTimersByTime(KEEP_MAX_MS - 50));
		expect(screen.getByRole('region', { name: 'A' })).toBeInTheDocument();
		await act(async () => vi.advanceTimersByTime(100));
		expect(screen.queryByRole('region', { name: 'A' })).toBeNull();
		expect(loadingOnScreen()).toHaveLength(1);
		await release('B');
		expect(screen.getByRole('region', { name: 'B' })).toBeInTheDocument();
	});

	it("a page whose code is still downloading holds the last one up too, through its data's load", async () => {
		mount();
		await release('A');
		const stop = watchForLoading();
		await userEvent.click(screen.getByRole('link', { name: 'to lazy' }));
		expect(screen.getByRole('region', { name: 'A' }).closest('[aria-hidden]')).toBeNull();
		await act(async () => codeArrives());
		// The code is in, its data isn't: still A.
		expect(screen.getByRole('region', { name: 'A' }).closest('[aria-hidden]')).toBeNull();
		await release('Lazy');
		expect(screen.getByRole('region', { name: 'Lazy' })).toBeInTheDocument();
		expect(screen.queryByRole('region', { name: 'A' })).toBeNull();
		expect(stop()).toBe(false);
	});

	it('going back before the next page is ready keeps the last one as it was, never remounted', async () => {
		mount();
		await release('A');
		await userEvent.click(screen.getByRole('link', { name: 'to b' }));
		await userEvent.click(screen.getByRole('button', { name: 'Back' }));
		expect(screen.getByRole('region', { name: 'A' })).toBeInTheDocument();
		expect(screen.queryByText('Loading…')).toBeNull();
		expect(mounts.A).toBe(1);
	});

	it('moves within a page render in place: its search, and /ask → /ask/:id', async () => {
		mount('/b');
		await release('B');
		await userEvent.click(screen.getByRole('link', { name: 'to b x' }));
		expect(screen.getByRole('region', { name: 'B' })).toHaveTextContent('/b?x=1');
		await userEvent.click(screen.getByRole('link', { name: 'to ask' }));
		await release('Ask');
		await userEvent.click(screen.getByRole('link', { name: 'to chat' }));
		expect(screen.getByRole('region', { name: 'Ask' })).toHaveTextContent('/ask/7');
		expect(mounts.Ask).toBe(1);
	});
});
