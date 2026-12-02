// Emails stored before the app kept attachment names get them filled in, a few per mail check,
// newest first, so "did my resume go with that email?" has an answer for older mail too.
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { mailMessage } from '../db/schema.js';
import type { Gmail } from '../google/gmail.js';
import { GoogleAuthError, GoogleHttpError } from '../google/request.js';

/** Emails read again per mail check: a page of Gmail reads, well under its rate limits. */
export const BACKFILL_BATCH = 25;

/**
 * Reads up to `limit` stored emails whose attachments aren't known yet and stores their names.
 * Alerts are left out (their postings are what matter). One gone from Gmail is marked gone, its
 * attachments left unknown: deleted is not the same as none.
 * A sign-in failure stops the mail job as usual; any other failure ends the pass for this run.
 */
export async function backfillAttachments(
	db: Db,
	gmail: Pick<Gmail, 'get'>,
	limit = BACKFILL_BATCH,
	now = Date.now(),
): Promise<{ attachments_backfilled: number }> {
	const rows = db
		.select({ id: mailMessage.id, gmailId: mailMessage.gmailId })
		.from(mailMessage)
		.where(
			and(
				isNull(mailMessage.attachments),
				isNull(mailMessage.goneAt),
				ne(mailMessage.kind, 'alert'),
			),
		)
		.orderBy(desc(mailMessage.date), desc(mailMessage.id))
		.limit(limit)
		.all();
	let done = 0;
	for (const row of rows) {
		let names: string[];
		try {
			names = (await gmail.get(row.gmailId)).attachments ?? [];
		} catch (e) {
			if (e instanceof GoogleHttpError && e.status === 404) {
				db.update(mailMessage).set({ goneAt: now }).where(eq(mailMessage.id, row.id)).run();
				done++;
				continue;
			}
			if (e instanceof GoogleAuthError) throw e;
			console.error(`mail: attachment backfill stopped: ${(e as Error).message}`);
			break;
		}
		db.update(mailMessage).set({ attachments: names }).where(eq(mailMessage.id, row.id)).run();
		done++;
	}
	return { attachments_backfilled: done };
}
