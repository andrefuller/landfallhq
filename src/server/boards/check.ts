import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { ZodError } from 'zod';
import {
	findSameRole,
	hasLevelWord,
	quickFit,
	quickFitContext,
	textKey,
	titlePasses,
	withSource,
} from '../alerts/matches.js';
import { match, watchedBoard } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { findDuplicates } from '../jobs/paste.js';
import { readSettings } from '../settings.js';
import { type BoardRole, parseFeed } from './feeds.js';
import { BoardFeedError, fetchBoard } from './fetch.js';

/** A board check is already running (the schedule, or Check now). */
export class BoardsBusyError extends Error {
	constructor() {
		super('a board check is already running');
		this.name = 'BoardsBusyError';
	}
}

/** New matches are paused (Settings `matches.paused`): no board is checked until Resume. */
export class MatchesPausedError extends Error {
	constructor() {
		super('new matches are paused');
		this.name = 'MatchesPausedError';
	}
}

export type BoardsResult = {
	boards: number;
	failed: number;
	added: number;
	merged: number;
	gone: number;
};

type Board = typeof watchedBoard.$inferSelect;
type Tx = Parameters<Parameters<Deps['db']['transaction']>[0]>[0];

let running = false;

/**
 * Checks the watched boards one at a time (spec §3). A board whose feed fails is marked with the
 * error code and its matches are left alone; the others still run. Roles whose title passes the
 * title rule are stored or merged; matches whose role left the board are removed (new) or marked
 * gone (later). Each board's writes are one transaction, after its fetch. Refused while new
 * matches are paused.
 */
export async function checkBoards(
	deps: Deps,
	opts: { boardId?: number } = {},
): Promise<BoardsResult> {
	if (readSettings(deps.db).matches.paused) throw new MatchesPausedError();
	if (running) throw new BoardsBusyError();
	running = true;
	try {
		const now = () => (deps.now ?? Date.now)();
		const boards = deps.db
			.select()
			.from(watchedBoard)
			.where(opts.boardId === undefined ? undefined : eq(watchedBoard.id, opts.boardId))
			.orderBy(watchedBoard.id)
			.all();
		const total: BoardsResult = { boards: boards.length, failed: 0, added: 0, merged: 0, gone: 0 };
		for (const b of boards) {
			let roles: BoardRole[];
			try {
				roles = parseFeed(b.kind, await fetchBoard(deps, b.kind, b.slug));
				// A board that listed roles last time and none now is more likely a glitch than a
				// hiring freeze: fail this check rather than clear its matches. Empty twice in a row
				// is believed.
				if (roles.length === 0 && b.openRoles > 0 && b.lastError !== 'empty')
					throw new BoardFeedError('empty');
			} catch (e) {
				if (!(e instanceof BoardFeedError || e instanceof ZodError)) throw e;
				const code = e instanceof BoardFeedError ? e.code : 'bad_shape';
				deps.db
					.update(watchedBoard)
					.set({ lastError: code, lastFailedAt: now() })
					.where(eq(watchedBoard.id, b.id))
					.run();
				total.failed++;
				continue;
			}
			const r = deps.db.transaction((tx) => storeBoard(tx, b, roles, now()));
			total.added += r.added;
			total.merged += r.merged;
			total.gone += r.gone;
		}
		return total;
	} finally {
		running = false;
	}
}

function storeBoard(
	tx: Tx,
	b: Board,
	roles: BoardRole[],
	now: number,
): { added: number; merged: number; gone: number } {
	// Removed while its feed was being read.
	if (!tx.select().from(watchedBoard).where(eq(watchedBoard.id, b.id)).get())
		return { added: 0, merged: 0, gone: 0 };
	const ctx = quickFitContext(tx);
	// A board that never puts a level in the titles of their kind of role (Supabase: "Software
	// Engineer - Auth", while "Senior Contracts Manager" doesn't count) would list nothing against
	// "Staff Engineer", so its titles need only the target's other words.
	const ignoreLevel = !roles.some(
		(r) => hasLevelWord(r.title) && titlePasses(r.title, ctx, { ignoreLevel: true }),
	);
	const passing = roles.filter((r) => titlePasses(r.title, ctx, { ignoreLevel }));
	tx.update(watchedBoard)
		.set({ lastCheckedAt: now, lastError: null, openRoles: roles.length, matching: passing.length })
		.where(eq(watchedBoard.id, b.id))
		.run();
	let added = 0;
	let merged = 0;
	for (const r of passing) {
		const p = {
			title: r.title,
			company: b.company,
			location: r.location,
			url: r.url,
			boardId: r.boardId,
			source: b.kind,
			workplace: r.workplace,
		};
		const fit = quickFit(p, ctx);
		const key = `${b.kind}:${r.boardId}`;
		const board = {
			key,
			textKey: textKey(p),
			boardId: r.boardId,
			source: b.kind,
			title: r.title,
			company: b.company,
			location: r.location ?? null,
			url: r.url,
			workplace: r.workplace ?? null,
			description: r.description,
			postedAt: r.postedAt,
			pay: r.pay,
			watchedBoardId: b.id,
			quickFit: fit.score,
			why: fit.why,
			breakdown: fit.breakdown,
			outside: fit.outside,
			lastSeenAt: now,
			goneAt: null,
		};
		const same = tx.select().from(match).where(eq(match.key, key)).get();
		if (same) {
			tx.update(match).set(board).where(eq(match.id, same.id)).run();
			merged++;
			continue;
		}
		// The same role from an alert becomes the board's version, keeping its state.
		const alert = findSameRole(tx, p);
		if (alert && alert.watchedBoardId === null) {
			tx.update(match)
				.set({ ...board, otherSources: withSource(alert.otherSources, alert.source) })
				.where(eq(match.id, alert.id))
				.run();
			merged++;
			continue;
		}
		const dup =
			findDuplicates(tx, {
				company: p.company,
				title: p.title,
				location: p.location,
				sourceUrl: p.url,
			})[0]?.id ?? null;
		tx.insert(match)
			.values({ ...board, firstSeenAt: now, seenCount: 1, duplicateJobId: dup })
			.run();
		added++;
	}
	// Roles that left the board: new ones go, later ones are marked; saved and dismissed stay.
	const ids = roles.map((r) => r.boardId);
	const left = and(
		eq(match.watchedBoardId, b.id),
		ids.length ? notInArray(match.boardId, ids) : undefined,
	);
	const deleted = tx
		.delete(match)
		.where(and(left, eq(match.state, 'new')))
		.run().changes;
	const marked = tx
		.update(match)
		.set({ goneAt: now })
		.where(and(left, eq(match.state, 'later'), isNull(match.goneAt)))
		.run().changes;
	// Still on the board but no longer listed (the title rule or target titles changed): a new one
	// goes, unless an alert also brought it. Look at later, saved and dismissed ones stay.
	const listed = passing.map((r) => r.boardId);
	const unlisted = tx
		.delete(match)
		.where(
			and(
				eq(match.watchedBoardId, b.id),
				eq(match.state, 'new'),
				sql`${match.otherSources} = '[]'`,
				listed.length ? notInArray(match.boardId, listed) : undefined,
			),
		)
		.run().changes;
	return { added, merged, gone: deleted + marked + unlisted };
}
