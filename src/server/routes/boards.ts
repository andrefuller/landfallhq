import { and, asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { BoardKind, WatchedBoardItem } from '../../shared/matches.js';
import { BoardsBusyError, checkBoards, MatchesPausedError } from '../boards/check.js';
import { boardCompany } from '../boards/feeds.js';
import { BoardFeedError, fetchBoard, fetchBoardMeta } from '../boards/fetch.js';
import { parseBoardUrl } from '../boards/url.js';
import { match, watchedBoard } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';

const boardAdd = z.object({ url: z.string().trim().min(1).max(2000) }).strict();
const boardPatch = z.object({ company: z.string().trim().min(1).max(120) }).strict();

const publicUrl = (kind: BoardKind, slug: string) =>
	kind === 'greenhouse'
		? `https://boards.greenhouse.io/${slug}`
		: kind === 'lever'
			? `https://jobs.lever.co/${slug}`
			: `https://jobs.ashbyhq.com/${slug}`;

/** The company boards they watch (spec §3). */
export function boardsRoutes(deps: Deps) {
	const { db } = deps;
	const app = new Hono<AppEnv>();
	const one = (id: number): WatchedBoardItem | undefined =>
		db.select().from(watchedBoard).where(eq(watchedBoard.id, id)).get();

	app.get('/', (c) => {
		const boards: WatchedBoardItem[] = db
			.select()
			.from(watchedBoard)
			.orderBy(asc(watchedBoard.company), asc(watchedBoard.id))
			.all();
		return c.json({ boards });
	});

	app.post('/', async (c) => {
		const body = boardAdd.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const parsed = parseBoardUrl(body.data.url);
		if (!parsed)
			return c.json(
				{ error: 'not_a_board', message: 'Paste the Greenhouse, Lever or Ashby link instead' },
				400,
			);
		const { kind, slug } = parsed;
		const where = and(eq(watchedBoard.kind, kind), eq(watchedBoard.slug, slug));
		if (db.select({ id: watchedBoard.id }).from(watchedBoard).where(where).get())
			return c.json({ error: 'exists' }, 409);
		try {
			await fetchBoard(deps, kind, slug);
		} catch (e) {
			if (e instanceof BoardFeedError) return c.json({ error: 'unreadable', code: e.code }, 422);
			throw e;
		}
		let meta: unknown;
		if (kind === 'greenhouse') meta = await fetchBoardMeta(deps, kind, slug).catch(() => undefined);
		const added = db
			.insert(watchedBoard)
			.values({
				kind,
				slug,
				company: boardCompany(kind, slug, meta),
				url: publicUrl(kind, slug),
				addedAt: (deps.now ?? Date.now)(),
			})
			.onConflictDoNothing()
			.returning()
			.get();
		if (!added) return c.json({ error: 'exists' }, 409);
		try {
			await checkBoards(deps, { boardId: added.id });
		} catch (e) {
			// A run in progress, or Resume, picks the new board up; the board is added either way.
			if (!(e instanceof BoardsBusyError || e instanceof MatchesPausedError)) throw e;
		}
		return c.json(one(added.id), 201);
	});

	app.post('/check', async (c) => {
		try {
			return c.json(await checkBoards(deps));
		} catch (e) {
			if (e instanceof BoardsBusyError) return c.json({ error: 'busy' }, 409);
			if (e instanceof MatchesPausedError) return c.json({ error: 'matches_paused' }, 409);
			throw e;
		}
	});

	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = boardPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const row =
			id === null
				? undefined
				: db
						.update(watchedBoard)
						.set({ company: body.data.company })
						.where(eq(watchedBoard.id, id))
						.returning()
						.get();
		return row ? c.json(row) : c.json(notFound, 404);
	});

	// New matches go with the board; later, saved and dismissed ones stay (their link is nulled).
	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !one(id)) return c.json(notFound, 404);
		db.transaction((tx) => {
			tx.delete(match)
				.where(and(eq(match.watchedBoardId, id), eq(match.state, 'new')))
				.run();
			// Unlink the matches that stay (saved, dismissed, later) from the deleted board.
			tx.update(match).set({ watchedBoardId: null }).where(eq(match.watchedBoardId, id)).run();
			tx.delete(watchedBoard).where(eq(watchedBoard.id, id)).run();
		});
		return c.json({ ok: true });
	});

	return app;
}
