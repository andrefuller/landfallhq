import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	application,
	interaction,
	interview,
	job,
	jobStatusEvent,
	mailMessage,
	match,
	offer,
	proposal,
	setting,
} from '../db/schema.js';
import { recordDol } from '../dol/record.js';
import type { Deps } from '../http/context.js';
import { createJob, setStatus, statusByRole } from '../jobs/repo.js';
import { confirmProposal, undoProposal } from '../mail/proposals.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { analyticsFor } from './index.js';
import { jobFacts } from './jobs.js';

type Db = ReturnType<typeof tempDb>;
const TZ = 'America/New_York';
const NOW = Date.parse('2026-11-12T17:00:00Z');
const OCT_1 = Date.parse('2026-10-01T16:00:00Z');
const noon = (date: string) => Date.parse(`${date}T16:00:00Z`);

const newJob = (db: Db, over: { source?: string; at?: number } = {}) =>
	createJob(
		db,
		{ company: 'Acme', title: 'Engineer', ...(over.source ? { source: over.source } : {}) },
		over.at ?? OCT_1,
	).id;
const applied = (db: Db, jobId: number, date: string) =>
	db
		.insert(application)
		.values({ jobId, date, createdAt: noon(date) })
		.run();
const moveTo = (db: Db, jobId: number, role: string, at: number) => {
	const to = statusByRole(db, role).id;
	db.insert(jobStatusEvent).values({ jobId, toStatusId: to, at, reason: 'manual' }).run();
	db.update(job).set({ statusId: to }).where(eq(job.id, jobId)).run();
};
const inbound = (
	db: Db,
	jobId: number,
	date: string,
	kind: 'call' | 'email' | 'message' | 'meeting' | 'note' = 'email',
) =>
	db
		.insert(interaction)
		.values({ jobId, kind, direction: 'inbound', date, summary: 'x', createdAt: noon(date) })
		.run();
const interviewed = (db: Db, jobId: number, kind: 'phone_screen' | 'technical') =>
	db.insert(interview).values({ jobId, kind, createdAt: OCT_1 }).run();
const matched = (db: Db, jobId: number, source: 'greenhouse' | 'linkedin' | 'other') =>
	db
		.insert(match)
		.values({
			key: `k${jobId}`,
			textKey: `t${jobId}`,
			source,
			title: 'Engineer',
			company: 'Acme',
			url: 'https://example.com',
			quickFit: 70,
			firstSeenAt: OCT_1,
			lastSeenAt: OCT_1,
			jobId,
		})
		.run();
const factOf = (db: Db, id: number) => jobFacts(db, TZ).find((f) => f.id === id);

describe('jobFacts', () => {
	it('an application row makes an applied job dated by the row', () => {
		const db = tempDb();
		enableDol(db);
		const id = newJob(db);
		applied(db, id, '2026-10-16');
		expect(factOf(db, id)).toMatchObject({ kind: 'applied', startedOn: '2026-10-16' });
	});

	it('a move to Applied without a row is an application dated by the event, in New York', () => {
		const db = tempDb();
		enableDol(db);
		const id = newJob(db);
		moveTo(db, id, 'applied', Date.UTC(2026, 9, 17, 2));
		expect(factOf(db, id)).toMatchObject({ kind: 'applied', startedOn: '2026-10-16' });
	});

	it('a job created straight into Interviewing counts as applied and reaches Interviews', () => {
		const db = tempDb();
		enableDol(db);
		const id = newJob(db);
		db.update(job)
			.set({ statusId: statusByRole(db, 'interviewing').id })
			.where(eq(job.id, id))
			.run();
		expect(factOf(db, id)).toMatchObject({ kind: 'applied', startedOn: '2026-10-01', stage: 2 });
	});

	it('a job created into a later start status keeps that status and its date after it moves', () => {
		const db = tempDb();
		enableDol(db);
		// Settings → Pipeline: new jobs start in Screen (Applied can't be a start status).
		db.insert(setting)
			.values({
				key: 'pipeline',
				value: JSON.stringify({ startStatusId: statusByRole(db, 'screen').id }),
				updatedAt: 0,
			})
			.run();
		const onward = newJob(db);
		setStatus(db, onward, statusByRole(db, 'interviewing').id, 'manual', noon('2026-10-20'));
		const rejected = newJob(db);
		setStatus(db, rejected, statusByRole(db, 'rejected').id, 'manual', noon('2026-10-20'));
		expect(factOf(db, onward)).toMatchObject({
			kind: 'applied',
			startedOn: '2026-10-01',
			replyOn: '2026-10-01',
			stage: 2,
		});
		expect(factOf(db, rejected)).toMatchObject({
			kind: 'applied',
			startedOn: '2026-10-01',
			replyOn: '2026-10-01',
			stage: 1,
		});
	});

	it('a reply dated by the same status as the application has an unknown wait', () => {
		const db = tempDb();
		enableDol(db);
		const straight = newJob(db);
		db.update(job)
			.set({ statusId: statusByRole(db, 'interviewing').id })
			.where(eq(job.id, straight))
			.run();
		const withRow = newJob(db);
		db.update(job)
			.set({ statusId: statusByRole(db, 'interviewing').id })
			.where(eq(job.id, withRow))
			.run();
		applied(db, withRow, '2026-09-28');
		const moved = newJob(db);
		setStatus(db, moved, statusByRole(db, 'applied').id, 'manual', noon('2026-10-05'));
		setStatus(db, moved, statusByRole(db, 'screen').id, 'manual', noon('2026-10-05'));
		const recruiter = newJob(db, { source: 'Recruiter email' });

		expect(factOf(db, straight)).toMatchObject({
			kind: 'applied',
			replyOn: '2026-10-01',
			waitKnown: false,
		});
		expect(factOf(db, withRow)).toMatchObject({ replyOn: '2026-10-01', waitKnown: true });
		expect(factOf(db, moved)).toMatchObject({ replyOn: '2026-10-05', waitKnown: true });
		expect(factOf(db, recruiter)?.waitKnown).toBe(true);
	});

	it('an InMail source, or an inbound message before applying, makes it recruiter-started, never applied', () => {
		const db = tempDb();
		enableDol(db);
		const inmail = newJob(db, { source: 'LinkedIn InMail' });
		applied(db, inmail, '2026-10-16');
		expect(factOf(db, inmail)).toMatchObject({ kind: 'recruiter', startedOn: '2026-10-01' });

		const early = newJob(db);
		inbound(db, early, '2026-10-10', 'message');
		applied(db, early, '2026-10-16');
		expect(factOf(db, early)).toMatchObject({
			kind: 'recruiter',
			startedOn: '2026-10-10',
			replyOn: null,
		});

		const plain = newJob(db);
		expect(factOf(db, plain)?.kind).toBeNull();
	});

	it('a note or meeting logged before applying does not make it recruiter-started', () => {
		const db = tempDb();
		enableDol(db);
		const note = newJob(db);
		inbound(db, note, '2026-10-10', 'note');
		applied(db, note, '2026-10-16');
		const meeting = newJob(db);
		inbound(db, meeting, '2026-10-10', 'meeting');
		applied(db, meeting, '2026-10-16');
		inbound(db, meeting, '2026-10-20', 'call');
		const onlyNote = newJob(db);
		inbound(db, onlyNote, '2026-10-10', 'note');
		expect(factOf(db, note)).toMatchObject({ kind: 'applied', startedOn: '2026-10-16' });
		expect(factOf(db, meeting)).toMatchObject({
			kind: 'applied',
			startedOn: '2026-10-16',
			replyOn: '2026-10-20',
		});
		expect(factOf(db, onlyNote)?.kind).toBeNull();
		// A call before applying still makes it recruiter-started.
		const call = newJob(db);
		inbound(db, call, '2026-10-10', 'call');
		applied(db, call, '2026-10-16');
		expect(factOf(db, call)).toMatchObject({ kind: 'recruiter', startedOn: '2026-10-10' });
	});

	it("an inbound email, a status change and a rejection each count as a reply; one before the application doesn't", () => {
		const db = tempDb();
		enableDol(db);
		const email = newJob(db);
		applied(db, email, '2026-10-16');
		inbound(db, email, '2026-10-20', 'email');
		const screen = newJob(db);
		applied(db, screen, '2026-10-16');
		moveTo(db, screen, 'screen', noon('2026-10-22'));
		const rejected = newJob(db);
		applied(db, rejected, '2026-10-16');
		moveTo(db, rejected, 'rejected', noon('2026-10-25'));
		const note = newJob(db);
		applied(db, note, '2026-10-16');
		inbound(db, note, '2026-10-18', 'note');
		const before = newJob(db);
		moveTo(db, before, 'screen', noon('2026-10-14'));
		applied(db, before, '2026-10-16');

		expect(factOf(db, email)?.replyOn).toBe('2026-10-20');
		expect(factOf(db, screen)?.replyOn).toBe('2026-10-22');
		expect(factOf(db, rejected)?.replyOn).toBe('2026-10-25');
		expect(factOf(db, note)?.replyOn).toBeNull();
		expect(factOf(db, before)).toMatchObject({ kind: 'applied', replyOn: null });
	});

	it('a status move that was later undone counts as neither reached, a reply nor a stage', () => {
		const db = tempDb();
		enableDol(db);
		let t = noon('2026-10-20');
		const deps = { db, now: () => t } as unknown as Deps;
		// A mail move to Rejected (or Offer), then Undo on it, as the card or job panel does.
		const undoneMove = (jobId: number, statusRole: 'rejected' | 'offer', at: string) => {
			t = noon(at);
			const msg = db
				.insert(mailMessage)
				.values({
					gmailId: `g${jobId}${statusRole}`,
					threadId: 't',
					kind: 'reply',
					fromEmail: 'pat@acme.com',
					date: t,
					jobId,
					state: 'done',
					createdAt: t,
				})
				.returning()
				.get();
			const p = db
				.insert(proposal)
				.values({
					mailMessageId: msg.id,
					jobId,
					kind: 'status',
					payload: { statusRole },
					createdAt: t,
				})
				.returning()
				.get();
			expect(confirmProposal(deps, p.id).ok).toBe(true);
			t += 60_000;
			expect(undoProposal(deps, p.id)).toMatchObject({ state: 'undone' });
		};
		const rejected = newJob(db);
		setStatus(db, rejected, statusByRole(db, 'applied').id, 'applied', noon('2026-10-16'));
		undoneMove(rejected, 'rejected', '2026-10-20');
		const offered = newJob(db);
		setStatus(db, offered, statusByRole(db, 'applied').id, 'applied', noon('2026-10-16'));
		undoneMove(offered, 'offer', '2026-10-21');
		// A later real move still counts, dated by itself.
		const later = newJob(db);
		setStatus(db, later, statusByRole(db, 'applied').id, 'applied', noon('2026-10-16'));
		undoneMove(later, 'rejected', '2026-10-20');
		setStatus(db, later, statusByRole(db, 'rejected').id, 'manual', noon('2026-10-27'));

		expect(factOf(db, rejected)).toMatchObject({
			kind: 'applied',
			startedOn: '2026-10-16',
			replyOn: null,
			stage: 0,
		});
		expect(factOf(db, offered)).toMatchObject({ kind: 'applied', replyOn: null, stage: 0 });
		expect(factOf(db, later)).toMatchObject({ replyOn: '2026-10-27', stage: 0 });
	});

	it('the stage takes the highest of statuses, interviews and offers', () => {
		const db = tempDb();
		enableDol(db);
		const phone = newJob(db);
		applied(db, phone, '2026-10-16');
		interviewed(db, phone, 'phone_screen');
		const tech = newJob(db);
		applied(db, tech, '2026-10-16');
		interviewed(db, tech, 'technical');
		const offered = newJob(db);
		applied(db, offered, '2026-10-16');
		db.insert(offer)
			.values({ kind: 'offer', jobId: offered, createdAt: OCT_1, updatedAt: OCT_1 })
			.run();
		const accepted = newJob(db);
		moveTo(db, accepted, 'applied', noon('2026-10-16'));
		moveTo(db, accepted, 'accepted', noon('2026-10-30'));
		expect([phone, tech, offered, accepted].map((id) => factOf(db, id)?.stage)).toEqual([
			1, 2, 3, 3,
		]);
	});

	it('sources from the match, then paste, then other', () => {
		const db = tempDb();
		enableDol(db);
		const facts = [newJob(db), newJob(db, { source: 'paste' }), newJob(db), newJob(db)];
		matched(db, facts[0] as number, 'greenhouse');
		matched(db, facts[2] as number, 'linkedin');
		expect(facts.map((id) => factOf(db, id)?.source)).toEqual([
			'boards',
			'pasted',
			'linkedin',
			'other',
		]);
	});
});

describe('median days to first reply', () => {
	const medianOf = (gaps: number[]) => {
		const db = tempDb();
		enableDol(db);
		for (const gap of gaps) {
			const id = newJob(db, { at: noon('2026-10-20') });
			applied(db, id, '2026-11-02');
			inbound(db, id, `2026-11-${String(2 + gap).padStart(2, '0')}`);
		}
		return analyticsFor(db, '4w', NOW).tiles.medianDays;
	};

	it('odd and even counts', () => {
		expect(medianOf([2, 6, 9])).toBe(6);
		expect(medianOf([2, 5])).toBe(4);
		expect(medianOf([])).toBeNull();
	});

	it('leaves out replies whose wait is unknown, and says how many it used', () => {
		const db = tempDb();
		enableDol(db);
		const known = newJob(db, { at: noon('2026-10-20') });
		applied(db, known, '2026-11-02');
		inbound(db, known, '2026-11-09');
		// Created straight into Interviewing: replied, but its wait is unknown.
		const straight = newJob(db, { at: noon('2026-11-03') });
		db.update(job)
			.set({ statusId: statusByRole(db, 'interviewing').id })
			.where(eq(job.id, straight))
			.run();
		const { tiles } = analyticsFor(db, '4w', NOW);
		expect(tiles).toMatchObject({ applications: 2, replies: 2, medianDays: 7, medianFrom: 1 });
	});
});

describe('analyticsFor', () => {
	it('the funnel never grows downward and its splits add up', () => {
		const db = tempDb();
		enableDol(db);
		const offerOnly = newJob(db);
		applied(db, offerOnly, '2026-11-02');
		db.insert(offer)
			.values({ kind: 'offer', jobId: offerOnly, createdAt: OCT_1, updatedAt: OCT_1 })
			.run();
		const recruiter = newJob(db, { source: 'LinkedIn InMail', at: noon('2026-11-03') });
		moveTo(db, recruiter, 'screen', noon('2026-11-05'));
		const counts = analyticsFor(db, '4w', NOW).funnel.map((s) => [
			s.key,
			s.total,
			s.applied,
			s.recruiter,
		]);
		expect(counts).toEqual([
			['started', 2, 1, 1],
			['screen', 2, 1, 1],
			['interviews', 1, 1, 0],
			['offer', 1, 1, 0],
		]);
	});

	it('sources from the match, then paste, then other; few under 5', () => {
		const db = tempDb();
		enableDol(db);
		const board = newJob(db);
		matched(db, board, 'greenhouse');
		const paste = newJob(db, { source: 'paste' });
		const none = newJob(db);
		for (const id of [board, paste, none]) applied(db, id, '2026-11-02');
		inbound(db, paste, '2026-11-04');
		const { bySource } = analyticsFor(db, '4w', NOW);
		expect(bySource.map((r) => r.key)).toEqual(['pasted', 'boards', 'other']);
		expect(bySource.every((r) => r.few)).toBe(true);
		expect(bySource[0]).toMatchObject({ label: 'Pasted by you', n: 1, replied: 1, rate: 100 });
		expect(bySource[1]).toMatchObject({ label: 'Watched boards', rate: 0 });
	});

	it('Not scored and the bands', () => {
		const db = tempDb();
		enableDol(db);
		for (const score of [85, 60, 59, null]) {
			const id = newJob(db);
			db.update(job).set({ fitScore: score }).where(eq(job.id, id)).run();
			applied(db, id, '2026-11-02');
		}
		expect(jobFacts(db, TZ).map((f) => f.fit)).toEqual(['high', 'mid', 'low', 'none']);
		const { byFit } = analyticsFor(db, '4w', NOW);
		expect(byFit.map((r) => [r.key, r.label, r.n])).toEqual([
			['high', '80–100', 1],
			['mid', '60–79', 1],
			['low', 'Under 60', 1],
			['none', 'Not scored', 1],
		]);
	});

	it('analyticsFor fills weeks, tiles and the recruiter line', () => {
		const db = tempDb();
		enableDol(db);
		const app = newJob(db);
		applied(db, app, '2026-11-03');
		inbound(db, app, '2026-11-05', 'call');
		const old = newJob(db);
		applied(db, old, '2026-09-01');
		const recruiter = newJob(db, { source: 'Recruiter email', at: noon('2026-11-04') });
		interviewed(db, recruiter, 'phone_screen');
		recordDol(
			db,
			{
				type: 'other',
				state: 'logged',
				date: '2026-11-10',
				activity: 'Workshop',
				origin: 'manual',
			},
			NOW,
		);
		recordDol(
			db,
			{ type: 'other', state: 'logged', date: '2026-11-04', activity: 'Webinar', origin: 'manual' },
			NOW,
		);

		const out = analyticsFor(db, '4w', NOW);
		expect(out).toMatchObject({ range: '4w', today: '2026-11-12', required: 3, layoffSet: false });
		expect(out.weeks).toHaveLength(4);
		expect(out.weeks[2]).toMatchObject({ start: '2026-11-02', applications: 1, replies: 1 });
		expect(out.tiles).toEqual({
			activitiesThisWeek: 1,
			activitiesLastWeek: 1,
			applications: 1,
			replies: 1,
			rate: 100,
			medianDays: 2,
			medianFrom: 1,
			weeksMet: 0,
			weeks: 4,
		});
		expect(out.recruiter).toEqual({ jobs: 1, screened: 1 });
		expect(out.summary).toBeNull();
	});

	it('a one-week range takes last week from the week before', () => {
		const db = tempDb();
		enableDol(db);
		db.insert(setting)
			.values({
				key: 'dol',
				value: JSON.stringify({ enabled: true, laidOffOn: '2026-11-10' }),
				updatedAt: NOW,
			})
			.onConflictDoUpdate({
				target: setting.key,
				set: { value: JSON.stringify({ enabled: true, laidOffOn: '2026-11-10' }) },
			})
			.run();
		recordDol(
			db,
			{ type: 'other', state: 'logged', date: '2026-11-04', activity: 'Webinar', origin: 'manual' },
			NOW,
		);
		const out = analyticsFor(db, 'layoff', NOW);
		expect(out.layoffSet).toBe(true);
		expect(out.weeks).toHaveLength(1);
		expect(out.tiles).toMatchObject({ activitiesThisWeek: 0, activitiesLastWeek: 1, weeks: 1 });
	});
});
