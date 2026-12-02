import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { mailMessage } from '../db/schema.js';
import type { MailParts } from '../google/gmail.js';
import { GoogleAuthError, GoogleHttpError } from '../google/request.js';
import { tempDb } from '../test/helpers.js';
import { backfillAttachments } from './attachments.js';

const NOW = Date.UTC(2026, 10, 17, 20);

function addMail(
	db: ReturnType<typeof tempDb>,
	gmailId: string,
	kind: 'sent' | 'reply' | 'alert',
	date: number,
	attachments: string[] | null = null,
) {
	db.insert(mailMessage)
		.values({
			gmailId,
			threadId: `t-${gmailId}`,
			kind,
			fromEmail: 'a@b.example',
			date,
			state: 'done',
			attachments,
			createdAt: NOW,
		})
		.run();
}
const attachmentsOf = (db: ReturnType<typeof tempDb>, gmailId: string) =>
	db
		.select({ a: mailMessage.attachments })
		.from(mailMessage)
		.where(eq(mailMessage.gmailId, gmailId))
		.get()?.a;

const gmailWith = (answers: Record<string, string[] | Error>) => {
	const asked: string[] = [];
	return {
		asked,
		gmail: {
			get: async (id: string) => {
				asked.push(id);
				const a = answers[id];
				if (a instanceof Error) throw a;
				return { id, attachments: a ?? [] } as unknown as MailParts;
			},
		},
	};
};

describe('backfillAttachments', () => {
	it('fills in emails not yet checked, newest first, a batch at a time, leaving alerts alone', async () => {
		const db = tempDb();
		addMail(db, 'old', 'sent', NOW - 3_000);
		addMail(db, 'new', 'sent', NOW - 1_000);
		addMail(db, 'reply', 'reply', NOW - 2_000);
		addMail(db, 'alert', 'alert', NOW);
		addMail(db, 'known', 'sent', NOW, ['cv.pdf']);
		const { gmail, asked } = gmailWith({ new: ['Andre Fuller resume v4.pdf'], reply: [] });
		expect(await backfillAttachments(db, gmail, 2)).toEqual({ attachments_backfilled: 2 });
		expect(asked).toEqual(['new', 'reply']);
		expect(attachmentsOf(db, 'new')).toEqual(['Andre Fuller resume v4.pdf']);
		expect(attachmentsOf(db, 'reply')).toEqual([]);
		expect(attachmentsOf(db, 'old')).toBeNull();
		expect(attachmentsOf(db, 'alert')).toBeNull();
		// The next run takes the rest; then there's nothing left to read.
		expect(await backfillAttachments(db, gmail, 2)).toEqual({ attachments_backfilled: 1 });
		expect(await backfillAttachments(db, gmail, 2)).toEqual({ attachments_backfilled: 0 });
		expect(asked).toEqual(['new', 'reply', 'old']);
	});

	it('an email gone from Gmail is marked deleted, not "none"; another failure ends the pass, a sign-in one stops the job', async () => {
		const db = tempDb();
		addMail(db, 'gone', 'sent', NOW);
		addMail(db, 'flaky', 'sent', NOW - 1_000);
		addMail(db, 'later', 'sent', NOW - 2_000);
		const { gmail } = gmailWith({
			gone: new GoogleHttpError(404),
			flaky: new GoogleHttpError(500),
		});
		expect(await backfillAttachments(db, gmail, undefined, NOW)).toEqual({
			attachments_backfilled: 1,
		});
		expect(attachmentsOf(db, 'gone')).toBeNull();
		expect(
			db
				.select({ g: mailMessage.goneAt })
				.from(mailMessage)
				.where(eq(mailMessage.gmailId, 'gone'))
				.get()?.g,
		).toBe(NOW);
		expect(attachmentsOf(db, 'flaky')).toBeNull();
		expect(attachmentsOf(db, 'later')).toBeNull();
		const auth = gmailWith({ flaky: new GoogleAuthError() });
		await expect(backfillAttachments(db, auth.gmail)).rejects.toBeInstanceOf(GoogleAuthError);
		// A deleted one isn't asked about again.
		expect(auth.asked).toEqual(['flaky']);
	});
});
