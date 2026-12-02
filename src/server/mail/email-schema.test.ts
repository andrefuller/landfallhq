import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { interview, mailMessage, proposal } from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import { tempDb } from '../test/helpers.js';

const NOW = Date.UTC(2026, 10, 12, 12);

function setup() {
	const db = tempDb();
	const jobId = createJob(db, { company: 'Acme', title: 'Staff Engineer' }, NOW).id;
	const mail = db
		.insert(mailMessage)
		.values({
			gmailId: 'g1',
			threadId: 't1',
			kind: 'reply',
			fromEmail: 'r@acme.test',
			date: NOW,
			createdAt: NOW,
			state: 'done',
			jobId,
		})
		.returning()
		.get();
	return { db, jobId, mail };
}

describe('email handling columns', () => {
	it('a proposal can hold the applied state, an undo record and evidence', () => {
		const { db, jobId, mail } = setup();
		const undo = { kind: 'task', taskId: 7 };
		const row = db
			.insert(proposal)
			.values({
				mailMessageId: mail.id,
				jobId,
				kind: 'prep',
				payload: { interviewId: null, tips: [] },
				state: 'applied',
				createdAt: NOW,
				evidence: 'Please prepare a short demo',
				undo,
			})
			.returning()
			.get();
		expect(row.state).toBe('applied');
		expect(row.evidence).toBe('Please prepare a short demo');
		expect(row.undo).toEqual(undo);
	});

	it('evidence defaults to empty and undo to null', () => {
		const { db, jobId, mail } = setup();
		const row = db
			.insert(proposal)
			.values({
				mailMessageId: mail.id,
				jobId,
				kind: 'task',
				payload: { title: 'x' },
				createdAt: NOW,
			})
			.returning()
			.get();
		expect(row.evidence).toBe('');
		expect(row.undo).toBeNull();
	});

	it('mail_message.interview_id is set to null when the interview is deleted', () => {
		const { db, jobId, mail } = setup();
		const iv = db
			.insert(interview)
			.values({
				jobId,
				kind: 'phone_screen',
				startsAt: NOW,
				createdAt: NOW,
			} as typeof interview.$inferInsert)
			.returning()
			.get();
		db.update(mailMessage)
			.set({ interviewId: iv.id, handledAt: NOW })
			.where(eq(mailMessage.id, mail.id))
			.run();
		db.delete(interview).where(eq(interview.id, iv.id)).run();
		const after = db.select().from(mailMessage).where(eq(mailMessage.id, mail.id)).get();
		expect(after?.interviewId).toBeNull();
		expect(after?.handledAt).toBe(NOW);
	});
});
