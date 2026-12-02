import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { interaction, job } from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import { tempDb } from '../test/helpers.js';
import { writeInteraction } from './interaction.js';

const NOW = Date.parse('2026-11-17T15:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const TZ = 'America/Toronto';

function setup(lastActivityAt: number) {
	const db = tempDb();
	const jobId = createJob(db, { company: 'Acme', title: 'Engineer' }, NOW).id;
	db.update(job).set({ lastActivityAt }).where(eq(job.id, jobId)).run();
	const last = () => db.select().from(job).where(eq(job.id, jobId)).get()?.lastActivityAt;
	const write = (o: { gmailId: string; date: number; subject?: string; fromEmail?: string }) =>
		writeInteraction(
			db,
			{ jobId, contactId: null, subject: o.subject ?? 'Next steps', ...o },
			TZ,
			NOW,
		);
	return { db, last, write };
}

describe('writeInteraction (phase 2 #16)', () => {
	it("an old email read again never makes the job look newer than the email's own date", () => {
		const s = setup(NOW - 10 * DAY);
		s.write({ gmailId: 'old', date: NOW - 20 * DAY });
		expect(s.last()).toBe(NOW - 10 * DAY);
		s.write({ gmailId: 'new', date: NOW - 2 * DAY });
		expect(s.last()).toBe(NOW - 2 * DAY);
		expect(s.db.select().from(interaction).all()).toHaveLength(2);
	});

	it("a hiring system's application acknowledgement is logged but is not activity", () => {
		const s = setup(NOW - 10 * DAY);
		s.write({
			gmailId: 'ack',
			date: NOW - DAY,
			subject: 'Thank you for applying to Acme',
			fromEmail: 'no-reply@us.greenhouse-mail.io',
		});
		expect(s.last()).toBe(NOW - 10 * DAY);
		expect(s.db.select().from(interaction).all()).toHaveLength(1);
	});
});
