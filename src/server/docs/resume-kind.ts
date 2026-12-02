// The tailored resume (M3a) as a document kind.

import { type Resume, type TailoredResume, tailoredResume } from '../../shared/resume.js';
import { assetFiles, renderResumeHtml } from '../tailor/render.js';
import { liveResume, profileChanged, reviewNow, toView } from '../tailor/versions.js';
import { registerKind } from './kinds.js';

registerKind('resume', {
	content: tailoredResume,
	view: (db, row, jobId, now) => toView(db, jobId, row, now),
	blocking: (db, _jobId, content, now, facts) => {
		const review = reviewNow(db, content as TailoredResume, now, facts);
		return { blocking: review.blocking, review };
	},
	// With no base resume there is nothing to print.
	snapshot: (db, jobId, row) => liveResume(db, jobId, row),
	stale: (db, jobId, row) => profileChanged(db, jobId, row),
	html: async (db, jobId, row, { draft, assetBase }) => {
		const stored = row.approvedAt !== null ? (row.renderSnapshot as Resume | null) : null;
		const resume = stored ?? liveResume(db, jobId, row);
		return resume ? renderResumeHtml(resume, { draft, assetBase }) : null;
	},
	pdf: { label: 'resume', assets: () => assetFiles(['resume.css']) },
});
