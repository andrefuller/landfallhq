import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { calendarRemoval, draft, draftRemoval, interview, job } from '../db/schema.js';
import { dueThankYous, makeDraft } from '../drafts/followups.js';
import { DAY, draftDeps, NOW, seedContact, seedFacts, seedJob } from '../test/drafts.js';
import { deleteJob, setStatus, statusByRole } from './repo.js';

// Final review, items 2 and 6 (Ruling 33): the app's own Calendar events and Gmail drafts don't
// outlive a deleted job, and a closed job keeps no follow-up or thank-you.

type Db = ReturnType<typeof draftDeps>['db'];

function addDraft(db: Db, jobId: number, state: 'in_gmail' | 'needs_contact' | 'sent', id: string) {
	return db
		.insert(draft)
		.values({
			kind: 'follow_up',
			jobId,
			state,
			subject: 's',
			body: 'b',
			gmailDraftId: state === 'needs_contact' ? null : id,
			gmailMessageId: state === 'needs_contact' ? null : `m-${id}`,
			createdAt: NOW,
			updatedAt: NOW,
		})
		.returning()
		.get();
}

function addInterview(db: Db, jobId: number, eventId: string, owned: boolean) {
	db.insert(interview)
		.values({
			jobId,
			kind: 'technical',
			startsAt: new Date(NOW + DAY).toISOString(),
			calendarEventId: eventId,
			calendarOwned: owned,
			createdAt: NOW,
		})
		.run();
}

const removals = (db: Db) => ({
	events: db
		.select()
		.from(calendarRemoval)
		.all()
		.map((r) => r.eventId),
	drafts: db
		.select()
		.from(draftRemoval)
		.all()
		.map((r) => r.gmailDraftId),
});

describe('deleteJob', () => {
	it("queues the app's own Calendar events and Gmail drafts, never a recruiter's invite", () => {
		const { db } = draftDeps();
		const j = seedJob(db, { appliedDaysAgo: 11 });
		const other = seedJob(db, { appliedDaysAgo: 11, company: 'Globex' });
		addInterview(db, j.id, 'ev-ours', true);
		addInterview(db, j.id, 'ev-invite', false);
		addInterview(db, other.id, 'ev-other', true);
		addDraft(db, j.id, 'in_gmail', 'g1');
		addDraft(db, j.id, 'needs_contact', 'x');
		addDraft(db, other.id, 'in_gmail', 'g2');
		deleteJob(db, j.id, NOW);
		expect(removals(db)).toEqual({ events: ['ev-ours'], drafts: ['g1'] });
		expect(db.select().from(job).where(eq(job.id, j.id)).get()).toBeUndefined();
	});
});

describe('a job reaching an end status', () => {
	it('dismisses its open drafts and queues their Gmail drafts; sent ones stay', () => {
		const { db } = draftDeps();
		const j = seedJob(db, { appliedDaysAgo: 11 });
		const inGmail = addDraft(db, j.id, 'in_gmail', 'g1');
		const unaddressed = addDraft(db, j.id, 'needs_contact', 'x');
		const sent = addDraft(db, j.id, 'sent', 'g-sent');
		setStatus(db, j.id, statusByRole(db, 'rejected').id, 'manual', NOW + 1);
		const state = (id: number) => db.select().from(draft).where(eq(draft.id, id)).get();
		// Its Gmail draft id stays until the mail check removes it (a sent one is marked sent then).
		expect(state(inGmail.id)).toMatchObject({ state: 'dismissed', gmailDraftId: 'g1' });
		expect(state(unaddressed.id)?.state).toBe('dismissed');
		expect(state(sent.id)).toMatchObject({ state: 'sent', gmailDraftId: 'g-sent' });
		expect(removals(db).drafts).toEqual(['g1']);
	});

	it('a move to a status that is not an end leaves drafts alone', () => {
		const { db } = draftDeps();
		const j = seedJob(db, { appliedDaysAgo: 11 });
		const d = addDraft(db, j.id, 'in_gmail', 'g1');
		setStatus(db, j.id, statusByRole(db, 'interviewing').id, 'manual', NOW + 1);
		expect(db.select().from(draft).where(eq(draft.id, d.id)).get()?.state).toBe('in_gmail');
		expect(removals(db).drafts).toEqual([]);
	});

	it('no thank-you is due for an interview on a closed job', () => {
		const { db } = draftDeps();
		const j = seedJob(db, { appliedDaysAgo: 11 });
		db.insert(interview)
			.values({
				jobId: j.id,
				kind: 'technical',
				startsAt: new Date(NOW - 2 * 3_600_000).toISOString(),
				durationMin: 60,
				createdAt: NOW,
			})
			.run();
		expect(dueThankYous(db, NOW)).toHaveLength(1);
		setStatus(db, j.id, statusByRole(db, 'rejected').id, 'manual', NOW);
		expect(dueThankYous(db, NOW)).toEqual([]);
	});

	it('a job closed while the AI wrote gets no draft', async () => {
		const t = draftDeps();
		seedFacts(t.db);
		const j = seedJob(t.db, { appliedDaysAgo: 11 });
		seedContact(t.db, j.id);
		t.box.onAi = () => setStatus(t.db, j.id, statusByRole(t.db, 'rejected').id, 'manual', NOW);
		expect(await makeDraft(t.deps, 'follow_up', j.id)).toBe('skipped');
		expect(t.db.select().from(draft).all()).toEqual([]);
		expect(t.draftCalls()).toEqual([]);
	});
});
