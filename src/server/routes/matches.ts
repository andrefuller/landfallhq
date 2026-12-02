import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { todayIn } from '../../shared/dates.js';
import {
	BOARD_KINDS,
	type MatchesResponse,
	type MatchItem,
	type MatchSaveConflict,
	type MatchSaveResponse,
	type MatchTally,
	matchesQuery,
	matchSave,
	matchSaved,
	type ReviewPage,
	type ReviewResponse,
	reviewFilter,
	reviewPageQuery,
} from '../../shared/matches.js';
import { aiErrorBody, aiErrorStatus } from '../ai/run.js';
import {
	decodeCursor,
	type MatchRow,
	reviewFacets,
	reviewPage,
	reviewSections,
} from '../alerts/review.js';
import { job, match } from '../db/schema.js';
import { decisionsOn, suggestReview } from '../dol/review.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { normalizeUrl, pipelineDuplicates, pipelineOf } from '../jobs/paste.js';
import { readPosting } from '../jobs/read-posting.js';
import { readSettings } from '../settings.js';

/** Daily matches from alert emails (spec §6). Save goes through the paste flow. */
export function matchesRoutes(deps: Deps) {
	const { db } = deps;
	const app = new Hono<AppEnv>();

	/** The rows as the API sends them; `tz` saves a settings read when the caller has one. */
	const items = (rows: MatchRow[], tz = readSettings(db).dol.timeZone): MatchItem[] => {
		const ids = [...new Set(rows.map((r) => r.duplicateJobId).filter((i) => i !== null))];
		const dups = pipelineOf(db, ids, tz);
		return rows.map(
			({
				key: _k,
				textKey: _t,
				mailMessageId: _m,
				description: _d,
				watchedBoardId: _w,
				duplicateJobId,
				...r
			}) => {
				const d = duplicateJobId === null ? undefined : dups.get(duplicateJobId);
				return {
					...r,
					watched: BOARD_KINDS.some((k) => k === r.source),
					seenOn: todayIn(tz, new Date(r.lastSeenAt)),
					duplicate: d && duplicateJobId !== null ? { jobId: duplicateJobId, ...d } : null,
				};
			},
		);
	};

	app.get('/', (c) => {
		const q = matchesQuery.safeParse(c.req.query());
		if (!q.success) return c.json(badRequest, 400);
		const settings = readSettings(db);
		const rows = db
			.select()
			.from(match)
			.where(eq(match.state, q.data.state))
			.orderBy(asc(match.outside), desc(match.quickFit), desc(match.firstSeenAt), asc(match.id))
			.limit(q.data.limit)
			.all();
		const res: MatchesResponse = {
			matches: items(rows),
			today: todayIn(settings.dol.timeZone, new Date((deps.now ?? Date.now)())),
			topMatches: settings.google.topMatches,
			keepDays: settings.google.matchKeepDays,
		};
		return c.json(res);
	});

	// The Review page (spec §6): chips repeat (`board`, `company`, `title`), `q` is the text.
	const filterOf = (c: Context<AppEnv>) => {
		const qs = c.req.queries();
		return reviewFilter.safeParse({
			board: qs.board ?? [],
			company: qs.company ?? [],
			title: qs.title ?? [],
			q: qs.q?.[0] ?? '',
		});
	};

	app.get('/review', (c) => {
		const f = filterOf(c);
		if (!f.success) return c.json(badRequest, 400);
		const now = (deps.now ?? Date.now)();
		// Settings once for the whole answer: today's rows, every section's items and the fields.
		const settings = readSettings(db);
		const s = reviewSections(db, f.data, now, settings);
		const section = ({ rows, matched, next }: (typeof s.rows)['later']) => ({
			items: items(rows, settings.dol.timeZone),
			matched,
			next,
		});
		const res: ReviewResponse = {
			total: s.total,
			matched: s.matched,
			today: s.today,
			topMatches: settings.google.topMatches,
			keepDays: settings.google.matchKeepDays,
			sections: {
				later: section(s.rows.later),
				watched: section(s.rows.watched),
				today: section(s.rows.today),
				earlier: section(s.rows.earlier),
			},
		};
		return c.json(res);
	});

	app.get('/review/page', (c) => {
		const f = filterOf(c);
		const p = reviewPageQuery.safeParse({
			section: c.req.query('section'),
			after: c.req.query('after'),
			skip: c.req.queries('skip') ?? [],
		});
		if (!f.success || !p.success || !decodeCursor(p.data.after)) return c.json(badRequest, 400);
		const r = reviewPage(db, f.data, p.data.section, p.data.after, p.data.skip);
		const res: ReviewPage = { items: items(r.rows), next: r.next };
		return c.json(res);
	});

	app.get('/facets', (c) => {
		const f = filterOf(c);
		if (!f.success) return c.json(badRequest, 400);
		return c.json({ facets: reviewFacets(db, f.data) });
	});

	// Today's saves and dismissals, with the day cut at midnight in the DOL time zone.
	app.get('/tally', (c) => {
		const tz = readSettings(db).dol.timeZone;
		const today = todayIn(tz, new Date((deps.now ?? Date.now)()));
		const res: MatchTally = decisionsOn(db, today, tz);
		return c.json(res);
	});

	/** A decision changed on the day of `at`: that day's "Searched for jobs" suggestion follows. */
	const reviewed = (at: number | null) => {
		if (at !== null) suggestReview(db, at, (deps.now ?? Date.now)());
	};

	app.post('/:id/dismiss', (c) => {
		const id = idOf(c.req.param('id'));
		const row =
			id === null
				? undefined
				: db
						.update(match)
						.set({ state: 'dismissed', decidedAt: (deps.now ?? Date.now)() })
						.where(eq(match.id, id))
						.returning()
						.get();
		if (!row) return c.json(notFound, 404);
		reviewed(row.decidedAt);
		return c.json(items([row])[0]);
	});

	const move =
		(from: MatchRow['state'][], to: MatchRow['state']) => (idRaw: string | undefined) => {
			const id = idOf(idRaw);
			const cur = id === null ? undefined : db.select().from(match).where(eq(match.id, id)).get();
			if (!cur) return { status: 404 as const, body: notFound };
			const row = db
				.update(match)
				.set({ state: to, decidedAt: null })
				.where(and(eq(match.id, cur.id), inArray(match.state, from)))
				.returning()
				.get();
			// An undone decision leaves that day's review suggestion one shorter (or gone).
			if (row) reviewed(cur.decidedAt);
			return row
				? { status: 200 as const, body: items([row])[0] }
				: { status: 409 as const, body: { error: 'conflict' } };
		};
	const later = move(['new', 'dismissed'], 'later');
	const undo = move(['later', 'dismissed'], 'new');
	// Look at later, and Undo for a swipe.
	app.post('/:id/later', (c) => {
		const r = later(c.req.param('id'));
		return c.json(r.body, r.status);
	});
	app.post('/:id/new', (c) => {
		const r = undo(c.req.param('id'));
		return c.json(r.body, r.status);
	});

	// Reads the posting into a job draft, unless it is already in the pipeline and not forced.
	// Saves nothing: the job form saves the job, then calls /saved.
	app.post('/:id/save', async (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : db.select().from(match).where(eq(match.id, id)).get();
		if (!row) return c.json(notFound, 404);
		const body = matchSave.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		if (!body.data.force) {
			const duplicates = pipelineDuplicates(
				db,
				{
					company: row.company,
					title: row.title,
					location: row.location ?? undefined,
					sourceUrl: row.url,
				},
				readSettings(db).dol.timeZone,
			);
			if (duplicates.length) {
				const conflict: MatchSaveConflict = { error: 'conflict', duplicates };
				return c.json(conflict, 409);
			}
		}
		// A board match has no feed text to fall back on, and the page is not ours to fetch blind.
		if (!row.description?.trim() && (BOARD_KINDS as readonly string[]).includes(row.source)) {
			const res: MatchSaveResponse = { needText: true, sourceUrl: row.url, matchId: row.id };
			return c.json(res);
		}
		const out = await readPosting(deps, { url: row.url, text: row.description ?? undefined });
		if (!out.ok) return c.json(aiErrorBody(out), aiErrorStatus(out.error));
		const res: MatchSaveResponse = { ...out.res, matchId: row.id };
		return c.json(res);
	});

	// The job form saved a job from this match: only a new or later match, only by a job from its posting.
	app.post('/:id/saved', async (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : db.select().from(match).where(eq(match.id, id)).get();
		if (!row) return c.json(notFound, 404);
		const body = matchSaved.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { jobId } = body.data;
		const made = db.select({ sourceUrl: job.sourceUrl }).from(job).where(eq(job.id, jobId)).get();
		if (!made?.sourceUrl || normalizeUrl(made.sourceUrl) !== normalizeUrl(row.url))
			return c.json(badRequest, 400);
		const saved = db
			.update(match)
			.set({ state: 'saved', jobId, decidedAt: (deps.now ?? Date.now)() })
			.where(and(eq(match.id, row.id), inArray(match.state, ['new', 'later'])))
			.returning()
			.get();
		if (!saved) return c.json({ error: 'conflict' }, 409);
		reviewed(saved.decidedAt);
		return c.json(items([saved])[0]);
	});

	return app;
}
