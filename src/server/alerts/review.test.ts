import { eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { type ReviewFilter, reviewFilter } from '../../shared/matches.js';
import type { Db } from '../db/client.js';
import { mailMessage, match, setting, watchedBoard } from '../db/schema.js';
import { tempDb } from '../test/helpers.js';
import { storePostings } from './matches.js';
import { decodeCursor, encodeCursor, reviewFacets, reviewPage, reviewSections } from './review.js';

const NOW = Date.UTC(2026, 10, 9, 12); // 07:00 in New York
const DAY = 86_400_000;

let n = 0;
const add = (db: Db, o: Partial<typeof match.$inferInsert> = {}) => {
	n += 1;
	return db
		.insert(match)
		.values({
			key: `k${n}`,
			textKey: `t${n}`,
			source: 'linkedin',
			title: 'Engineer',
			company: 'Acme',
			location: 'Remote',
			url: `https://example.com/${n}`,
			quickFit: 50,
			firstSeenAt: NOW,
			lastSeenAt: NOW,
			...o,
		})
		.returning()
		.get();
};

const addBoard = (db: Db, company: string) =>
	db
		.insert(watchedBoard)
		.values({
			kind: 'greenhouse',
			slug: company.toLowerCase(),
			company,
			url: `https://example.com/${company}`,
			addedAt: NOW,
		})
		.returning()
		.get();

const filter = (o: Partial<ReviewFilter> = {}) => reviewFilter.parse(o);
const ids = (rows: { id: number }[]) => rows.map((r) => r.id);
const allIds = (s: ReturnType<typeof reviewSections>) =>
	Object.values(s.rows).flatMap((x) => ids(x.rows));

describe('reviewSections', () => {
	it('splits new matches into watched, today and earlier, with later on its own', () => {
		const db = tempDb();
		const b = addBoard(db, 'Stripe');
		const board = add(db, { source: 'greenhouse', watchedBoardId: b.id, company: 'Stripe' });
		const today = add(db);
		const yesterday = add(db, { lastSeenAt: NOW - DAY });
		const later = add(db, { state: 'later', lastSeenAt: NOW - 3 * DAY });
		add(db, { state: 'dismissed' });
		const s = reviewSections(db, filter(), NOW);
		expect(ids(s.rows.watched.rows)).toEqual([board.id]);
		expect(ids(s.rows.today.rows)).toEqual([today.id]);
		expect(ids(s.rows.earlier.rows)).toEqual([yesterday.id]);
		expect(ids(s.rows.later.rows)).toEqual([later.id]);
		expect(s.total).toBe(3);
		expect(s.matched).toBe(3);
		expect(s.rows.today.next).toBeNull();
	});

	it("today's list holds the first topMatches; the rest go to earlier", () => {
		const db = tempDb();
		db.insert(setting)
			.values({ key: 'google', value: JSON.stringify({ topMatches: 1 }), updatedAt: 0 })
			.run();
		const best = add(db, { quickFit: 90 });
		const second = add(db, { quickFit: 80 });
		const old = add(db, { quickFit: 95, lastSeenAt: NOW - DAY });
		const s = reviewSections(db, filter(), NOW);
		expect(ids(s.rows.today.rows)).toEqual([best.id]);
		expect(s.rows.today.matched).toBe(1);
		expect(ids(s.rows.earlier.rows)).toEqual([old.id, second.id]);
		expect(s.rows.earlier.matched).toBe(2);
		expect(s.matched).toBe(3);
	});

	it('ORs values within a kind and ANDs kinds; an alert chip takes board rows it also came in', () => {
		const db = tempDb();
		const mailId = db
			.insert(mailMessage)
			.values({
				gmailId: 'g1',
				threadId: 't',
				kind: 'alert',
				fromEmail: 'jobalerts-noreply@linkedin.com',
				date: NOW,
				state: 'done',
				createdAt: NOW,
			})
			.returning()
			.get().id;
		const posting = (company: string, boardId: string) => ({
			title: 'Staff Software Engineer',
			company,
			location: 'Remote',
			url: `https://www.linkedin.com/jobs/view/${boardId}`,
			boardId,
			source: 'linkedin' as const,
		});
		storePostings(
			db,
			[posting('Stripe', '1'), posting('GitLab', '2'), posting('Acme', '3')],
			mailId,
			NOW,
		);
		const [stripe, gitlab] = ['Stripe', 'GitLab'].map(
			(c) => db.select().from(match).where(eq(match.company, c)).get()?.id,
		);
		const b = addBoard(db, 'Stripe');
		const boardPlain = add(db, { source: 'greenhouse', watchedBoardId: b.id, company: 'Stripe' });
		const boardAlso = add(db, {
			source: 'greenhouse',
			watchedBoardId: b.id,
			company: 'GitLab',
			otherSources: ['linkedin'],
		});
		const otherAlert = add(db, { source: 'other', company: 'Stripe' });

		const both = reviewSections(db, filter({ company: ['Stripe', 'GitLab'] }), NOW);
		expect(allIds(both).sort()).toEqual(
			[stripe, gitlab, boardPlain.id, boardAlso.id, otherAlert.id].sort(),
		);

		const li = reviewSections(
			db,
			filter({ company: ['Stripe', 'GitLab'], board: ['linkedin'] }),
			NOW,
		);
		expect(allIds(li).sort()).toEqual([stripe, gitlab, boardAlso.id].sort());

		const board = reviewSections(db, filter({ board: [`w:${b.id}`, 'other'] }), NOW);
		expect(allIds(board).sort()).toEqual(ids([boardPlain, boardAlso, otherAlert]).sort());
	});

	it('takes % and _ in the text literally, and ignores case', () => {
		const db = tempDb();
		const pct = add(db, { title: 'Engineer, 50% travel' });
		add(db, { title: 'Engineer, 500 travel' });
		add(db, { title: 'axb' });
		const under = add(db, { title: 'a_b' });
		const slash = add(db, { title: 'C\\D' });
		const loc = add(db, { title: 'Chef', location: 'Lisbon' });
		expect(allIds(reviewSections(db, filter({ q: '50%' }), NOW))).toEqual([pct.id]);
		expect(allIds(reviewSections(db, filter({ q: 'a_b' }), NOW))).toEqual([under.id]);
		expect(allIds(reviewSections(db, filter({ q: 'c\\d' }), NOW))).toEqual([slash.id]);
		expect(allIds(reviewSections(db, filter({ q: 'LISBON' }), NOW))).toEqual([loc.id]);
	});

	it('total ignores the filter; matched and each section matched apply it', () => {
		const db = tempDb();
		add(db, { company: 'Stripe' });
		add(db, { company: 'Stripe', lastSeenAt: NOW - DAY });
		add(db, { company: 'GitLab', lastSeenAt: NOW - DAY });
		add(db, { company: 'Stripe', state: 'later' });
		const s = reviewSections(db, filter({ company: ['Stripe'] }), NOW);
		expect(s.total).toBe(3);
		expect(s.matched).toBe(2);
		expect(s.rows.today.matched).toBe(1);
		expect(s.rows.earlier.matched).toBe(1);
		expect(s.rows.later.matched).toBe(1);
		expect(s.rows.watched.matched).toBe(0);
	});
});

describe('reviewPage', () => {
	it('pages 250 earlier rows by sort key, and a swipe between pages repeats and skips nothing', () => {
		const db = tempDb();
		for (let i = 0; i < 250; i++)
			add(db, {
				quickFit: i % 7,
				firstSeenAt: NOW - (i % 3) * 1000,
				lastSeenAt: NOW - DAY,
				outside: i % 11 === 0,
			});
		const first = reviewSections(db, filter(), NOW).rows.earlier;
		expect(first.rows).toHaveLength(100);
		expect(first.matched).toBe(250);
		expect(first.next).not.toBeNull();
		const p2 = reviewPage(db, filter(), 'earlier', first.next ?? '', []);
		expect(p2.rows).toHaveLength(100);
		const p3 = reviewPage(db, filter(), 'earlier', p2.next ?? '', []);
		expect(p3.rows).toHaveLength(50);
		expect(p3.next).toBeNull();
		const seen = [...ids(first.rows), ...ids(p2.rows), ...ids(p3.rows)];
		expect(new Set(seen).size).toBe(250);
		// The pages come in the same order as one big sorted read.
		const sorted = reviewSections(db, filter(), NOW);
		expect(ids(sorted.rows.earlier.rows)).toEqual(seen.slice(0, 100));

		const gone = ids(first.rows).slice(10, 13);
		db.update(match).set({ state: 'dismissed' }).where(inArray(match.id, gone)).run();
		const again = reviewPage(db, filter(), 'earlier', first.next ?? '', []);
		expect(ids(again.rows)).toEqual(ids(p2.rows));
		expect(again.next).toBe(p2.next);
	});

	it('pages later and watched too, and keeps excluding today from earlier', () => {
		const db = tempDb();
		for (let i = 0; i < 101; i++) add(db, { state: 'later', quickFit: i });
		const today = add(db, { quickFit: 1 });
		const s = reviewSections(db, filter(), NOW);
		expect(s.rows.later.rows).toHaveLength(100);
		const p = reviewPage(db, filter(), 'later', s.rows.later.next ?? '', []);
		expect(p.rows.map((r) => r.quickFit)).toEqual([0]);
		expect(p.next).toBeNull();
		const b = addBoard(db, 'Stripe');
		for (let i = 0; i < 101; i++)
			add(db, { source: 'greenhouse', watchedBoardId: b.id, quickFit: 200 + i });
		const w = reviewSections(db, filter(), NOW);
		expect(w.rows.watched.rows).toHaveLength(100);
		expect(w.rows.watched.matched).toBe(101);
		const wp = reviewPage(db, filter(), 'watched', w.rows.watched.next ?? '', []);
		expect(wp.rows.map((r) => r.quickFit)).toEqual([200]);
		expect(wp.next).toBeNull();
		// A cursor from the top lets earlier pages show everything after it, except the ids to skip.
		const top = encodeCursor({ ...today, outside: false, quickFit: 1000, firstSeenAt: NOW, id: 0 });
		expect(reviewPage(db, filter(), 'earlier', top, [today.id]).rows).toEqual([]);
	});

	it("a swipe in today's list makes no earlier row skip or repeat across pages", () => {
		const db = tempDb();
		db.insert(setting)
			.values({ key: 'google', value: JSON.stringify({ topMatches: 2 }), updatedAt: 0 })
			.run();
		// Three seen today, the third sorting last of all, so it lands on earlier page 2.
		const t1 = add(db, { quickFit: 99 });
		const t2 = add(db, { quickFit: 98 });
		const t3 = add(db, { quickFit: 0 });
		const older = Array.from({ length: 150 }, (_, i) =>
			add(db, { quickFit: 10 + (i % 50), lastSeenAt: NOW - DAY }),
		);
		const s = reviewSections(db, filter(), NOW);
		const todayIds = ids(s.rows.today.rows);
		expect(todayIds).toEqual([t1.id, t2.id]);
		expect(s.rows.earlier.matched).toBe(151);

		db.update(match).set({ state: 'dismissed' }).where(eq(match.id, t1.id)).run();
		const p2 = reviewPage(db, filter(), 'earlier', s.rows.earlier.next ?? '', todayIds);
		expect(p2.next).toBeNull();
		const earlier = [...ids(s.rows.earlier.rows), ...ids(p2.rows)];
		expect(new Set(earlier).size).toBe(earlier.length);
		expect(earlier.sort()).toEqual([...ids(older), t3.id].sort());
		expect(ids(p2.rows).at(-1)).toBe(t3.id);
	});

	it('decodes only a well-formed cursor', () => {
		const db = tempDb();
		const r = add(db, { outside: true });
		expect(decodeCursor(encodeCursor(r))).toEqual([1, 50, NOW, r.id]);
		for (const bad of [
			'',
			'garbage',
			Buffer.from('[1,2,3]').toString('base64url'),
			Buffer.from('[1,2,3,"x"]').toString('base64url'),
			Buffer.from('{"a":1}').toString('base64url'),
			Buffer.from('[-1,2,3,4]').toString('base64url'),
			Buffer.from('[1,2.5,3,4]').toString('base64url'),
			Buffer.from('[1,2,3,-4]').toString('base64url'),
			Buffer.from('[1,2,1e300,4]').toString('base64url'),
		])
			expect(decodeCursor(bad)).toBeNull();
		expect(() => reviewPage(db, filter(), 'earlier', 'garbage', [])).toThrow();
	});
});

describe('reviewFacets', () => {
	it("counts each facet with the other kinds' chips, ignoring its own kind and the text", () => {
		const db = tempDb();
		const b = addBoard(db, 'Stripe');
		addBoard(db, 'Empty');
		add(db, { source: 'greenhouse', watchedBoardId: b.id, company: 'Stripe', title: 'Staff' });
		add(db, { source: 'greenhouse', watchedBoardId: b.id, company: 'GitLab', title: 'Staff' });
		add(db, {
			source: 'greenhouse',
			watchedBoardId: b.id,
			company: 'GitLab',
			title: 'Lead',
			state: 'later',
		});
		add(db, { company: 'Stripe', title: 'Staff' });
		add(db, { company: 'GitLab', title: 'Staff', state: 'dismissed' });

		const facets = reviewFacets(db, filter({ company: ['Stripe'], q: 'nothing matches this' }));
		const get = (kind: string, value: string) =>
			facets.find((f) => f.kind === kind && f.value === value);
		expect(get('board', `w:${b.id}`)).toEqual({
			kind: 'board',
			value: `w:${b.id}`,
			label: 'Stripe board',
			count: 1,
		});
		expect(get('board', 'linkedin')).toEqual({
			kind: 'board',
			value: 'linkedin',
			label: 'LinkedIn alerts',
			count: 1,
		});
		expect(get('board', 'other')).toBeUndefined();
		expect(facets.some((f) => f.label === 'Empty board')).toBe(false);
		expect(get('company', 'GitLab')?.count).toBe(2);
		expect(get('company', 'Stripe')?.count).toBe(2);
		expect(get('title', 'Staff')?.count).toBe(2);
		expect(get('title', 'Lead')?.count).toBe(0);
	});
});
