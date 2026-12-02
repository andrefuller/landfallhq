import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { mailMessage } from '../db/schema.js';
import { normSubject } from '../drafts/followups.js';

const MIN_SUBJECT = 12;

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * A reply the app already stores that this pasted text contains: its subject (Re:/Fwd: removed,
 * at least 12 characters) and its sender (address, or a name of two or more words) both appear.
 * The newest such reply wins.
 */
export function findStoredReply(
	db: Pick<Db, 'select'>,
	text: string,
): { mailId: number; jobId: number; subject: string; date: number } | null {
	const hay = squash(text);
	let best: { mailId: number; jobId: number; subject: string; date: number } | null = null;
	const rows = db
		.select({
			id: mailMessage.id,
			jobId: mailMessage.jobId,
			subject: mailMessage.subject,
			fromEmail: mailMessage.fromEmail,
			fromName: mailMessage.fromName,
			date: mailMessage.date,
		})
		.from(mailMessage)
		.where(and(eq(mailMessage.kind, 'reply'), isNotNull(mailMessage.jobId)))
		.all();
	for (const r of rows) {
		if (r.jobId === null || (best && r.date <= best.date)) continue;
		const subject = normSubject(r.subject);
		if (subject.length < MIN_SUBJECT || !hay.includes(subject)) continue;
		const email = squash(r.fromEmail);
		const name = squash(r.fromName);
		const sender =
			(email !== '' && hay.includes(email)) || (name.split(' ').length >= 2 && hay.includes(name));
		if (sender) best = { mailId: r.id, jobId: r.jobId, subject: r.subject, date: r.date };
	}
	return best;
}

/**
 * A reply waiting in Unmatched (no job yet) that this pasted text contains, by the same test as
 * findStoredReply: saving the paste on a job then takes it out of Unmatched.
 */
export function findUnmatchedReply(
	db: Pick<Db, 'select'>,
	text: string,
): { mailId: number; subject: string } | null {
	const hay = squash(text);
	const rows = db
		.select({
			id: mailMessage.id,
			subject: mailMessage.subject,
			fromEmail: mailMessage.fromEmail,
			fromName: mailMessage.fromName,
			date: mailMessage.date,
		})
		.from(mailMessage)
		.where(and(eq(mailMessage.kind, 'reply'), eq(mailMessage.state, 'unmatched')))
		.all()
		.sort((a, b) => b.date - a.date);
	for (const r of rows) {
		const subject = normSubject(r.subject);
		if (subject.length < MIN_SUBJECT || !hay.includes(subject)) continue;
		const email = squash(r.fromEmail);
		const name = squash(r.fromName);
		if (
			(email !== '' && hay.includes(email)) ||
			(name.split(' ').length >= 2 && hay.includes(name))
		)
			return { mailId: r.id, subject: r.subject };
	}
	return null;
}

/** Who a stored email is from, to tell which extracted message it is. */
export function storedSender(
	db: Pick<Db, 'select'>,
	mailId: number,
): { fromEmail: string; fromName: string } {
	const r = db
		.select({ fromEmail: mailMessage.fromEmail, fromName: mailMessage.fromName })
		.from(mailMessage)
		.where(eq(mailMessage.id, mailId))
		.get();
	return r ?? { fromEmail: '', fromName: '' };
}
