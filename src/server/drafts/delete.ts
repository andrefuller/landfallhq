// Every deletion of one of the app's Gmail drafts goes through here. Gmail's draft delete is
// permanent and skips Trash, and a draft can end up pointing at the message that was sent from it
// (on Nov 17 a sent thank-you vanished with its "leftover" draft), so a draft whose message has
// been sent is never deleted. Each call is written to the audit log with what asked for it.
import type { Db } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import type { Gmail } from '../google/gmail.js';
import { GoogleHttpError } from '../google/request.js';

/** What asked for the deletion: a button they pressed, or the app tidying up after itself. */
export type DraftDeleteVia =
	| 'dismiss_button'
	| 'delete_draft_button'
	| 'redraft_blocked'
	| 'closed_while_writing'
	| 'job_closed';

const BY_USER: readonly DraftDeleteVia[] = ['dismiss_button', 'delete_draft_button'];

export type DraftDeleteOutcome = 'deleted' | 'already_gone' | 'kept_sent';

const is404 = (e: unknown) => e instanceof GoogleHttpError && e.status === 404;

/**
 * Deletes the app's Gmail draft `gmailDraftId`, unless the message it points to has been sent
 * (it is `sentMessageId`, or Gmail labels it SENT): then it is left alone. Gone already counts as
 * done. Other failures are thrown, after the attempt is logged.
 */
export async function deleteAppDraft(
	db: Pick<Db, 'insert'>,
	gmail: Pick<Gmail, 'draftMessageId' | 'getMeta' | 'deleteDraft'>,
	gmailDraftId: string,
	o: { via: DraftDeleteVia; draftId?: number | null; sentMessageId?: string | null; now: number },
): Promise<DraftDeleteOutcome> {
	const log = (outcome: DraftDeleteOutcome | 'failed', messageId: string | null) =>
		db
			.insert(auditLog)
			.values({
				at: o.now,
				actor: BY_USER.includes(o.via) ? 'user' : 'app',
				action: 'gmail.draft_delete',
				detail: JSON.stringify({
					gmailDraftId,
					draftId: o.draftId ?? null,
					via: o.via,
					outcome,
					messageId,
				}),
			})
			.run();
	let messageId: string | null = null;
	try {
		messageId = await gmail.draftMessageId(gmailDraftId);
		if (messageId === null) {
			log('already_gone', null);
			return 'already_gone';
		}
		const sent =
			(o.sentMessageId != null && messageId === o.sentMessageId) ||
			(messageId !== '' && (await sentLabel(gmail, messageId)));
		if (sent) {
			log('kept_sent', messageId);
			return 'kept_sent';
		}
		await gmail.deleteDraft(gmailDraftId);
		log('deleted', messageId);
		return 'deleted';
	} catch (e) {
		if (is404(e)) {
			log('already_gone', messageId);
			return 'already_gone';
		}
		log('failed', messageId);
		throw e;
	}
}

/** Whether Gmail labels the message SENT; a message it can't find isn't. */
async function sentLabel(gmail: Pick<Gmail, 'getMeta'>, messageId: string): Promise<boolean> {
	try {
		return (await gmail.getMeta(messageId)).labels.includes('SENT');
	} catch (e) {
		if (is404(e)) return false;
		throw e;
	}
}
