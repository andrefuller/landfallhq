// The cover letter (spec M3 §9): the AI drafts it, code reviews it. The opening and close need
// not cite (checkFree, with the job's text); each proof point is checked against the facts it
// cites (checkText).
// Stock phrases block like any other issue.

import { z } from 'zod';
import type { AiError } from '../../shared/ai.js';
import type { FactRow } from '../../shared/api.js';
import type { CoverLetter, CoverReview, CoverView } from '../../shared/cover.js';
import { unkept } from '../../shared/not-claims.js';
import { UNTRUSTED_RULE } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import type { Db } from '../db/client.js';
import type { Deps } from '../http/context.js';
import { jobStamp } from '../jobs/repo.js';
import { factsForPrompt, listFacts } from '../profile/repo.js';
import { promptName, readSettings } from '../settings.js';
import { type CheckContext, checkContext, checkFree, checkText } from '../tailor/check.js';
import { latestVersion, saveVersion, type VersionRow, versionSummary } from '../tailor/versions.js';
import { accentFor, type JobForDocs, jobFor, jobPromptParts, jobText } from './job-text.js';
import { redraftParts } from './redraft.js';
import { STOCK_PHRASES, stock, stockPhrases } from './stock-phrases.js';

export const coverPlan = z.object({
	opening: z.string(),
	proofs: z.array(z.object({ text: z.string(), factIds: z.array(z.number()) })),
	close: z.string(),
});
export type CoverPlan = z.infer<typeof coverPlan>;

export function coverSystem(name: string): string {
	return `You draft ${name}'s cover letter for a job posting. ${UNTRUSTED_RULE}
It is a letter ${name} sends when applying, written in the first person as ${name}, to the company's hiring team. The greeting and sign-off are added for you; write only the body.
Three paragraphs, about 250 words in all:
- opening: two or three sentences. Say which role ${name} is applying for and what about this role or company draws them to it, drawn from the job and company details. Don't summarize or restate the posting, and make no claims about ${name}'s experience here; those belong in the proofs.
- proofs: one or two proof points from ${name}'s facts. Each cites in factIds the ids (in brackets) of the facts it draws on, and claims nothing they don't say: no skill, technology, number, name or claim that is not in a cited fact.
- close: one or two sentences asking for a conversation and thanking them.
Write in a plain, direct voice. Never use these phrases: ${STOCK_PHRASES.map((p) => `"${p}"`).join(', ')}.`;
}

const MAX_TEXT = 2000;

/** A cover letter as plain text for a redraft prompt, with each proof's fact ids. */
export function coverAsText(c: CoverLetter): string {
	return [
		`opening: ${c.opening}`,
		...c.proofs.map((p) => `proof [${p.factIds.join(', ')}]: ${p.text}`),
		`close: ${c.close}`,
	].join('\n');
}

/** `redraft`: their instructions and the current draft to revise (see redraftParts). */
export function coverPrompt(
	facts: string,
	job: JobForDocs,
	retry?: string[],
	redraft: string[] = [],
): string {
	const parts = [`Profile facts (cite these ids):\n${facts}`, ...jobPromptParts(job), ...redraft];
	if (retry?.length)
		parts.push(
			`Your last draft used these stock phrases: ${retry.map((p) => `"${p}"`).join(', ')}. Write it again without them.`,
		);
	return parts.join('\n\n');
}

/** The plan as content: trimmed, capped, at most two non-empty proofs, integer ids only. */
export function applyCoverPlan(plan: CoverPlan): CoverLetter {
	const clip = (s: string) => s.trim().slice(0, MAX_TEXT);
	return {
		opening: clip(plan.opening),
		proofs: plan.proofs
			.map((p) => ({
				text: clip(p.text),
				factIds: p.factIds.filter((id) => Number.isInteger(id)).slice(0, 20),
			}))
			.filter((p) => p.text !== '')
			.slice(0, 2),
		close: clip(plan.close),
	};
}

const citedText = (f: FactRow) =>
	f.kind === 'role' ? [f.title, f.company].filter(Boolean).join(', ') : (f.text ?? '');

/**
 * The H1 review. The opening and close get the job's text, so its names, terms and numbers are
 * listed "From the job"; proof points never do: they speak for them and must cite their facts.
 */
export function reviewCover(content: CoverLetter, ctx: CheckContext, text: string): CoverReview {
	const opening = checkFree(content.opening, ctx, { jobText: text });
	const close = checkFree(content.close, ctx, { jobText: text });
	const review: Omit<CoverReview, 'blocking'> = {
		opening: {
			text: content.opening,
			issues: [...opening.issues, ...stock(content.opening)],
			fromJob: opening.fromJob,
		},
		proofs: content.proofs.map((p) => ({
			text: p.text,
			factIds: p.factIds,
			issues: [...checkText(p.text, p.factIds, ctx), ...stock(p.text)],
			cited: p.factIds.flatMap((id) => {
				const f = ctx.facts.get(id);
				return f ? [{ factId: id, text: citedText(f) }] : [];
			}),
		})),
		close: {
			text: content.close,
			issues: [...close.issues, ...stock(content.close)],
			fromJob: close.fromJob,
		},
		words: [content.opening, ...content.proofs.map((p) => p.text), content.close]
			.flatMap((t) => t.split(/\s+/))
			.filter(Boolean).length,
	};
	const kept = content.notClaims;
	const blocking =
		unkept(review.opening.issues, content.opening, kept).length +
		review.proofs.reduce((n, p) => n + unkept(p.issues, p.text, kept).length, 0) +
		unkept(review.close.issues, content.close, kept).length;
	return { ...review, blocking };
}

/** The review of `content` on the current facts and the job's current text. */
export function reviewCoverNow(
	db: Db,
	jobId: number,
	content: CoverLetter,
	now: number,
	facts = listFacts(db),
) {
	const job = jobFor(db, jobId);
	return reviewCover(content, checkContext(facts, new Date(now)), job ? jobText(job) : '');
}

/**
 * Approved under a name you've since changed (an accent added, say), or a document color since
 * switched or changed: its snapshot would keep printing the old one, so it needs approving again.
 * Other contact edits don't count.
 */
export function coverSnapshotChanged(db: Db, jobId: number, row: VersionRow): boolean {
	const snap = row.approvedAt === null ? null : (row.renderSnapshot as CoverSnapshot | null);
	if (!snap?.contact) return false;
	return (
		(snap.contact.name ?? '').trim() !== readSettings(db).contact.name.trim() ||
		(snap.accent ?? null) !== (accentFor(db, jobId) ?? null)
	);
}
type CoverSnapshot = { contact?: { name?: string }; accent?: string };

export function coverView(db: Db, row: VersionRow, jobId: number, now: number): CoverView {
	const content = row.content as CoverLetter;
	return {
		...versionSummary(row, 'cover_letter'),
		content,
		review: reviewCoverNow(db, jobId, content, now),
		pdfSource: row.pdfSource,
		profileChanged: coverSnapshotChanged(db, jobId, row),
	};
}

const phrasesIn = (c: CoverLetter) => [
	...new Set([c.opening, ...c.proofs.map((p) => p.text), c.close].flatMap(stockPhrases)),
];

/**
 * Drafts a cover letter and saves it as an `ai` version. A draft with stock phrases is redrafted
 * once; the second draft is saved even if they remain (its review flags them).
 * `stamp`: the job's `jobStamp` when the draft was asked for; the result saves only to that job.
 * `instructions`: what they want changed; the latest draft is sent with them to revise.
 */
export async function draftCover(
	deps: Deps,
	jobId: number,
	stamp: string | null,
	instructions?: string,
): Promise<AiError | null> {
	const { db } = deps;
	const found = jobFor(db, jobId);
	if (!found || jobStamp(db, jobId) !== stamp) return null;
	const facts = factsForPrompt(db);
	const current = latestVersion(db, jobId, 'cover_letter');
	const redraft = redraftParts(
		instructions,
		current ? coverAsText(current.content as CoverLetter) : null,
	);
	const run = (retry?: string[]) =>
		runAi(deps, 'cover_letter', {
			system: coverSystem(promptName(db)),
			prompt: coverPrompt(facts, found, retry, redraft),
			schema: coverPlan,
		});
	const first = await run();
	if (!first.ok) return first.error;
	let content = applyCoverPlan(first.data);
	const phrases = phrasesIn(content);
	if (phrases.length > 0) {
		const second = await run(phrases);
		// A failed redraft keeps the first draft, flagged.
		if (second.ok) content = applyCoverPlan(second.data);
	}
	// The job may have been deleted (and its id reused) while the AI was working.
	if (jobStamp(db, jobId) !== stamp) return null;
	const { provider, model } = readSettings(db).ai.tasks.cover_letter;
	saveVersion(db, jobId, 'cover_letter', content, 'ai', {
		now: deps.now?.() ?? Date.now(),
		provider,
		model,
	});
	return null;
}
