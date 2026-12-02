// A resume PDF attached to a follow-up or thank-you draft: the job's newest approved resume that
// has a stored PDF and still passes the check on current facts (what Apply would send).

import { eq } from 'drizzle-orm';
import { type CanAttachResume, type DraftResume, NO_RESUME_REASON } from '../../shared/drafts.js';
import { company, contact, interaction, job } from '../db/schema.js';
import { readyVersion } from '../docs/apply.js';
import { readUpload, uploadsDir } from '../dol/files.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import { pdfFileName } from '../tailor/render.js';
import { findVersion } from '../tailor/versions.js';

type Db = Deps['db'];

/** The version a new attachment would use, or null. */
export function attachableResume(db: Db, jobId: number, now: number) {
	const v = readyVersion(db, jobId, 'resume', now);
	return v?.pdfStoredName ? v : null;
}

export function canAttachResume(db: Db, jobId: number, now: number): CanAttachResume {
	const v = attachableResume(db, jobId, now);
	return v ? { ok: true, n: v.n } : { ok: false, reason: NO_RESUME_REASON };
}

/** The PDF's file name, as the download names it: `{Name} - {Company} resume.pdf`. */
export function resumeFileName(db: Db, jobId: number): string {
	const co = db
		.select({ name: company.name })
		.from(job)
		.innerJoin(company, eq(company.id, job.companyId))
		.where(eq(job.id, jobId))
		.get();
	return pdfFileName(readSettings(db).contact.name, co?.name ?? '', 'resume');
}

/** The attached version as the card shows it; null when none (or it was deleted). */
export function draftResume(db: Db, versionId: number | null): DraftResume | null {
	const v = versionId === null ? undefined : findVersion(db, versionId);
	return v ? { versionId: v.row.id, n: v.row.n, fileName: resumeFileName(db, v.jobId) } : null;
}

/** The attached version's PDF bytes and file name; null when the version or its file is gone. */
export function resumeAttachment(
	deps: Deps,
	versionId: number | null,
): { fileName: string; bytes: Uint8Array } | null {
	const v = versionId === null ? undefined : findVersion(deps.db, versionId);
	const stored = v?.row.pdfStoredName;
	const bytes = stored ? readUpload(uploadsDir(deps.config.databasePath), stored) : null;
	return v && bytes ? { fileName: resumeFileName(deps.db, v.jobId), bytes } : null;
}

/**
 * The resume that actually went with a sent draft, read from the sent email's attachments: the
 * draft's own PDF by its file name, else any file named like a resume. Null when none did, or
 * when the email's attachments aren't known (no email, or not checked yet): never assumed.
 */
export function sentResume(
	db: Pick<Db, 'select'>,
	d: { jobId: number; resumeVersionId: number | null },
	attachments: string[] | null | undefined,
): { file: string; draftsOwn: boolean } | null {
	if (!attachments?.length) return null;
	const own = d.resumeVersionId === null ? null : resumeFileName(db as Db, d.jobId);
	const file =
		attachments.find((a) => a === own) ?? attachments.find((a) => /r[eé]sum[eé]/i.test(a));
	return file ? { file, draftsOwn: file === own } : null;
}

/**
 * A draft they sent with a resume attached: "Sent resume v{n} to {name}" in the job's Activity
 * when it was the draft's own PDF, else the file's name (a note, so it doesn't count as the email
 * itself).
 */
export function logResumeSent(
	db: Pick<Db, 'select' | 'insert'>,
	d: { jobId: number; contactId: number | null; resumeVersionId: number | null },
	sent: { file: string; draftsOwn: boolean },
	date: string,
	now: number,
): void {
	const v = d.resumeVersionId === null ? undefined : findVersion(db, d.resumeVersionId);
	const name =
		d.contactId === null
			? undefined
			: db.select({ name: contact.name }).from(contact).where(eq(contact.id, d.contactId)).get()
					?.name;
	const what = sent.draftsOwn && v ? `resume v${v.row.n}` : `a resume (“${sent.file}”)`;
	db.insert(interaction)
		.values({
			jobId: d.jobId,
			contactId: d.contactId,
			kind: 'note',
			channel: 'email',
			date,
			summary: `Sent ${what} to ${name ?? 'them'}`,
			createdAt: now,
		})
		.run();
}
