import { describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema.js';
import type { MailParts } from '../google/gmail.js';
import { GoogleHttpError } from '../google/request.js';
import { tempDb } from '../test/helpers.js';
import { deleteAppDraft } from './delete.js';

const NOW = Date.UTC(2026, 10, 17, 23, 12);

/** A Gmail where draft `d1` points at message `pointsTo`, labelled `labels`. */
function gmailWith(pointsTo: string | null, labels: string[] = ['DRAFT'], deleteError?: Error) {
	const calls: string[] = [];
	return {
		calls,
		gmail: {
			draftMessageId: async (id: string) => {
				calls.push(`get draft ${id}`);
				return pointsTo;
			},
			getMeta: async (id: string) => {
				calls.push(`get message ${id}`);
				return { id, labels } as unknown as MailParts;
			},
			deleteDraft: async (id: string) => {
				calls.push(`delete draft ${id}`);
				if (deleteError) throw deleteError;
			},
		},
	};
}
const logged = (db: ReturnType<typeof tempDb>) =>
	db
		.select()
		.from(auditLog)
		.all()
		.map((a) => ({ actor: a.actor, action: a.action, ...JSON.parse(a.detail ?? '{}') }));

describe('deleteAppDraft', () => {
	it('deletes an unsent draft and logs which button asked for it', async () => {
		const db = tempDb();
		const { gmail, calls } = gmailWith('m-draft');
		expect(
			await deleteAppDraft(db, gmail, 'd1', { via: 'dismiss_button', draftId: 9, now: NOW }),
		).toBe('deleted');
		expect(calls).toEqual(['get draft d1', 'get message m-draft', 'delete draft d1']);
		expect(logged(db)).toEqual([
			{
				actor: 'user',
				action: 'gmail.draft_delete',
				gmailDraftId: 'd1',
				draftId: 9,
				via: 'dismiss_button',
				outcome: 'deleted',
				messageId: 'm-draft',
			},
		]);
	});

	it('never deletes a draft that points at the sent email: the Nov 17 leftover', async () => {
		const db = tempDb();
		// Pointing at the message recorded as sent.
		const known = gmailWith('m-sent');
		expect(
			await deleteAppDraft(db, known.gmail, 'd1', {
				via: 'delete_draft_button',
				draftId: 9,
				sentMessageId: 'm-sent',
				now: NOW,
			}),
		).toBe('kept_sent');
		expect(known.calls).toEqual(['get draft d1']);
		// Or at any message Gmail labels SENT.
		const labelled = gmailWith('m-other', ['SENT']);
		expect(
			await deleteAppDraft(db, labelled.gmail, 'd1', { via: 'delete_draft_button', now: NOW }),
		).toBe('kept_sent');
		expect(labelled.calls).not.toContain('delete draft d1');
		expect(logged(db).map((l) => [l.actor, l.via, l.outcome])).toEqual([
			['user', 'delete_draft_button', 'kept_sent'],
			['user', 'delete_draft_button', 'kept_sent'],
		]);
	});

	it('a draft already gone is done; a failed delete is logged and thrown', async () => {
		const db = tempDb();
		const gone = gmailWith(null);
		expect(await deleteAppDraft(db, gone.gmail, 'd1', { via: 'job_closed', now: NOW })).toBe(
			'already_gone',
		);
		expect(gone.calls).toEqual(['get draft d1']);
		const raced = gmailWith('m-draft', ['DRAFT'], new GoogleHttpError(404));
		expect(await deleteAppDraft(db, raced.gmail, 'd1', { via: 'redraft_blocked', now: NOW })).toBe(
			'already_gone',
		);
		const broken = gmailWith('m-draft', ['DRAFT'], new GoogleHttpError(500));
		await expect(
			deleteAppDraft(db, broken.gmail, 'd1', { via: 'closed_while_writing', now: NOW }),
		).rejects.toBeInstanceOf(GoogleHttpError);
		expect(logged(db).map((l) => [l.actor, l.via, l.outcome])).toEqual([
			['app', 'job_closed', 'already_gone'],
			['app', 'redraft_blocked', 'already_gone'],
			['app', 'closed_while_writing', 'failed'],
		]);
	});
});
