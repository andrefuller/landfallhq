import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Posting } from '../../shared/matches.js';
import type { Db } from '../db/client.js';
import { mailMessage, match, profileFact, setting } from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import { tempDb } from '../test/helpers.js';
import {
	hasLevelWord,
	matchKey,
	pruneMatches,
	type QuickFitContext,
	quickFit,
	quickFitContext,
	rescoreMatches,
	storePostings,
	titlePasses,
	titleScore,
} from './matches.js';

const NOW = Date.UTC(2026, 10, 9, 12);
const DAY = 86_400_000;

const ctx = (o: Partial<QuickFitContext> = {}): QuickFitContext => ({
	targetTitles: ['Staff Software Engineer'],
	roleTitles: [],
	locations: [],
	remoteOk: true,
	pipelineCompanies: new Set(),
	...o,
});

const linkedin = (o: Partial<Posting> = {}): Posting => ({
	title: 'Staff Software Engineer',
	company: 'Confido',
	location: 'New York, NY',
	url: 'https://www.linkedin.com/jobs/view/4438514005',
	boardId: '4438514005',
	source: 'linkedin',
	...o,
});

function mail(db: Db, gmailId = 'g1') {
	return db
		.insert(mailMessage)
		.values({
			gmailId,
			threadId: 't',
			kind: 'alert',
			fromEmail: 'jobalerts-noreply@linkedin.com',
			date: NOW,
			state: 'done',
			createdAt: NOW,
		})
		.returning()
		.get().id;
}

const rows = (db: Db) => db.select().from(match).all();

describe('matchKey', () => {
	it("uses the board's ID when there is one", () => {
		expect(matchKey(linkedin())).toBe('linkedin:4438514005');
	});

	it('else the normalized company, title and location', () => {
		expect(
			matchKey({
				title: 'Staff Software Engineer!',
				company: 'Confido, Inc',
				location: 'New York, NY',
				url: 'https://x.example/1',
				source: 'other',
			}),
		).toBe('confido inc|staff software engineer|new york ny');
		expect(matchKey({ title: 'A', company: 'B', url: 'https://x.example', source: 'other' })).toBe(
			'b|a|',
		);
	});
});

describe('quickFit', () => {
	it('Staff Software Engineer, Remote, target Staff Software Engineer → 90', () => {
		const r = quickFit(linkedin({ location: 'Remote' }), ctx());
		expect(r.score).toBe(90);
		expect(r.why).toBe(
			'Title matches "Staff Software Engineer" · Remote, region not stated · Staff level',
		);
	});

	it('+10 when the company is in the pipeline', () => {
		const r = quickFit(
			linkedin({ location: 'Remote' }),
			ctx({ pipelineCompanies: new Set(['confido']) }),
		);
		expect(r.score).toBe(100);
		expect(r.why).toContain('Company in your pipeline');
	});

	it('Marketing Manager in Austin, locations New York → title under 20, location 0', () => {
		const r = quickFit(
			linkedin({ title: 'Marketing Manager', company: 'Acme', location: 'Austin, TX' }),
			ctx({ locations: ['New York'] }),
		);
		expect(r.score).toBeLessThan(20);
		expect(r.why).not.toContain('Austin');
	});

	it('scores a partial title by token Jaccard and matches a listed location', () => {
		// "staff engineer" vs "staff software engineer": 2 shared of 3 → 55 × 2/3 ≈ 37 … but
		// similarTitle already matches it (Jaccard ≥ 0.6), so it's the full 55.
		const full = quickFit(linkedin({ title: 'Staff Engineer' }), ctx({ locations: ['new york'] }));
		expect(full.score).toBe(55 + 15 + 20);
		expect(full.why).toBe(
			'Title matches "Staff Software Engineer" · In New York, NY · Staff level',
		);
		// "platform engineer" vs "staff software engineer": 1 of 4 → 55 × 0.25 ≈ 14.
		const part = quickFit(
			linkedin({ title: 'Platform Engineer', location: 'Austin, TX' }),
			ctx({ locations: ['New York'] }),
		);
		expect(part.score).toBe(14);
		expect(part.why).toBe('Title close to "Staff Software Engineer"');
	});

	it('uses profile role titles for the title and seniority', () => {
		const r = quickFit(
			linkedin({ title: 'Senior Frontend Engineer', location: 'Remote' }),
			ctx({ targetTitles: [], roleTitles: ['Senior Frontend Engineer'], remoteOk: false }),
		);
		// No remote credit when they aren't open to it, and no locations are listed: outside, 0.
		expect(r.score).toBe(55 + 15);
		expect(r.why).toBe('Title matches "Senior Frontend Engineer" · Senior level');
		expect(r.outside).toBe(true);
	});

	it('San Francisco Staff Software Engineer, locations New York → 70 and outside', () => {
		const r = quickFit(
			linkedin({ location: 'San Francisco, CA' }),
			ctx({ locations: ['New York'] }),
		);
		expect(r.score).toBe(70);
		expect(r.outside).toBe(true);
		expect(r.breakdown).toEqual({
			title: { points: 55, max: 55, note: 'Title matches "Staff Software Engineer"' },
			location: {
				points: 0,
				max: 20,
				status: 'outside',
				note: 'Not remote, not one of your places',
			},
			level: { points: 15, max: 15, note: 'Staff level' },
			pipeline: { points: 0, max: 10, note: 'Company not in your pipeline' },
		});
	});

	it('with no locations set it is still 70 and outside, not the old 90', () => {
		const r = quickFit(linkedin({ location: 'San Francisco, CA' }), ctx());
		expect(r.score).toBe(70);
		expect(r.outside).toBe(true);
	});

	it('titleScore points are above 0 only for a title that is close', () => {
		expect(titleScore('Chef', ctx()).points).toBe(0);
		expect(titleScore('Staff Software Engineer', ctx()).points).toBe(55);
	});

	it('titlePasses needs every word of a target title and its level word', () => {
		const c = ctx({ targetTitles: ['Staff Engineer', 'Senior Frontend Engineer'] });
		expect(titlePasses('Staff Backend Engineer, Payments', c)).toBe(true);
		expect(titlePasses('Sr. Frontend Engineer', c)).toBe(true);
		expect(titlePasses('Senior/Staff Software Engineer', c)).toBe(true);
		expect(titlePasses('Senior Backend Engineer', c)).toBe(false);
		expect(titlePasses('Staff Accountant', c)).toBe(false);
		expect(titlePasses('Software Engineer', c)).toBe(false);
		expect(titlePasses('Principal Engineer', c)).toBe(false);
	});

	it('titlePasses: a target without a level word needs only its words', () => {
		const c = ctx({ targetTitles: ['Engineering Manager'] });
		expect(titlePasses('Engineering Manager, Payments', c)).toBe(true);
		expect(titlePasses('Senior Engineering Manager', c)).toBe(true);
		expect(titlePasses('Product Manager', c)).toBe(false);
	});

	it('titlePasses skips support and developer relations engineer roles, not support work', () => {
		const c = ctx({ targetTitles: ['Staff Engineer', 'Senior Engineer'] });
		expect(titlePasses('Senior Support Engineer - Dublin', c)).toBe(false);
		expect(titlePasses('Senior Assigned Support Engineer (AMER)', c)).toBe(false);
		expect(titlePasses('Senior Developer Relations Engineer', c)).toBe(false);
		expect(titlePasses('Database Support Engineer (EMEA)', c, { ignoreLevel: true })).toBe(false);
		expect(titlePasses('Staff Engineer, Support Experiences', c)).toBe(true);
		expect(titlePasses('Staff Backend Engineer, Supportability Decisions', c)).toBe(true);
		expect(titlePasses('Senior Software Engineer - Developer Tools', c)).toBe(true);
	});

	it("titlePasses with ignoreLevel needs only the target title's other words", () => {
		const c = ctx({ targetTitles: ['Staff Frontend Engineer'] });
		expect(titlePasses('Frontend Engineer - Studio', c)).toBe(false);
		expect(titlePasses('Frontend Engineer - Studio', c, { ignoreLevel: true })).toBe(true);
		expect(titlePasses('Backend Engineer', c, { ignoreLevel: true })).toBe(false);
		expect(hasLevelWord('Software Engineer - Auth')).toBe(false);
		expect(hasLevelWord('Sr. Engineer')).toBe(true);
	});

	it('titlePasses ignores profile role titles, and falls back to any score with no targets', () => {
		expect(titlePasses('Tech Ops Team Lead', ctx({ roleTitles: ['Tech Lead'] }))).toBe(false);
		const none = ctx({ targetTitles: [], roleTitles: ['Tech Lead'] });
		expect(titlePasses('Tech Ops Team Lead', none)).toBe(true);
		expect(titlePasses('Chef', none)).toBe(false);
	});

	it('gives seniority only when one of their titles has the same level', () => {
		const r = quickFit(linkedin({ title: 'Principal Engineer' }), ctx());
		expect(r.why).not.toContain('level');
	});
});

describe('quickFitContext', () => {
	it('reads targets, locations, role titles and pipeline companies', () => {
		const db = tempDb();
		db.insert(setting)
			.values({
				key: 'google',
				value: JSON.stringify({ targetTitles: ['Staff Engineer'], locations: ['Brooklyn'] }),
				updatedAt: NOW,
			})
			.run();
		db.insert(profileFact)
			.values({
				kind: 'role',
				company: 'Acme',
				title: 'Senior Engineer',
				source: 'manual',
				createdAt: NOW,
				updatedAt: NOW,
			})
			.run();
		createJob(db, { title: 'Anything', company: 'Condé Nast' }, NOW);
		const c = quickFitContext(db);
		expect(c.targetTitles).toEqual(['Staff Engineer']);
		expect(c.roleTitles).toEqual(['Senior Engineer']);
		expect(c.locations).toEqual(['Brooklyn']);
		expect(c.remoteOk).toBe(true);
		expect([...c.pipelineCompanies]).toEqual(['condé nast']);
	});
});

describe('storePostings', () => {
	it('adds new postings with their quick fit', () => {
		const db = tempDb();
		db.insert(setting)
			.values({
				key: 'google',
				value: JSON.stringify({ targetTitles: ['Staff Software Engineer'] }),
				updatedAt: NOW,
			})
			.run();
		const id = mail(db);
		expect(
			storePostings(db, [linkedin(), linkedin({ boardId: '2', title: 'Chef' })], id, NOW),
		).toEqual({ added: 2, merged: 0 });
		const [a] = rows(db);
		expect(a).toMatchObject({
			key: 'linkedin:4438514005',
			source: 'linkedin',
			state: 'new',
			seenCount: 1,
			firstSeenAt: NOW,
			lastSeenAt: NOW,
			mailMessageId: id,
			duplicateJobId: null,
		});
		expect(a?.quickFit).toBeGreaterThan(0);
		expect(a?.breakdown?.title.points).toBe(55);
		expect(a?.outside).toBe(true);
	});

	it('stores outside for a role away from their places, and updates it on a merge', () => {
		const db = tempDb();
		const sf = linkedin({ location: 'San Francisco, CA' });
		storePostings(db, [sf], mail(db, 'g1'), NOW);
		expect(rows(db)[0]).toMatchObject({ outside: true });
		expect(rows(db)[0]?.breakdown?.location.status).toBe('outside');
		db.insert(setting)
			.values({
				key: 'google',
				value: JSON.stringify({
					locations: ['San Francisco'],
					targetTitles: ['Staff Software Engineer'],
				}),
				updatedAt: NOW,
			})
			.run();
		storePostings(db, [sf], mail(db, 'g2'), NOW + 1);
		expect(rows(db)[0]).toMatchObject({ outside: false });
	});

	it('merges a repeat: lastSeenAt and seenCount change', () => {
		const db = tempDb();
		storePostings(db, [linkedin()], mail(db, 'g1'), NOW);
		const second = mail(db, 'g2');
		expect(storePostings(db, [linkedin()], second, NOW + DAY)).toEqual({ added: 0, merged: 1 });
		expect(rows(db)).toHaveLength(1);
		expect(rows(db)[0]).toMatchObject({
			seenCount: 2,
			firstSeenAt: NOW,
			lastSeenAt: NOW + DAY,
			mailMessageId: second,
		});
	});

	it('the same job from LinkedIn and another alert sender → one match, seenCount 2', () => {
		const db = tempDb();
		storePostings(db, [linkedin()], mail(db, 'g1'), NOW);
		const other: Posting = {
			title: 'Staff Software Engineer',
			company: 'Confido',
			location: 'New York, NY',
			url: 'https://jobs.example.com/confido/123',
			source: 'other',
		};
		expect(storePostings(db, [other], mail(db, 'g2'), NOW + 1)).toEqual({ added: 0, merged: 1 });
		expect(rows(db)).toHaveLength(1);
		expect(rows(db)[0]?.seenCount).toBe(2);
		// The other way round too.
		const db2 = tempDb();
		storePostings(db2, [other], mail(db2, 'g1'), NOW);
		storePostings(db2, [linkedin()], mail(db2, 'g2'), NOW + 1);
		expect(rows(db2)).toHaveLength(1);
		expect(rows(db2)[0]?.seenCount).toBe(2);
	});

	it('a dismissed match seen again stays dismissed', () => {
		const db = tempDb();
		storePostings(db, [linkedin()], mail(db, 'g1'), NOW);
		db.update(match).set({ state: 'dismissed' }).run();
		storePostings(db, [linkedin()], mail(db, 'g2'), NOW + DAY);
		expect(rows(db)[0]).toMatchObject({ state: 'dismissed', seenCount: 2 });
	});

	it('a posting matching a pipeline job is stored with duplicateJobId', () => {
		const db = tempDb();
		const j = createJob(
			db,
			{ title: 'Staff Software Engineer', company: 'Confido', location: 'New York, NY' },
			NOW,
		);
		const byUrl = createJob(
			db,
			{
				title: 'Principal',
				company: 'Other Co',
				sourceUrl: 'https://www.linkedin.com/jobs/view/777/',
			},
			NOW,
		);
		storePostings(
			db,
			[
				linkedin(),
				linkedin({
					title: 'Principal Engineer',
					company: 'Other',
					boardId: '777',
					url: 'https://www.linkedin.com/jobs/view/777',
				}),
				linkedin({ title: 'Chef', boardId: '9', url: 'https://www.linkedin.com/jobs/view/9' }),
			],
			mail(db),
			NOW,
		);
		expect(rows(db).map((r) => r.duplicateJobId)).toEqual([j.id, byUrl.id, null]);
	});
});

describe('same role across sources', () => {
	it('two LinkedIn postings with the same company, title and place but different IDs stay two', () => {
		const db = tempDb();
		expect(
			storePostings(db, [linkedin({ boardId: '1' }), linkedin({ boardId: '2' })], mail(db), NOW),
		).toEqual({ added: 2, merged: 0 });
		expect(rows(db)).toHaveLength(2);
	});

	it('a later alert posting for a board match adds linkedin to otherSources and keeps the board url', () => {
		const db = tempDb();
		db.insert(match)
			.values({
				key: 'ashby:l1',
				textKey: 'linear|staff software engineer|remote us',
				boardId: 'l1',
				source: 'ashby',
				title: 'Staff Software Engineer',
				company: 'Linear',
				location: 'Remote (US)',
				url: 'https://jobs.ashbyhq.com/linear/l1',
				quickFit: 90,
				firstSeenAt: NOW,
				lastSeenAt: NOW,
				state: 'later',
			})
			.run();
		const r = storePostings(
			db,
			[linkedin({ company: 'Linear', location: 'Remote', boardId: '55' })],
			mail(db),
			NOW + DAY,
		);
		expect(r).toEqual({ added: 0, merged: 1 });
		expect(rows(db)).toHaveLength(1);
		expect(rows(db)[0]).toMatchObject({
			source: 'ashby',
			url: 'https://jobs.ashbyhq.com/linear/l1',
			otherSources: ['linkedin'],
			lastSeenAt: NOW + DAY,
			state: 'later',
		});
		// Seen again: linkedin is listed once.
		storePostings(
			db,
			[linkedin({ company: 'Linear', location: 'Remote', boardId: '55' })],
			mail(db, 'g2'),
			NOW + 2 * DAY,
		);
		expect(rows(db)[0]?.otherSources).toEqual(['linkedin']);
	});

	it('a different place is a different role', () => {
		const db = tempDb();
		storePostings(db, [linkedin({ source: 'other', boardId: undefined })], mail(db), NOW);
		storePostings(db, [linkedin({ location: 'Austin, TX' })], mail(db, 'g2'), NOW);
		expect(rows(db)).toHaveLength(2);
	});
});

describe('pruneMatches', () => {
	it('deletes new matches unseen for matchKeepDays; keeps saved and dismissed keys', () => {
		const db = tempDb();
		const id = mail(db);
		storePostings(
			db,
			[
				linkedin({ boardId: '1', title: 'Old' }),
				linkedin({ boardId: '2', title: 'Dismissed' }),
				linkedin({ boardId: '3', title: 'Saved' }),
				linkedin({ boardId: '4', title: 'Recent' }),
			],
			id,
			NOW - 31 * DAY,
		);
		db.update(match).set({ state: 'dismissed' }).where(eq(match.key, 'linkedin:2')).run();
		db.update(match).set({ state: 'saved' }).where(eq(match.key, 'linkedin:3')).run();
		db.update(match)
			.set({ lastSeenAt: NOW - DAY })
			.where(eq(match.key, 'linkedin:4'))
			.run();
		expect(pruneMatches(db, NOW)).toEqual({ deleted: 1 });
		expect(rows(db).map((r) => r.key)).toEqual(['linkedin:2', 'linkedin:3', 'linkedin:4']);
	});

	it('never deletes a board match, however old', () => {
		const db = tempDb();
		db.insert(match)
			.values({
				key: 'greenhouse:1',
				textKey: 'acme|staff engineer|',
				boardId: '1',
				source: 'greenhouse',
				title: 'Staff Engineer',
				company: 'Acme',
				url: 'https://boards.greenhouse.io/acme/jobs/1',
				quickFit: 70,
				firstSeenAt: NOW - 90 * DAY,
				lastSeenAt: NOW - 90 * DAY,
			})
			.run();
		expect(pruneMatches(db, NOW)).toEqual({ deleted: 0 });
		expect(rows(db)).toHaveLength(1);
	});
});

describe('rescoreMatches', () => {
	it('rescores new and later matches, not dismissed ones', () => {
		const db = tempDb();
		const sf = (id: string) =>
			linkedin({ location: 'San Francisco, CA', boardId: id, company: `Co${id}` });
		storePostings(db, [sf('1'), sf('2'), sf('3')], mail(db), NOW);
		const [a, b, c] = rows(db);
		// Stored before any target title was set, so every row scored 0.
		db.update(match)
			.set({ state: 'later' })
			.where(eq(match.id, b?.id ?? 0))
			.run();
		db.update(match)
			.set({ state: 'dismissed' })
			.where(eq(match.id, c?.id ?? 0))
			.run();
		db.insert(setting)
			.values({
				key: 'google',
				value: JSON.stringify({
					locations: ['San Francisco'],
					targetTitles: ['Staff Software Engineer'],
				}),
				updatedAt: NOW,
			})
			.run();
		expect(rescoreMatches(db)).toEqual({ rescored: 2 });
		const by = (id?: number) => rows(db).find((r) => r.id === id);
		for (const r of [by(a?.id), by(b?.id)]) {
			expect(r?.breakdown?.location.points).toBe(20);
			expect(r?.outside).toBe(false);
			expect(r?.quickFit).toBe(90);
		}
		expect(by(c?.id)).toMatchObject({ outside: true, quickFit: 0 });
	});
});

describe('rescoreMatches workplace', () => {
	it('keeps a remote role with no location text at 20 after a rescore', () => {
		const db = tempDb();
		storePostings(db, [linkedin({ location: undefined, workplace: 'remote' })], mail(db), NOW);
		expect(rows(db)[0]).toMatchObject({ workplace: 'remote' });
		expect(rows(db)[0]?.breakdown?.location.points).toBe(20);
		rescoreMatches(db);
		expect(rows(db)[0]?.breakdown?.location).toMatchObject({
			points: 20,
			note: 'Remote, region not stated',
		});
	});
});
