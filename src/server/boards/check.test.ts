import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { BoardKind } from '../../shared/matches.js';
import { storePostings } from '../alerts/matches.js';
import type { Db } from '../db/client.js';
import { match, setting, watchedBoard } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { tempDb } from '../test/helpers.js';
import { BoardsBusyError, checkBoards } from './check.js';

const NOW = Date.UTC(2026, 10, 11, 12);
const DAY = 86_400_000;
const fixture = (k: BoardKind) =>
	JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${k}.json`), 'utf8'));

const json = (body: unknown) =>
	new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

/** A fake boardFetch: each slug's reply comes from `feeds`; a number is an HTTP status. */
function setup(feeds: Record<string, unknown>) {
	const db = tempDb();
	db.insert(setting)
		.values({
			key: 'google',
			value: JSON.stringify({
				targetTitles: ['Senior Engineer', 'Staff Engineer', 'Data Engineer'],
			}),
			updatedAt: NOW,
		})
		.run();
	let now = NOW;
	const deps = {
		db,
		now: () => now,
		boardFetch: (async (url: string) => {
			const slug = Object.keys(feeds).find((s) => url.includes(`/${s}`));
			const r = slug === undefined ? 404 : feeds[slug];
			return typeof r === 'number' ? new Response('<html>oops</html>', { status: r }) : json(r);
		}) as unknown as typeof fetch,
	} as unknown as Deps;
	return { db, deps, feeds, tick: (ms: number) => (now += ms) };
}

const addBoard = (db: Db, kind: BoardKind, slug: string, company: string) =>
	db
		.insert(watchedBoard)
		.values({ kind, slug, company, url: `https://example.com/${slug}`, addedAt: NOW })
		.returning()
		.get();

const rows = (db: Db) => db.select().from(match).all();
const board = (db: Db, id: number) =>
	db.select().from(watchedBoard).where(eq(watchedBoard.id, id)).get();

describe('checkBoards', () => {
	it('stores the passing roles with breakdowns; a failing board is marked and the rest finish', async () => {
		const { db, deps } = setup({ acme: fixture('greenhouse'), broken: 500 });
		const bad = addBoard(db, 'ashby', 'broken', 'Broken');
		const gh = addBoard(db, 'greenhouse', 'acme', 'Acme');
		const r = await checkBoards(deps);
		expect(r).toEqual({ boards: 2, failed: 1, added: 2, merged: 0, gone: 0 });
		expect(board(db, bad.id)).toMatchObject({
			lastError: 'http_500',
			lastFailedAt: NOW,
			lastCheckedAt: null,
		});
		expect(board(db, gh.id)).toMatchObject({
			lastError: null,
			lastCheckedAt: NOW,
			openRoles: 3,
			matching: 2,
		});
		const stored = rows(db);
		expect(stored.map((m) => m.title).sort()).toEqual([
			'Data Engineer',
			'Senior Frontend Engineer',
		]);
		const fe = stored.find((m) => m.boardId === '101');
		expect(fe).toMatchObject({
			key: 'greenhouse:101',
			source: 'greenhouse',
			company: 'Acme',
			state: 'new',
			url: 'https://boards.greenhouse.io/acme/jobs/101',
			watchedBoardId: gh.id,
			goneAt: null,
			firstSeenAt: NOW,
		});
		expect(fe?.breakdown?.title.points).toBeGreaterThan(0);
		expect(fe?.description).toContain('great');
	});

	it('a wrong-shaped feed fails only that board and keeps its matches', async () => {
		const { db, deps, feeds } = setup({ acme: fixture('greenhouse') });
		const gh = addBoard(db, 'greenhouse', 'acme', 'Acme');
		await checkBoards(deps);
		feeds.acme = { jobs: 'nope' };
		const r = await checkBoards(deps);
		expect(r.failed).toBe(1);
		expect(board(db, gh.id)?.lastError).toBe('bad_shape');
		expect(rows(db)).toHaveLength(2);
	});

	it('an empty feed from a board that had roles fails that check and keeps its matches', async () => {
		const { db, deps, feeds } = setup({ acme: fixture('greenhouse') });
		const gh = addBoard(db, 'greenhouse', 'acme', 'Acme');
		await checkBoards(deps);
		feeds.acme = { jobs: [] };
		const r = await checkBoards(deps);
		expect(r.failed).toBe(1);
		expect(board(db, gh.id)?.lastError).toBe('empty');
		expect(rows(db)).toHaveLength(2);
		// Empty again: believed, and the roles that left go.
		expect((await checkBoards(deps)).failed).toBe(0);
		expect(rows(db)).toHaveLength(0);
	});

	it('a role that leaves: new is deleted, later is marked gone, dismissed and saved stay', async () => {
		const { db, deps, feeds, tick } = setup({ acme: fixture('greenhouse') });
		addBoard(db, 'greenhouse', 'acme', 'Acme');
		feeds.acme = {
			jobs: [
				...fixture('greenhouse').jobs,
				{
					id: 104,
					title: 'Staff Engineer',
					absolute_url: 'https://boards.greenhouse.io/acme/jobs/104',
				},
			],
		};
		await checkBoards(deps);
		const set = (id: string, state: 'later' | 'dismissed' | 'saved') =>
			db.update(match).set({ state }).where(eq(match.boardId, id)).run();
		set('102', 'later');
		set('104', 'dismissed');
		// All roles but the Designer leave.
		feeds.acme = { jobs: fixture('greenhouse').jobs.filter((j: { id: number }) => j.id === 103) };
		tick(DAY);
		const r = await checkBoards(deps);
		expect(r).toMatchObject({ gone: 2, added: 0 });
		const by = (id: string) => rows(db).find((m) => m.boardId === id);
		expect(by('101')).toBeUndefined();
		expect(by('102')).toMatchObject({ state: 'later', goneAt: NOW + DAY });
		expect(by('104')).toMatchObject({ state: 'dismissed', goneAt: null });
		// Still gone a day later: goneAt keeps the first day.
		tick(DAY);
		await checkBoards(deps);
		expect(by('102')?.goneAt).toBe(NOW + DAY);
		// Back again: later loses its gone marker; dismissed stays dismissed.
		feeds.acme = {
			jobs: [
				...fixture('greenhouse').jobs,
				{
					id: 104,
					title: 'Staff Engineer',
					absolute_url: 'https://boards.greenhouse.io/acme/jobs/104',
				},
			],
		};
		tick(DAY);
		const back = await checkBoards(deps);
		expect(back).toMatchObject({ added: 1, merged: 2 });
		expect(by('102')).toMatchObject({ state: 'later', goneAt: null, lastSeenAt: NOW + 3 * DAY });
		expect(by('104')).toMatchObject({ state: 'dismissed', goneAt: null });
		expect(by('101')).toMatchObject({ state: 'new' });
	});

	it("lists only titles with a target title's words and level; drops new ones that stop passing", async () => {
		const { db, deps, feeds } = setup({});
		addBoard(db, 'greenhouse', 'acme', 'Acme');
		const job = (id: number, title: string) => ({
			id,
			title,
			absolute_url: `https://boards.greenhouse.io/acme/jobs/${id}`,
		});
		feeds.acme = {
			jobs: [
				job(1, 'Staff Backend Engineer, Payments'),
				job(2, 'Senior Account Executive'),
				job(3, 'Engineer II'),
				job(4, 'Senior/Staff Engineer'),
				job(5, 'Principal Engineer'),
			],
		};
		await checkBoards(deps);
		expect(
			rows(db)
				.map((m) => m.boardId)
				.sort(),
		).toEqual(['1', '4']);
		db.update(match).set({ state: 'later' }).where(eq(match.boardId, '4')).run();
		// Narrower targets: the new Staff Backend role is no longer listed; Look at later stays.
		db.update(setting)
			.set({ value: JSON.stringify({ targetTitles: ['Staff Frontend Engineer'] }) })
			.where(eq(setting.key, 'google'))
			.run();
		const r = await checkBoards(deps);
		expect(r).toMatchObject({ gone: 1, added: 0 });
		expect(rows(db).map((m) => [m.boardId, m.state])).toEqual([['4', 'later']]);
	});

	it("a board with no level words in any title lists titles with the targets' other words", async () => {
		const { db, deps, feeds } = setup({});
		addBoard(db, 'greenhouse', 'acme', 'Acme');
		const job = (id: number, title: string) => ({
			id,
			title,
			absolute_url: `https://boards.greenhouse.io/acme/jobs/${id}`,
		});
		// A level word on a role they don't target doesn't count.
		feeds.acme = {
			jobs: [
				job(1, 'Software Engineer - Auth'),
				job(2, 'Product Designer'),
				job(3, 'Senior Contracts Manager'),
				job(5, 'Support Engineer (AMER)'),
			],
		};
		await checkBoards(deps);
		expect(rows(db).map((m) => m.boardId)).toEqual(['1']);
		// Once an engineering title has a level word, the level counts again.
		feeds.acme = { jobs: [...feeds.acme.jobs, job(4, 'Senior Software Engineer')] };
		await checkBoards(deps);
		expect(rows(db).map((m) => m.boardId)).toEqual(['4']);
	});

	it('an alert match for the same role merges into the board version', async () => {
		const { db, deps } = setup({
			linear: {
				jobs: [
					{
						id: 'l1',
						title: 'Staff Software Engineer',
						location: 'Remote (US)',
						workplaceType: 'Remote',
						jobUrl: 'https://jobs.ashbyhq.com/linear/l1',
						descriptionPlain: 'Build Linear.',
						compensation: { compensationTierSummary: '$200K – $250K' },
					},
				],
			},
		});
		storePostings(
			db,
			[
				{
					title: 'Staff Software Engineer',
					company: 'Linear',
					location: 'Remote (US)',
					url: 'https://www.linkedin.com/jobs/view/999',
					boardId: '999',
					source: 'linkedin',
				},
			],
			null,
			NOW - DAY,
		);
		db.update(match).set({ state: 'later' }).run();
		const b = addBoard(db, 'ashby', 'linear', 'Linear');
		expect(await checkBoards(deps)).toMatchObject({ added: 0, merged: 1 });
		const all = rows(db);
		expect(all).toHaveLength(1);
		expect(all[0]).toMatchObject({
			source: 'ashby',
			key: 'ashby:l1',
			boardId: 'l1',
			url: 'https://jobs.ashbyhq.com/linear/l1',
			otherSources: ['linkedin'],
			state: 'later',
			watchedBoardId: b.id,
			description: 'Build Linear.',
			pay: '$200K – $250K',
			firstSeenAt: NOW - DAY,
		});
		// Seen again on the board: still one match, otherSources unchanged.
		await checkBoards(deps);
		expect(rows(db)).toHaveLength(1);
		expect(rows(db)[0]?.otherSources).toEqual(['linkedin']);
	});

	it('a dismissed alert match stays dismissed when the board lists the role', async () => {
		const { db, deps } = setup({
			linear: {
				jobs: [
					{
						id: 'l1',
						title: 'Staff Software Engineer',
						location: 'Remote',
						jobUrl: 'https://jobs.ashbyhq.com/linear/l1',
					},
				],
			},
		});
		storePostings(
			db,
			[
				{
					title: 'Staff Software Engineer',
					company: 'Linear',
					location: 'Remote (US)',
					url: 'https://www.linkedin.com/jobs/view/999',
					source: 'linkedin',
				},
			],
			null,
			NOW,
		);
		db.update(match).set({ state: 'dismissed' }).run();
		addBoard(db, 'ashby', 'linear', 'Linear');
		await checkBoards(deps);
		expect(rows(db)).toHaveLength(1);
		expect(rows(db)[0]).toMatchObject({ state: 'dismissed', source: 'ashby' });
	});

	it('checks only the given board', async () => {
		const { db, deps } = setup({ acme: fixture('greenhouse'), broken: 500 });
		addBoard(db, 'ashby', 'broken', 'Broken');
		const gh = addBoard(db, 'greenhouse', 'acme', 'Acme');
		expect(await checkBoards(deps, { boardId: gh.id })).toEqual({
			boards: 1,
			failed: 0,
			added: 2,
			merged: 0,
			gone: 0,
		});
	});

	it('a second run while one is going throws BoardsBusyError', async () => {
		const { db, deps } = setup({});
		addBoard(db, 'greenhouse', 'acme', 'Acme');
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		deps.boardFetch = (async () => {
			await gate;
			return json(fixture('greenhouse'));
		}) as unknown as typeof fetch;
		const first = checkBoards(deps);
		await expect(checkBoards(deps)).rejects.toBeInstanceOf(BoardsBusyError);
		release();
		expect((await first).added).toBe(2);
		// Free again once the first run has finished.
		expect((await checkBoards(deps)).failed).toBe(0);
	});
});
