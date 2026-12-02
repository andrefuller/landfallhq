// The answer set as a document kind: a print page, no PDF. Every read and approval reviews it on
// current facts.

import { type AnswerSet, answerSet } from '../../shared/answers.js';
import type { Db } from '../db/client.js';
import { renderAnswersHtml } from '../tailor/render.js';
import type { VersionRow } from '../tailor/versions.js';
import { answersView, reviewAnswersNow } from './answers.js';
import { jobFor } from './job-text.js';
import { registerKind } from './kinds.js';

type AnswersInputs = { title: string; company: string; items: { label: string; text: string }[] };

/** The answers as they render from the live job: factual first, then written. */
function inputs(db: Db, jobId: number, row: VersionRow): AnswersInputs {
	const job = jobFor(db, jobId);
	const c = row.content as AnswerSet;
	return {
		title: job?.title ?? '',
		company: job?.company ?? '',
		items: [
			...c.factual.map((f) => ({ label: f.label, text: f.text })),
			...c.written.map((w) => ({ label: w.question, text: w.text })),
		],
	};
}

registerKind('answers', {
	content: answerSet,
	view: answersView,
	blocking: (db, jobId, content, now, facts) => {
		const review = reviewAnswersNow(db, jobId, content as AnswerSet, now, facts);
		return { blocking: review.blocking, review };
	},
	snapshot: (db, jobId, row) => inputs(db, jobId, row),
	html: async (db, jobId, row, { draft, assetBase }) => {
		const stored = row.approvedAt !== null ? (row.renderSnapshot as AnswersInputs | null) : null;
		return renderAnswersHtml({ ...(stored ?? inputs(db, jobId, row)), draft, assetBase });
	},
	pdf: null,
});
