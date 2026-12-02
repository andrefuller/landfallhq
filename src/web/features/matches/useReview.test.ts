import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MatchItem, ReviewSection } from '../../../shared/matches';
import { REVIEW_MAX_CHIPS } from '../../../shared/matches-values';
import { json, mockRoutes } from '../../test-api';
import { matchItem, reviewResponse } from './fixtures';
import { FACETS_RETRY_MS, moveRow, reviewState, TYPE_MS, useReview } from './useReview';

const rows = (from: number, n: number, quickFit: number) =>
	Array.from({ length: n }, (_, i) =>
		matchItem({ id: from + i, title: `Role ${from + i}`, quickFit }),
	);
const paged = (items: ReturnType<typeof rows>, matched: number): ReviewSection => ({
	items,
	matched,
	next: 'c1',
});

describe('moveRow', () => {
	it("a row swiped past Look at later's boundary is counted there, and Undo takes the count back", () => {
		const late = rows(1, 3, 90).map((m) => ({ ...m, state: 'later' as const }));
		const low = matchItem({ id: 50, title: 'Low role', quickFit: 10, seenOn: '2026-11-06' });
		const d = reviewState(
			reviewResponse([low], [], {
				total: 10,
				matched: 10,
				sections: { later: paged(late, 7), earlier: paged([low], 10) },
			}),
		);
		const swiped = moveRow(d, low.id, { section: 'later', item: { ...low, state: 'later' } });
		expect(swiped.sections.later.items.map((m) => m.id)).toEqual([1, 2, 3]);
		expect(swiped.sections.later.matched).toBe(8);
		expect(swiped.sections.earlier.matched).toBe(9);
		expect(swiped.matched).toBe(9);

		const undone = moveRow(swiped, low.id, { section: 'earlier', item: low }, 'later');
		expect(undone.sections.later.matched).toBe(7);
		expect(undone.sections.earlier.matched).toBe(10);
		expect(undone.sections.earlier.items.map((m) => m.id)).toEqual([50]);
		expect(undone.total).toBe(10);
		expect(undone.matched).toBe(10);
	});

	it('the last row of a page comes back on Undo, since the next page starts after it', () => {
		const items = rows(1, 3, 50).map((m) => ({ ...m, seenOn: '2026-11-06' }));
		const d = reviewState(reviewResponse(items, [], { sections: { earlier: paged(items, 240) } }));
		const gone = moveRow(d, 3);
		expect(gone.sections.earlier.items.map((m) => m.id)).toEqual([1, 2]);
		const back = moveRow(gone, 3, { section: 'earlier', item: items[2] as (typeof items)[2] });
		expect(back.sections.earlier.items.map((m) => m.id)).toEqual([1, 2, 3]);
		expect(back.sections.earlier.matched).toBe(240);
	});

	it('a row past the boundary of a section with more to load is counted but not added', () => {
		const items = rows(1, 2, 50).map((m) => ({ ...m, seenOn: '2026-11-06' }));
		const d = reviewState(reviewResponse(items, [], { sections: { earlier: paged(items, 240) } }));
		const low = matchItem({ id: 9, title: 'Low', quickFit: 5, seenOn: '2026-11-06' });
		const moved = moveRow(d, 9, { section: 'earlier', item: low });
		expect(moved.sections.earlier.items.map((m) => m.id)).toEqual([1, 2]);
		expect(moved.sections.earlier.matched).toBe(241);
	});
});

describe('useReview', () => {
	const STORE = 'landfallhq.filters.review';
	const GET = 'GET /api/matches/review';
	const FACETS = 'GET /api/matches/facets';
	const stripeChip = { kind: 'company', kindLabel: 'Company', value: 'Stripe', label: 'Stripe' };
	const facet = (kind: 'board' | 'company' | 'title', value: string, label: string, count = 1) => ({
		kind,
		value,
		label,
		count,
	});
	const fetched = () => vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
	const one = matchItem({ id: 1, title: 'Staff Engineer' });

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('loads the facets, then the lists with the remembered chips', async () => {
		localStorage.setItem(STORE, JSON.stringify({ chips: [stripeChip] }));
		const facets = { facets: [facet('company', 'Stripe', 'Stripe')] };
		mockRoutes({
			[`${FACETS}?company=Stripe`]: () => facets,
			[`${GET}?company=Stripe`]: () => reviewResponse([one], [], { total: 9, matched: 1 }),
		});
		const { result } = renderHook(() => useReview());
		await waitFor(() => expect(result.current.data).not.toBeNull());
		expect(result.current.chips).toEqual([stripeChip]);
		expect(result.current.count).toEqual({ shown: 1, total: 9 });
		expect(fetched()).toEqual([
			'/api/matches/facets?company=Stripe',
			'/api/matches/review?company=Stripe',
		]);
	});

	it('changing chips saves them and asks again with them', async () => {
		mockRoutes({
			[FACETS]: () => ({ facets: [facet('company', 'Stripe', 'Stripe')] }),
			[`${FACETS}?company=Stripe`]: () => ({ facets: [] }),
			[GET]: () => reviewResponse([one], [], { total: 9, matched: 9 }),
			[`${GET}?company=Stripe`]: () => reviewResponse([], [], { total: 9, matched: 0 }),
		});
		const { result } = renderHook(() => useReview());
		await waitFor(() => expect(result.current.data).not.toBeNull());
		expect(result.current.count).toBeUndefined();
		act(() => result.current.changeChips([stripeChip]));
		expect(JSON.parse(localStorage.getItem(STORE) ?? '{}')).toEqual({ chips: [stripeChip] });
		await waitFor(() => expect(result.current.data?.matched).toBe(0));
		expect(result.current.count).toEqual({ shown: 0, total: 9 });
	});

	it('suggests by every typed word, without picked or empty ones', async () => {
		mockRoutes({
			[FACETS]: () => ({
				facets: [
					facet('company', 'Robert Half', 'Robert Half', 2),
					facet('company', 'Roberts', 'Roberts', 0),
					facet('title', 'Half Stack', 'Half Stack', 1),
				],
			}),
			[GET]: () => reviewResponse([one]),
		});
		const { result } = renderHook(() => useReview());
		await waitFor(() => expect(result.current.data).not.toBeNull());
		act(() => result.current.changeText('rob h'));
		expect(result.current.suggestions.map((s) => s.label)).toEqual(['Robert Half']);
		act(() => result.current.changeText('half'));
		expect(result.current.suggestions.map((s) => s.label)).toEqual(['Robert Half', 'Half Stack']);
	});

	it('stops suggesting a kind once it has the most chips the server takes', async () => {
		const companies = Array.from({ length: REVIEW_MAX_CHIPS + 1 }, (_, i) => `Co ${i}`);
		mockRoutes({
			[FACETS]: () => ({
				facets: [
					...companies.map((c) => facet('company', c, c)),
					facet('title', 'Co Lead', 'Co Lead'),
				],
			}),
			[GET]: () => reviewResponse([one]),
		});
		const { result } = renderHook(() => useReview());
		await waitFor(() => expect(result.current.data).not.toBeNull());
		const chip = (c: string) => ({
			kind: 'company' as const,
			kindLabel: 'Company',
			value: c,
			label: c,
		});
		act(() => result.current.changeChips(companies.slice(0, REVIEW_MAX_CHIPS - 1).map(chip)));
		act(() => result.current.changeText('co'));
		expect(result.current.suggestions.map((s) => s.label)).toContain(`Co ${REVIEW_MAX_CHIPS - 1}`);
		act(() => result.current.changeChips(companies.slice(0, REVIEW_MAX_CHIPS).map(chip)));
		// The last company would be one too many; other kinds are still offered.
		expect(result.current.suggestions.map((s) => s.label)).toEqual(['Co Lead']);
	});

	it('a failed first facets request is asked again later, and that answer prunes the chips', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const gone = { kind: 'board', kindLabel: 'Board', value: 'w:9', label: 'Gone board' };
		localStorage.setItem(STORE, JSON.stringify({ chips: [gone, stripeChip] }));
		let facetsUp = false;
		const facets = { facets: [facet('company', 'Stripe', 'Stripe')] };
		mockRoutes({
			[`${FACETS}?board=w%3A9&company=Stripe`]: () =>
				facetsUp ? facets : json(500, { error: 'boom' }),
			[`${FACETS}?company=Stripe`]: () => facets,
			[`${GET}?board=w%3A9&company=Stripe`]: () => reviewResponse([]),
			[`${GET}?company=Stripe`]: () => reviewResponse([one]),
		});
		const { result } = renderHook(() => useReview());
		// The lists still load, with the chips as remembered.
		await waitFor(() => expect(result.current.data).not.toBeNull());
		expect(result.current.chips).toHaveLength(2);
		facetsUp = true;
		await act(() => vi.advanceTimersByTimeAsync(FACETS_RETRY_MS));
		await waitFor(() => expect(result.current.chips).toEqual([stripeChip]));
		expect(JSON.parse(localStorage.getItem(STORE) ?? '{}')).toEqual({ chips: [stripeChip] });
		await waitFor(() => expect(result.current.data?.sections.today.items).toHaveLength(1));
	});

	it('shows no unfiltered count while typing settles; after a failed refetch, the last filtered one', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		mockRoutes({
			[FACETS]: () => ({ facets: [] }),
			[GET]: () => reviewResponse([one], [], { total: 312, matched: 312 }),
			[`${GET}?q=pay`]: () => reviewResponse([], [], { total: 312, matched: 28 }),
			[`${GET}?q=payx`]: () => json(500, { error: 'boom' }),
		});
		const { result } = renderHook(() => useReview());
		await waitFor(() => expect(result.current.data).not.toBeNull());
		act(() => result.current.changeText('pay'));
		// Filtering, but the data is still the unfiltered list: Clear only, no numbers.
		expect(result.current.count).toBeNull();
		await act(() => vi.advanceTimersByTimeAsync(TYPE_MS));
		await waitFor(() => expect(result.current.count).toEqual({ shown: 28, total: 312 }));
		act(() => result.current.changeText('payx'));
		await act(() => vi.advanceTimersByTimeAsync(TYPE_MS));
		await waitFor(() => expect(result.current.error).toBe(true));
		expect(result.current.count).toEqual({ shown: 28, total: 312 });
	});

	it('a Show more from before a new list landed is not sent with the old cursor', async () => {
		const page = (items: MatchItem[], next: string) =>
			reviewResponse(items, [], { sections: { earlier: { items, matched: 300, next } } });
		const old = rows(1, 2, 50).map((m) => ({ ...m, seenOn: '2026-11-06' }));
		const fresh = rows(10, 2, 50).map((m) => ({ ...m, seenOn: '2026-11-06' }));
		mockRoutes({
			[FACETS]: () => ({ facets: [facet('company', 'Stripe', 'Stripe')] }),
			[`${FACETS}?company=Stripe`]: () => ({ facets: [] }),
			[GET]: () => page(old, 'old'),
			[`${GET}?company=Stripe`]: () => page(fresh, 'new'),
			'GET /api/matches/review/page?section=earlier&after=old&company=Stripe': () => ({
				items: rows(90, 1, 1),
				next: null,
			}),
			'GET /api/matches/review/page?section=earlier&after=new&company=Stripe': () => ({
				items: rows(20, 1, 1).map((m) => ({ ...m, seenOn: '2026-11-06' })),
				next: null,
			}),
		});
		const { result } = renderHook(() => useReview());
		await waitFor(() => expect(result.current.data?.sections.earlier.next).toBe('old'));
		const stale = result.current.loadMore;
		act(() => result.current.changeChips([stripeChip]));
		await waitFor(() => expect(result.current.data?.sections.earlier.next).toBe('new'));
		await act(() => stale('earlier'));
		expect(fetched().filter((u) => u.includes('/page'))).toEqual([]);
		expect(result.current.data?.sections.earlier.items.map((m) => m.id)).toEqual([10, 11]);
		await act(() => result.current.loadMore('earlier'));
		expect(result.current.data?.sections.earlier.items.map((m) => m.id)).toEqual([10, 11, 20]);
	});
});
