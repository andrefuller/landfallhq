// The cover letter as a document kind. Every read and approval reviews it on current facts.

import type { ContactDetails } from '../../shared/api.js';
import { type CoverLetter, coverLetter } from '../../shared/cover.js';
import { letterDate } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { readSettings } from '../settings.js';
import { assetFiles, renderCoverHtml } from '../tailor/render.js';
import type { VersionRow } from '../tailor/versions.js';
import { coverSnapshotChanged, coverView, reviewCoverNow } from './cover.js';
import { accentFor, jobFor } from './job-text.js';
import { registerKind } from './kinds.js';

type CoverInputs = {
	contact: ContactDetails;
	date: string;
	company: string;
	paragraphs: string[];
	accent?: string;
};

/**
 * The letter as it renders from live settings and the job: opening, proofs as one paragraph,
 * close, and the company color when the job's switch is on.
 */
function inputs(db: Db, jobId: number, row: VersionRow, now: number): CoverInputs {
	const { contact, dol } = readSettings(db);
	const c = row.content as CoverLetter;
	const accent = accentFor(db, jobId);
	const proofs = c.proofs
		.map((p) => p.text.trim())
		.filter(Boolean)
		.join(' ');
	return {
		contact,
		date: letterDate(row.approvedAt ?? now, dol.timeZone),
		company: jobFor(db, jobId)?.company ?? '',
		paragraphs: [c.opening, proofs, c.close].filter((p) => p.trim()),
		...(accent && { accent }),
	};
}

registerKind('cover_letter', {
	content: coverLetter,
	view: coverView,
	blocking: (db, jobId, content, now, facts) => {
		const review = reviewCoverNow(db, jobId, content as CoverLetter, now, facts);
		return { blocking: review.blocking, review };
	},
	// Taken at approval, so its date is the approval date.
	snapshot: inputs,
	// Approved under a name or color since changed: approve it again so the new one prints.
	stale: (db, jobId, row) => coverSnapshotChanged(db, jobId, row),
	// Needs no base resume, so never null.
	html: async (db, jobId, row, { draft, assetBase, now }) => {
		const stored = row.approvedAt !== null ? (row.renderSnapshot as CoverInputs | null) : null;
		return renderCoverHtml({ ...(stored ?? inputs(db, jobId, row, now)), draft, assetBase });
	},
	pdf: { label: 'cover letter', assets: () => assetFiles(['resume.css', 'cover.css']) },
});
