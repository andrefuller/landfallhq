import { and, eq, inArray, like, lt } from 'drizzle-orm';
import {
	BOARD_KINDS,
	type Breakdown,
	type FitPart,
	type MatchSource,
	type Posting,
} from '../../shared/matches.js';
import type { Db } from '../db/client.js';
import { company, job, match, profileFact } from '../db/schema.js';
import { findDuplicates, normalize, similarTitle } from '../jobs/paste.js';
import { readSettings } from '../settings.js';
import { locationFit } from './location-fit.js';

const DAY_MS = 86_400_000;

/** normalized company|title|location: the same job across boards. */
export const textKey = (p: Pick<Posting, 'company' | 'title' | 'location'>): string =>
	[p.company, p.title, p.location ?? ''].map(normalize).join('|');

/** The board's own job ID where it has one, else the text key. */
export const matchKey = (p: Posting): string =>
	p.boardId ? `${p.source}:${p.boardId}` : textKey(p);

export type MatchRow = typeof match.$inferSelect;

const isRemote = (loc: string) => /remote|anywhere/i.test(loc);

/** Locations that could be the same place: both remote, one inside the other, or either unknown. */
function sameArea(a: string | null | undefined, b: string | null | undefined): boolean {
	const x = normalize(a ?? '');
	const y = normalize(b ?? '');
	if (!x || !y) return true;
	if (isRemote(x) && isRemote(y)) return true;
	return ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `);
}

/**
 * The stored match for the same role (spec §7): same company once normalized, a similar title and
 * a compatible location. Two postings from the same source that both have a board ID are the same
 * role only when the IDs are equal.
 */
export function findSameRole(
	tx: Pick<Db, 'select'>,
	p: { source: MatchSource; boardId?: string; company: string; title: string; location?: string },
): MatchRow | undefined {
	const co = normalize(p.company);
	if (!co) return undefined;
	// textKey starts with the normalized company, which has no LIKE wildcards in it.
	return tx
		.select()
		.from(match)
		.where(like(match.textKey, `${co}|%`))
		.orderBy(match.id)
		.all()
		.find(
			(m) =>
				normalize(m.company) === co &&
				!(m.source === p.source && m.boardId && p.boardId && m.boardId !== p.boardId) &&
				similarTitle(m.title, p.title) &&
				sameArea(m.location, p.location),
		);
}

/** `list` with `s` added once. */
export const withSource = (list: MatchSource[], s: MatchSource): MatchSource[] =>
	list.includes(s) ? list : [...list, s];

const isBoardSource = (s: MatchSource) => (BOARD_KINDS as readonly string[]).includes(s);

export type QuickFitContext = {
	targetTitles: string[];
	/** Their profile's role titles. */
	roleTitles: string[];
	locations: string[];
	remoteOk: boolean;
	/** normalize(name) of every company with a job in the pipeline. */
	pipelineCompanies: Set<string>;
};

/** What storePostings needs: the database or a transaction on it. */
type Store = Pick<Db, 'select' | 'selectDistinct' | 'insert' | 'update'>;

export function quickFitContext(db: Pick<Db, 'select' | 'selectDistinct'>): QuickFitContext {
	const g = readSettings(db).google;
	const roleTitles = db
		.select({ title: profileFact.title })
		.from(profileFact)
		.where(eq(profileFact.kind, 'role'))
		.all()
		.map((r) => r.title?.trim() ?? '')
		.filter(Boolean);
	const pipelineCompanies = new Set(
		db
			.selectDistinct({ name: company.name })
			.from(job)
			.innerJoin(company, eq(job.companyId, company.id))
			.all()
			.map((r) => normalize(r.name)),
	);
	return {
		targetTitles: g.targetTitles,
		roleTitles: [...new Set(roleTitles)],
		locations: g.locations,
		remoteOk: g.remoteOk,
		pipelineCompanies,
	};
}

const LEVELS = ['staff', 'principal', 'senior', 'lead', 'sr'] as const;
const tokens = (s: string) => new Set(normalize(s).split(' ').filter(Boolean));

function jaccard(a: Set<string>, b: Set<string>): number {
	const shared = [...a].filter((t) => b.has(t)).length;
	const all = a.size + b.size - shared;
	return all === 0 ? 0 : shared / all;
}

const titlesOf = (ctx: QuickFitContext) => [...ctx.targetTitles, ...ctx.roleTitles];

/** Title up to 55: the full amount for a similar title, else by token overlap. */
export function titleScore(title: string, ctx: QuickFitContext): FitPart {
	const titles = titlesOf(ctx);
	const same = titles.find((t) => similarTitle(title, t));
	if (same) return { points: 55, max: 55, note: `Title matches "${same}"` };
	const own = tokens(title);
	let best = 0;
	let bestTitle = '';
	for (const t of titles) {
		const r = jaccard(own, tokens(t));
		if (r > best) [best, bestTitle] = [r, t];
	}
	const points = Math.round(55 * best);
	return points > 0
		? { points, max: 55, note: `Title close to "${bestTitle}"` }
		: { points: 0, max: 55, note: 'Title not close to yours' };
}

const LEVEL_WORDS = new Set(['staff', 'principal', 'senior', 'lead']);
/** Words split on any punctuation ("Senior/Staff" is two words), with "sr" read as "senior". */
const titleWords = (s: string) =>
	s
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.map((w) => (w === 'sr' ? 'senior' : w));

/** Whether a title has a level word (staff, principal, senior, lead, sr). */
export const hasLevelWord = (title: string) => titleWords(title).some((w) => LEVEL_WORDS.has(w));

/**
 * Whether a watched-board role is listed: its title has every word of one of their target titles,
 * and one of that title's level words when it has any. "Staff Engineer" lists "Staff Backend
 * Engineer, Payments" but not "Senior Engineer" or "Staff Accountant"; "Engineering Manager"
 * (no level word) lists any engineering manager. Profile role titles don't widen it. With no
 * target titles set, any title that scores is listed, as before. Support and developer relations
 * engineer roles are never listed (`SKIPPED_ROLES`). `ignoreLevel` is for a board
 * that never puts a level in the titles of their kind of role: only the other words must match.
 */
/**
 * Engineer roles that aren't their kind of work. Matched as whole adjacent words, so "Database
 * Support Engineer" is skipped but "Staff Engineer, Support Experiences" isn't.
 */
const SKIPPED_ROLES = ['support engineer', 'developer relations engineer', 'devrel engineer'];

export function titlePasses(
	title: string,
	ctx: QuickFitContext,
	{ ignoreLevel = false }: { ignoreLevel?: boolean } = {},
): boolean {
	const joined = ` ${titleWords(title).join(' ')} `;
	if (SKIPPED_ROLES.some((r) => joined.includes(` ${r} `))) return false;
	const targets = ctx.targetTitles.map(titleWords).filter((w) => w.length > 0);
	if (!targets.length) return titleScore(title, ctx).points > 0;
	const own = new Set(titleWords(title));
	return targets.some((w) => {
		const levels = w.filter((x) => LEVEL_WORDS.has(x));
		return (
			w.every((x) => LEVEL_WORDS.has(x) || own.has(x)) &&
			(ignoreLevel || levels.length === 0 || levels.some((l) => own.has(l)))
		);
	});
}

/**
 * Rank from what an alert gives (title, company, location), in code, no AI (spec §6). Title up to
 * 55, seniority 15, location 20, pipeline company 10. `why` names the parts that scored; it is
 * never a claim about them. `outside` is true when the location rules put the role out of reach.
 */
export function quickFit(
	p: Posting,
	ctx: QuickFitContext,
): { score: number; why: string; breakdown: Breakdown; outside: boolean } {
	const titles = titlesOf(ctx);
	const own = tokens(p.title);
	const targetWords = new Set(titles.flatMap((t) => [...tokens(t)]));
	const lv = LEVELS.find((l) => own.has(l) && targetWords.has(l));
	const breakdown: Breakdown = {
		title: titleScore(p.title, ctx),
		location: locationFit(p.location, p.workplace, ctx),
		level: lv
			? { points: 15, max: 15, note: `${lv[0]?.toUpperCase()}${lv.slice(1)} level` }
			: { points: 0, max: 15, note: 'No matching level' },
		pipeline: ctx.pipelineCompanies.has(normalize(p.company))
			? { points: 10, max: 10, note: 'Company in your pipeline' }
			: { points: 0, max: 10, note: 'Company not in your pipeline' },
	};
	const parts = [breakdown.title, breakdown.location, breakdown.level, breakdown.pipeline];
	return {
		score: parts.reduce((n, x) => n + x.points, 0),
		why: parts
			.filter((x) => x.points > 0)
			.map((x) => x.note)
			.join(' · '),
		breakdown,
		outside: breakdown.location.status === 'outside',
	};
}

/**
 * Stores an alert's postings. A posting whose key is stored, or that findSameRole says is the same
 * role, merges into that match (lastSeenAt, seenCount; a dismissed match stays dismissed; another
 * source is added to otherSources). A board match keeps its url, source and board scores. One that
 * duplicates a pipeline job keeps that job's id for the warning (§11). Run it inside a transaction
 * with whatever marks the email handled, so a retry can't count the same alert twice.
 */
export function storePostings(
	tx: Store,
	postings: Posting[],
	mailMessageId: number | null,
	now: number,
): { added: number; merged: number } {
	const ctx = quickFitContext(tx);
	let added = 0;
	let merged = 0;
	for (const p of postings) {
		const key = matchKey(p);
		const tk = textKey(p);
		const { score, why, breakdown, outside } = quickFit(p, ctx);
		const dup =
			findDuplicates(tx, {
				company: p.company,
				title: p.title,
				location: p.location,
				sourceUrl: p.url,
			})[0]?.id ?? null;
		const existing = tx.select().from(match).where(eq(match.key, key)).get() ?? findSameRole(tx, p);
		if (existing) {
			const seen = {
				lastSeenAt: now,
				seenCount: existing.seenCount + 1,
				mailMessageId,
				otherSources:
					existing.source === p.source
						? existing.otherSources
						: withSource(existing.otherSources, p.source),
				duplicateJobId: dup ?? existing.duplicateJobId,
			};
			tx.update(match)
				.set(
					isBoardSource(existing.source)
						? seen
						: {
								...seen,
								quickFit: score,
								why,
								breakdown,
								outside,
								workplace: p.workplace ?? existing.workplace,
							},
				)
				.where(eq(match.id, existing.id))
				.run();
			merged++;
		} else {
			tx.insert(match)
				.values({
					key,
					textKey: tk,
					boardId: p.boardId ?? null,
					source: p.source,
					title: p.title,
					company: p.company,
					location: p.location ?? null,
					url: p.url,
					quickFit: score,
					why,
					breakdown,
					outside,
					workplace: p.workplace ?? null,
					firstSeenAt: now,
					lastSeenAt: now,
					seenCount: 1,
					mailMessageId,
					duplicateJobId: dup,
				})
				.run();
			added++;
		}
	}
	return { added, merged };
}

/** Scores `new` and `later` matches again, e.g. after their quick fit settings change. */
export function rescoreMatches(db: Db): { rescored: number } {
	// One transaction: all scored with the same settings, or none (and one disk write, not one each).
	return db.transaction((tx) => {
		const ctx = quickFitContext(tx);
		const rows = tx
			.select()
			.from(match)
			.where(inArray(match.state, ['new', 'later']))
			.all();
		for (const r of rows) {
			const f = quickFit(
				{
					title: r.title,
					company: r.company,
					location: r.location ?? undefined,
					url: r.url,
					source: r.source,
					workplace: r.workplace ?? undefined,
				},
				ctx,
			);
			tx.update(match)
				.set({ quickFit: f.score, why: f.why, breakdown: f.breakdown, outside: f.outside })
				.where(eq(match.id, r.id))
				.run();
		}
		return { rescored: rows.length };
	});
}

/**
 * The daily clean-up: new alert matches not seen for matchKeepDays go. Saved and dismissed stay,
 * and board matches are left to the board check, which removes them when they leave the board.
 */
export function pruneMatches(db: Db, now: number): { deleted: number } {
	const days = readSettings(db).google.matchKeepDays;
	const r = db
		.delete(match)
		.where(
			and(
				eq(match.state, 'new'),
				inArray(match.source, ['linkedin', 'other']),
				lt(match.lastSeenAt, now - days * DAY_MS),
			),
		)
		.run();
	return { deleted: r.changes };
}
