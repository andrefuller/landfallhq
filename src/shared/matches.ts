import { z } from 'zod';
import type { PasteJobResponse, PipelineDuplicate } from './api.js';
import { REVIEW_MAX_CHIPS } from './matches-values.js';

export { REVIEW_MAX_CHIPS, REVIEW_PAGE } from './matches-values.js';

/** Where a match came from. Indeed is not a source. */
export const BOARD_KINDS = ['greenhouse', 'lever', 'ashby'] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];

export const MATCH_SOURCES = ['linkedin', 'other', ...BOARD_KINDS] as const;
export type MatchSource = (typeof MATCH_SOURCES)[number];

export const MATCH_STATES = ['new', 'later', 'saved', 'dismissed'] as const;
export type MatchState = (typeof MATCH_STATES)[number];

/** One part of the quick fit: points earned out of the most it can give, and why. */
export type FitPart = { points: number; max: number; note: string };

export type Breakdown = {
	title: FitPart;
	location: FitPart & { status: 'ok' | 'unknown' | 'outside' };
	level: FitPart;
	pipeline: FitPart;
};

/** A board you watch (Greenhouse, Lever or Ashby). It holds no secrets. */
export type WatchedBoardItem = {
	id: number;
	kind: BoardKind;
	slug: string;
	company: string;
	url: string;
	addedAt: number;
	lastCheckedAt: number | null;
	lastError: string | null;
	lastFailedAt: number | null;
	openRoles: number;
	matching: number;
};

/** One job in an alert email. */
export type Posting = {
	title: string;
	company: string;
	location?: string;
	url: string;
	boardId?: string;
	source: MatchSource;
	workplace?: 'remote' | 'hybrid' | 'onsite';
};

export const matchesQuery = z.object({
	state: z.enum(MATCH_STATES).default('new'),
	limit: z.coerce.number().int().min(1).max(200).default(100),
});

/** A match as GET /api/matches returns it. */
export type MatchItem = {
	id: number;
	source: MatchSource;
	boardId: string | null;
	title: string;
	company: string;
	location: string | null;
	url: string;
	quickFit: number;
	why: string;
	firstSeenAt: number;
	lastSeenAt: number;
	/** YYYY-MM-DD of lastSeenAt in your time zone; today's list is the matches seen today. */
	seenOn: string;
	seenCount: number;
	state: MatchState;
	jobId: number | null;
	/** Null for rows scored before breakdowns existed, until they're rescored. */
	breakdown: Breakdown | null;
	outside: boolean;
	postedAt: number | null;
	pay: string | null;
	goneAt: number | null;
	otherSources: MatchSource[];
	/** True when the match came from a watched board. */
	watched: boolean;
	/** The pipeline job this posting duplicates: "Already in your pipeline: {status} {date}". */
	duplicate: { jobId: number; status: string; date: string } | null;
};

/** Today's decisions, counted in the DOL time zone. */
export type MatchTally = { saved: number; dismissed: number };

export type MatchesResponse = {
	matches: MatchItem[];
	/** YYYY-MM-DD in your time zone. */
	today: string;
	/** How many of today's matches make the daily list (google.topMatches). */
	topMatches: number;
	/** New matches not seen for this many days are deleted (google.matchKeepDays). */
	keepDays: number;
};

export const matchSave = z.object({ force: z.boolean().optional() }).strict();
export const matchSaved = z.object({ jobId: z.number().int().positive() }).strict();

/** POST /api/matches/:id/save: the paste flow's draft for the job form, for this match. */
export type MatchSaveResponse = PasteJobResponse & { matchId: number };
/** POST /api/matches/:id/save, 409: the posting is already in the pipeline. */
export type MatchSaveConflict = { error: 'conflict'; duplicates: PipelineDuplicate[] };

const chipValues = z.array(z.string()).max(REVIEW_MAX_CHIPS).default([]);

/** The Review chips and text (spec §6). Kinds AND together; values within a kind OR. */
export const reviewFilter = z.object({
	/** 'w:<watchedBoardId>' | 'linkedin' | 'other' */
	board: chipValues,
	/** Exact match.company */
	company: chipValues,
	/** Exact match.title */
	title: chipValues,
	q: z.string().max(200).default(''),
});
export type ReviewFilter = z.infer<typeof reviewFilter>;

export const REVIEW_PAGED = ['later', 'watched', 'earlier'] as const;
/** GET /api/matches/review/page. `skip` repeats: the ids in the client's today list. */
export const reviewPageQuery = z.object({
	section: z.enum(REVIEW_PAGED),
	after: z.string().min(1),
	skip: z.array(z.coerce.number().int().positive()).max(100).default([]),
});
export type ReviewSectionName = 'later' | 'watched' | 'today' | 'earlier';
/** `matched` is the section's count after the filter; `next` is a cursor, null when nothing is left. */
export type ReviewSection = { items: MatchItem[]; matched: number; next: string | null };

/** GET /api/matches/review. `total` ignores the filter; `matched` applies it. */
export type ReviewResponse = {
	total: number;
	matched: number;
	today: string;
	topMatches: number;
	keepDays: number;
	sections: Record<ReviewSectionName, ReviewSection>;
};

/** GET /api/matches/review/page?section=&after= */
export type ReviewPage = { items: MatchItem[]; next: string | null };

/** GET /api/matches/facets: a suggestion and how many rows it would show if picked. */
export type Facet = {
	kind: 'board' | 'company' | 'title';
	value: string;
	label: string;
	count: number;
};
