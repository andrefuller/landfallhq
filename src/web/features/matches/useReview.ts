import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type {
	Facet,
	MatchItem,
	REVIEW_PAGED,
	ReviewPage,
	ReviewResponse,
	ReviewSectionName,
} from '../../../shared/matches';
import { REVIEW_MAX_CHIPS } from '../../../shared/matches-values';
import {
	type Chip,
	chipKey,
	loadChips,
	pruneChips,
	type Suggestion,
	saveFilter,
	wordPrefix,
} from '../../lib/chips';

export const REVIEW_URL = '/api/matches/review';
const PAGE_URL = '/api/matches/review/page';
const FACETS_URL = '/api/matches/facets';
const FILTER_KEY = 'review';
/** How long typing pauses before the text goes to the server. */
export const TYPE_MS = 300;
/** How long after a failed first facets request it is asked for again. */
export const FACETS_RETRY_MS = 10_000;

export type PagedSection = (typeof REVIEW_PAGED)[number];
const SECTIONS: ReviewSectionName[] = ['later', 'watched', 'today', 'earlier'];
const KINDS = ['board', 'company', 'title'] as const;
const KIND_LABEL: Record<Facet['kind'], string> = {
	board: 'Board',
	company: 'Company',
	title: 'Title',
};

/** The API's order: outside last, then quick fit, newest, id. */
export const byApiOrder = (a: MatchItem, b: MatchItem) =>
	Number(a.outside) - Number(b.outside) ||
	b.quickFit - a.quickFit ||
	b.firstSeenAt - a.firstSeenAt ||
	a.id - b.id;

/** The chips as query params (`board`, `company`, `title`, each repeated), kinds in that order. */
function chipParams(chips: Chip[]): string {
	const p = new URLSearchParams();
	for (const kind of KINDS) for (const c of chips) if (c.kind === kind) p.append(kind, c.value);
	return p.toString();
}

const withQuery = (url: string, query: string) => (query ? `${url}?${query}` : url);

/** The /review query for these chip params and typed text. */
function reviewQuery(chipQuery: string, q: string): string {
	const p = new URLSearchParams(chipQuery);
	if (q) p.set('q', q);
	return p.toString();
}

/**
 * The Review data plus each paged section's boundary: the last row of the latest /review or page
 * answer for it. The section's `next` cursor is that row's sort key, so a row sorting after it
 * comes with the next page, while one at or before it must be shown now.
 */
export type ReviewState = ReviewResponse & {
	edges: Partial<Record<ReviewSectionName, MatchItem>>;
};

/**
 * What the page shows: the Review state, plus the filter it was loaded with (`query`), today's ids
 * as that answer gave them (`skip`, for Earlier's pages), and which /review answer it came from.
 */
export type ReviewData = ReviewState & { query: string; skip: number[]; gen: number };

export function reviewState(r: ReviewResponse): ReviewState {
	const edges: ReviewState['edges'] = {};
	for (const name of SECTIONS) edges[name] = r.sections[name].items.at(-1);
	return { ...r, edges };
}

/**
 * Moves one row between sections and keeps the counts right. It leaves `from` (the section it is
 * in, loaded or not; without `from`, whichever loaded section holds it) and, with `to`, joins
 * that one in API order. A row past `to`'s boundary while it has more to load is counted but not
 * added; it comes with that section's next page.
 */
export function moveRow<S extends ReviewState>(
	d: S,
	id: number,
	to?: { section: ReviewSectionName; item: MatchItem },
	from?: ReviewSectionName,
): S {
	const sections = { ...d.sections };
	// `total` and `matched` count new matches only, so Look at later moves don't change them.
	let delta = 0;
	const leaving = from
		? [from]
		: SECTIONS.filter((name) => sections[name].items.some((m) => m.id === id));
	for (const name of leaving) {
		const s = sections[name];
		sections[name] = { ...s, items: s.items.filter((m) => m.id !== id), matched: s.matched - 1 };
		if (name !== 'later') delta--;
	}
	if (to) {
		const s = sections[to.section];
		const edge = d.edges[to.section];
		const onPage = !s.next || !edge || byApiOrder(to.item, edge) <= 0;
		sections[to.section] = {
			...s,
			items: onPage ? [...s.items, to.item].sort(byApiOrder) : s.items,
			matched: s.matched + 1,
		};
		if (to.section !== 'later') delta++;
	}
	return { ...d, total: d.total + delta, matched: d.matched + delta, sections };
}

/**
 * The Review page's data: chips and text, the filtered sections, paging and suggestions (§6).
 * `fresh` (a #match- link from Today) starts the visit with no chips, so the target isn't hidden;
 * the remembered chips stay stored, and picking chips saves as usual.
 */
export function useReview({ fresh = false }: { fresh?: boolean } = {}) {
	const [chips, setChips] = useState<Chip[]>(() => (fresh ? [] : loadChips(FILTER_KEY).chips));
	const [text, setText] = useState('');
	const [q, setQ] = useState('');
	const [facets, setFacets] = useState<Facet[] | null>(null);
	// The first facets answer prunes the remembered chips; only then does /review load.
	const [ready, setReady] = useState(false);
	const [data, setData] = useState<ReviewData | null>(null);
	const [error, setError] = useState(false);
	const [loading, setLoading] = useState<Partial<Record<PagedSection, boolean>>>({});
	const [pageFailed, setPageFailed] = useState<Partial<Record<PagedSection, boolean>>>({});
	// Bumped by Try again after a failed /review read.
	const [reviewTry, setReviewTry] = useState(0);

	const chipsRef = useRef(chips);
	chipsRef.current = chips;
	// Set once a facets answer has been checked against the remembered chips.
	const pruned = useRef(false);
	const [facetTry, setFacetTry] = useState(0);
	const facetSeq = useRef(0);
	const reviewSeq = useRef(0);
	// Bumped when a /review answer is shown: a page asked for under older data is dropped.
	const dataGen = useRef(0);

	const chipQuery = chipParams(chips);

	// Typing waits for a pause; an emptied box applies at once.
	useEffect(() => {
		const t = setTimeout(() => setQ(text.trim()), TYPE_MS);
		return () => clearTimeout(t);
	}, [text]);
	const changeText = useCallback((next: string) => {
		setText(next);
		if (!next.trim()) setQ('');
	}, []);

	const changeChips = useCallback((next: Chip[]) => {
		setChips(next);
		saveFilter(FILTER_KEY, { chips: next });
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: facetTry asks again after a failure
	useEffect(() => {
		const mine = ++facetSeq.current;
		let retry: ReturnType<typeof setTimeout> | undefined;
		api.get<{ facets: Facet[] }>(withQuery(FACETS_URL, chipQuery)).then(
			(r) => {
				if (mine !== facetSeq.current) return;
				setFacets(r.facets);
				if (!pruned.current) {
					// Once: forget remembered chips that no longer exist (a count of 0 still exists).
					pruned.current = true;
					const cur = chipsRef.current;
					const kept = pruneChips(cur, new Set(r.facets.map(chipKey)));
					if (kept.length !== cur.length) changeChips(kept);
				}
				setReady(true);
			},
			() => {
				if (mine !== facetSeq.current) return;
				// The lists load anyway, with the chips as remembered. Until one facets answer has
				// checked them, ask again a little later.
				setReady(true);
				if (!pruned.current) retry = setTimeout(() => setFacetTry((n) => n + 1), FACETS_RETRY_MS);
			},
		);
		return () => {
			facetSeq.current++;
			clearTimeout(retry);
		};
	}, [chipQuery, changeChips, facetTry]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reviewTry reads again after a failure
	useEffect(() => {
		if (!ready) return;
		const mine = ++reviewSeq.current;
		const query = reviewQuery(chipQuery, q);
		api.get<ReviewResponse>(withQuery(REVIEW_URL, query)).then(
			(r) => {
				if (mine !== reviewSeq.current) return;
				const skip = r.sections.today.items.map((m) => m.id);
				setData({ ...reviewState(r), query, skip, gen: ++dataGen.current });
				setError(false);
				setPageFailed({});
			},
			() => {
				if (mine === reviewSeq.current) setError(true);
			},
		);
	}, [ready, chipQuery, q, reviewTry]);

	async function loadMore(name: PagedSection) {
		const after = data?.sections[name].next;
		// `data` is this render's: if a newer /review answer landed since, its cursor is stale.
		if (!data || !after || loading[name] || data.gen !== dataGen.current) return;
		const mine = data.gen;
		const p = new URLSearchParams({ section: name, after });
		// Earlier skips today's list exactly as /review gave it, swiped rows included.
		if (name === 'earlier') for (const id of data.skip) p.append('skip', String(id));
		for (const [k, v] of new URLSearchParams(data.query)) p.append(k, v);
		setLoading((l) => ({ ...l, [name]: true }));
		setPageFailed((f) => ({ ...f, [name]: false }));
		try {
			const r = await api.get<ReviewPage>(`${PAGE_URL}?${p}`);
			if (mine !== dataGen.current) return;
			setData((d) => {
				// Only onto the data the cursor came from, at that cursor.
				if (!d || d.gen !== mine || d.sections[name].next !== after) return d;
				const have = new Set(SECTIONS.flatMap((s) => d.sections[s].items.map((m) => m.id)));
				const s = d.sections[name];
				return {
					...d,
					edges: { ...d.edges, [name]: r.items.at(-1) ?? d.edges[name] },
					sections: {
						...d.sections,
						[name]: {
							...s,
							items: [...s.items, ...r.items.filter((m) => !have.has(m.id))],
							next: r.next,
						},
					},
				};
			});
		} catch {
			if (mine === dataGen.current) setPageFailed((f) => ({ ...f, [name]: true }));
		} finally {
			setLoading((l) => ({ ...l, [name]: false }));
		}
	}

	const suggestions = useMemo((): Suggestion[] => {
		const picked = new Set(chips.map(chipKey));
		// A kind at the server's limit offers no more: one more chip would be refused.
		const full = new Set(
			KINDS.filter((k) => chips.filter((c) => c.kind === k).length >= REVIEW_MAX_CHIPS),
		);
		return (facets ?? [])
			.filter(
				(f) =>
					f.count > 0 && !full.has(f.kind) && !picked.has(chipKey(f)) && wordPrefix(f.label, text),
			)
			.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.count - a.count)
			.slice(0, 8)
			.map((f) => ({ ...f, kindLabel: KIND_LABEL[f.kind] }));
	}, [facets, chips, text]);

	const move = useCallback(
		(id: number, to?: { section: ReviewSectionName; item: MatchItem }, from?: ReviewSectionName) =>
			setData((d) => d && moveRow(d, id, to, from)),
		[],
	);

	const filtering = chips.length > 0 || text.trim() !== '';
	// The count names the shown data's numbers only when they are filtered: while typing settles,
	// or after a failed refetch, unfiltered data would read "312 of 312". Then: the last filtered
	// count, or none (null: Clear only).
	const count =
		!filtering || !data
			? undefined
			: data.query === reviewQuery(chipQuery, text.trim()) || data.query !== ''
				? { shown: data.matched, total: data.total }
				: null;

	return {
		chips,
		text,
		changeChips,
		changeText,
		suggestions,
		filtering,
		count,
		data,
		error,
		/** Reads the list again after a failed load. */
		retry: useCallback(() => setReviewTry((n) => n + 1), []),
		loading,
		pageFailed,
		loadMore,
		move,
	};
}
