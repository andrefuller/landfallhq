import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	notInArray,
	or,
	type SQL,
	type SQLWrapper,
	sql,
} from 'drizzle-orm';
import { todayIn } from '../../shared/dates.js';
import {
	BOARD_KINDS,
	type Facet,
	REVIEW_PAGE,
	type ReviewFilter,
	type ReviewSectionName,
} from '../../shared/matches.js';
import type { Db } from '../db/client.js';
import { match, watchedBoard } from '../db/schema.js';
import { readSettings } from '../settings.js';

export type MatchRow = typeof match.$inferSelect;
type Paged = 'later' | 'watched' | 'earlier';
type Cursor = [outside: number, quickFit: number, firstSeenAt: number, id: number];

const ALERT_KINDS = { linkedin: 'LinkedIn alerts', other: 'Other alerts' } as const;
const ORDER = [asc(match.outside), desc(match.quickFit), desc(match.firstSeenAt), asc(match.id)];
const NO = sql`0`;

/** A row of an alert kind: its source, or another source it also arrived from. */
const fromAlert = (kind: string) =>
	sql`(${match.source} = ${kind} or ${kind} in (select value from json_each(${match.otherSources})))`;

/** The chips and text as SQL; `skip` leaves out one kind's chips and the text (for facets). */
function conditions(f: ReviewFilter, skip?: Facet['kind']): SQL[] {
	const out: SQL[] = [];
	if (skip !== 'board' && f.board.length) {
		const each = f.board.map((v) => {
			if (Object.hasOwn(ALERT_KINDS, v)) return fromAlert(v);
			const id = /^w:(\d{1,15})$/.exec(v)?.[1];
			return id ? eq(match.watchedBoardId, Number(id)) : NO;
		});
		out.push(or(...each) ?? NO);
	}
	if (skip !== 'company' && f.company.length) out.push(inArray(match.company, f.company));
	if (skip !== 'title' && f.title.length) out.push(inArray(match.title, f.title));
	if (!skip && f.q) {
		const p = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
		const like = (col: SQLWrapper) => sql`${col} like ${p} escape '\\'`;
		out.push(or(like(match.title), like(match.company), like(match.location)) ?? NO);
	}
	return out;
}

const base = (name: ReviewSectionName): SQL[] => {
	if (name === 'later') return [eq(match.state, 'later')];
	if (name === 'watched') return [eq(match.state, 'new'), inArray(match.source, [...BOARD_KINDS])];
	return [eq(match.state, 'new'), notInArray(match.source, [...BOARD_KINDS])];
};

export function encodeCursor(r: Pick<MatchRow, 'outside' | 'quickFit' | 'firstSeenAt' | 'id'>) {
	const key: Cursor = [r.outside ? 1 : 0, r.quickFit, r.firstSeenAt, r.id];
	return Buffer.from(JSON.stringify(key)).toString('base64url');
}

/** The sort key in a cursor, or null when it isn't four whole numbers, none negative. */
export function decodeCursor(s: string): Cursor | null {
	try {
		const v: unknown = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
		if (
			Array.isArray(v) &&
			v.length === 4 &&
			v.every((x) => Number.isSafeInteger(x) && (x as number) >= 0)
		)
			return v as Cursor;
	} catch {}
	return null;
}

/** Rows strictly after the cursor in ORDER (outside asc, quickFit desc, firstSeenAt desc, id asc). */
const afterKey = ([
	o,
	q,
	f,
	id,
]: Cursor) => sql`(${match.outside} > ${o} or (${match.outside} = ${o} and (
	${match.quickFit} < ${q} or (${match.quickFit} = ${q} and (
	${match.firstSeenAt} < ${f} or (${match.firstSeenAt} = ${f} and ${match.id} > ${id}))))))`;

type Settings = ReturnType<typeof readSettings>;

/** Today's list: the first topMatches filtered alert matches seen today in their time zone. */
function todayRows(db: Db, where: SQL[], today: string, now: number, s: Settings): MatchRow[] {
	const tz = s.dol.timeZone;
	// A day is at most 25 hours long, so nothing older than this can be today's.
	const recent = db
		.select()
		.from(match)
		.where(and(...base('today'), ...where, gte(match.lastSeenAt, now - 26 * 3_600_000)))
		.orderBy(...ORDER)
		.all();
	return recent
		.filter((r) => todayIn(tz, new Date(r.lastSeenAt)) === today)
		.slice(0, s.google.topMatches);
}

/** One page of a paged section; `skip` (today's ids) stays out of earlier. */
function section(db: Db, name: Paged, where: SQL[], skip: number[], after?: Cursor) {
	const conds = [...base(name), ...where];
	if (name === 'earlier' && skip.length) conds.push(notInArray(match.id, skip));
	const all = and(...conds);
	const total = () => db.select({ n: count() }).from(match).where(all).get()?.n ?? 0;
	const got = db
		.select()
		.from(match)
		.where(after ? and(all, afterKey(after)) : all)
		.orderBy(...ORDER)
		.limit(REVIEW_PAGE + 1)
		.all();
	const rows = got.slice(0, REVIEW_PAGE);
	const last = rows.at(-1);
	const next = got.length > REVIEW_PAGE && last ? encodeCursor(last) : null;
	return { rows, next, total };
}

/**
 * The Review page's sections, filtered (spec §6). `today` is the date in their time zone; today's
 * rows are worked out once, here, and `settings` (read by the caller, or here) once per request.
 */
export function reviewSections(
	db: Db,
	f: ReviewFilter,
	now: number,
	settings: Settings = readSettings(db),
) {
	const where = conditions(f);
	const date = todayIn(settings.dol.timeZone, new Date(now));
	const today = todayRows(db, where, date, now, settings);
	const todayIds = today.map((r) => r.id);
	const paged = (name: Paged) => {
		const { rows, next, total } = section(db, name, where, todayIds);
		return { rows, next, matched: total() };
	};
	const rows = {
		later: paged('later'),
		watched: paged('watched'),
		today: { rows: today, matched: today.length, next: null },
		earlier: paged('earlier'),
	} satisfies Record<ReviewSectionName, { rows: MatchRow[]; matched: number; next: string | null }>;
	const total = db.select({ n: count() }).from(match).where(eq(match.state, 'new')).get()?.n ?? 0;
	return {
		total,
		today: date,
		matched: rows.watched.matched + rows.today.matched + rows.earlier.matched,
		rows,
	};
}

/**
 * The next page of a section after a cursor; throws on a bad cursor (check it with decodeCursor).
 * `skipIds` are the ids the client shows in today's list. Earlier excludes exactly those rather
 * than recomputing today, so a swipe or a new alert between pages can't skip or repeat a row.
 */
export function reviewPage(db: Db, f: ReviewFilter, name: Paged, after: string, skipIds: number[]) {
	const key = decodeCursor(after);
	if (!key) throw new Error('bad cursor');
	const { rows, next } = section(db, name, conditions(f), skipIds, key);
	return { rows, next };
}

/**
 * Every board, company and title in new and later matches. A facet's count is how many rows it
 * would show if picked: the other kinds' chips apply, its own kind's and the text don't.
 */
export function reviewFacets(db: Db, f: ReviewFilter): Facet[] {
	const open = inArray(match.state, ['new', 'later']);
	const hits = (kind: Facet['kind']) => {
		const c = and(...conditions(f, kind));
		return c ? sql<number>`coalesce(sum(case when ${c} then 1 else 0 end), 0)` : count();
	};
	const boards: Facet[] = db
		.select({ id: watchedBoard.id, company: watchedBoard.company, count: hits('board') })
		.from(match)
		.innerJoin(watchedBoard, eq(match.watchedBoardId, watchedBoard.id))
		.where(open)
		.groupBy(watchedBoard.id)
		.orderBy(asc(watchedBoard.company), asc(watchedBoard.id))
		.all()
		.map((r) => ({
			kind: 'board',
			value: `w:${r.id}`,
			label: `${r.company} board`,
			count: Number(r.count),
		}));
	for (const [value, label] of Object.entries(ALERT_KINDS)) {
		const r = db
			.select({ rows: count(), count: hits('board') })
			.from(match)
			.where(and(open, fromAlert(value)))
			.get();
		if (r?.rows) boards.push({ kind: 'board', value, label, count: Number(r.count) });
	}
	const values = (kind: 'company' | 'title') => {
		const col = kind === 'company' ? match.company : match.title;
		const n = hits(kind);
		return db
			.select({ value: col, count: n })
			.from(match)
			.where(open)
			.groupBy(col)
			.orderBy(desc(n), asc(col))
			.all()
			.map((r): Facet => ({ kind, value: r.value, label: r.value, count: Number(r.count) }));
	};
	return [...boards, ...values('company'), ...values('title')];
}
