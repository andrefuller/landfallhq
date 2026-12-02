import { eq, sql } from 'drizzle-orm';
import { dateIn } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { interaction, job } from '../db/schema.js';
import { APPLIED_SUBJECT, isHiringSystem } from './prefilter.js';

const day = (ms: number, tz: string) => dateIn(new Date(ms).toISOString(), tz);

/** The inbound email interaction on the job (spec §7): written before any AI reads the reply. */
export function writeInteraction(
	tx: Pick<Db, 'insert' | 'update'>,
	r: {
		jobId: number;
		contactId: number | null;
		gmailId: string;
		subject: string;
		date: number;
		/** A LinkedIn message (InMail) rather than an email. */
		via?: 'linkedin' | 'email';
		/** The sender: a hiring system's "application received" is logged but is no activity. */
		fromEmail?: string;
	},
	tz: string,
	now: number,
): void {
	const linkedin = r.via === 'linkedin';
	tx.insert(interaction)
		.values({
			jobId: r.jobId,
			contactId: r.contactId,
			kind: linkedin ? 'message' : 'email',
			channel: linkedin ? 'linkedin' : 'email',
			direction: 'inbound',
			date: day(r.date, tz),
			summary: r.subject.trim() || '(no subject)',
			gmailMessageId: r.gmailId,
			createdAt: now,
		})
		.onConflictDoNothing({ target: interaction.gmailMessageId })
		.run();
	if (r.fromEmail && isHiringSystem(r.fromEmail) && APPLIED_SUBJECT.test(r.subject)) return;
	// The email's own date, and never back: an old email read again doesn't make the job look new.
	tx.update(job)
		.set({ lastActivityAt: sql`max(coalesce(${job.lastActivityAt}, 0), ${r.date})` })
		.where(eq(job.id, r.jobId))
		.run();
}
