// Screening answers (spec M3 §10): the AI drafts written answers to their pasted questions, code
// reviews them. Factual answers are copied from the stored standard answers and never checked.
// An about_me answer is checked against the facts it cites (checkText); a why_here answer need not
// cite and may name the job's terms (checkFree with the job's text), which are listed in fromJob.

import { z } from 'zod';
import type { AiError } from '../../shared/ai.js';
import type { AnswerSet, AnswersReview, AnswersView, FactualAnswer } from '../../shared/answers.js';
import { STANDARD_ANSWER_LABELS, type StandardAnswers } from '../../shared/api.js';
import { unkept } from '../../shared/not-claims.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import type { Db } from '../db/client.js';
import type { Deps } from '../http/context.js';
import { jobStamp } from '../jobs/repo.js';
import { factsForPrompt, listFacts } from '../profile/repo.js';
import { promptName, readSettings } from '../settings.js';
import { type CheckContext, checkContext, checkFree, checkText } from '../tailor/check.js';
import { saveVersion, type VersionRow, versionSummary } from '../tailor/versions.js';
import { type JobForDocs, jobFor, jobPromptParts, jobText } from './job-text.js';
import { STOCK_PHRASES, stock } from './stock-phrases.js';

export const answersPlan = z.object({
	answers: z.array(
		z.object({
			question: z.string(),
			kind: z.enum(['about_me', 'why_here']),
			text: z.string(),
			factIds: z.array(z.number()),
		}),
	),
});
export type AnswersPlan = z.infer<typeof answersPlan>;

export function answersSystem(name: string): string {
	return `You draft ${name}'s answers to a job application's screening questions. ${UNTRUSTED_RULE}
- Answer each question in a few plain sentences.
- Label each answer about_me or why_here. about_me: about ${name}'s experience; cite in factIds the ids (in brackets) of the facts used, and claim nothing they don't say: no skill, technology, number, name or claim that is not in a cited fact. why_here: about the company or role, drawn from the job and company details.
- Never answer questions about work authorization, salary, start date or relocation; leave those out.
Write in a plain, direct voice. Never use these phrases: ${STOCK_PHRASES.map((p) => `"${p}"`).join(', ')}.`;
}

const MAX_TEXT = 2000;
const MAX_QUESTION = 1000;
const MAX_WRITTEN = 20;

export function answersPrompt(facts: string, job: JobForDocs, questions: string): string {
	return [
		`Profile facts (cite these ids):\n${facts}`,
		...jobPromptParts(job),
		`Questions:\n${untrusted('questions', questions)}`,
	].join('\n\n');
}

/** The stored standard answers that aren't empty, in key order, with their labels. */
export function standardFrom(answers: StandardAnswers): FactualAnswer[] {
	return (Object.keys(STANDARD_ANSWER_LABELS) as (keyof StandardAnswers)[])
		.filter((key) => answers[key].trim() !== '')
		.map((key) => ({ key, label: STANDARD_ANSWER_LABELS[key], text: answers[key] }));
}

/**
 * A question on one of the four factual topics (work authorization, salary, start date,
 * relocation). Its answer comes only from their standard answers, never the AI, whatever the AI
 * labeled it. Broad on purpose: a false positive only drops an AI answer they can write by hand.
 * Word-bounded so "start-up" or "start a project" is not a start date.
 */
const FACTUAL_QUESTION = new RegExp(
	[
		'authori[sz]\\w*',
		'eligib\\w*',
		'legally',
		'right to work',
		'visas?',
		'sponsor\\w*',
		'salar(?:y|ies)',
		'compensation',
		'pay',
		'start[- ]date',
		'when (?:can|could|would) you (?:start|begin)(?!\\s+(?:a|an|the|on|working on)\\b)',
		'notice',
		'relocat\\w*',
		'willing to (?:move|relocate)',
		'availability',
		'available to (?:start|begin|join)',
		'begin employment',
		'how soon',
		'(?:hourly|day|daily) rates?',
		'rates? expectations?',
		'wages?',
		'citizen\\w*',
		'green card',
		'permanent resident\\w*',
		'work permit',
	]
		.map((p) => `\\b(?:${p})\\b`)
		.join('|'),
	'i',
);

/**
 * The plan as content: standard answers as stored, written answers trimmed and capped, and any
 * AI answer to a factual question dropped.
 */
export function applyAnswersPlan(plan: AnswersPlan, standard: FactualAnswer[]): AnswerSet {
	return {
		factual: standard.map((f) => ({ ...f })),
		written: plan.answers
			.map((a) => ({
				question: a.question.trim().slice(0, MAX_QUESTION),
				kind: a.kind,
				text: a.text.trim().slice(0, MAX_TEXT),
				factIds: a.factIds.filter((id) => Number.isInteger(id)).slice(0, 20),
			}))
			.filter((a) => a.text !== '' && !FACTUAL_QUESTION.test(a.question))
			.slice(0, MAX_WRITTEN),
	};
}

/** The H1 review of the written answers. Only why_here answers get the job's text. */
export function reviewAnswers(content: AnswerSet, ctx: CheckContext, text: string): AnswersReview {
	const written = content.written.map((a) => {
		const checked =
			a.kind === 'about_me'
				? { issues: checkText(a.text, a.factIds, ctx), fromJob: [] }
				: checkFree(a.text, ctx, { jobText: text });
		return { issues: [...checked.issues, ...stock(a.text)], fromJob: checked.fromJob };
	});
	const blocking = written.reduce(
		(n, w, i) => n + unkept(w.issues, content.written[i]?.text ?? '', content.notClaims).length,
		0,
	);
	return { written, blocking };
}

/** The review of `content` on the current facts and the job's current text. */
export function reviewAnswersNow(
	db: Db,
	jobId: number,
	content: AnswerSet,
	now: number,
	facts = listFacts(db),
) {
	const job = jobFor(db, jobId);
	return reviewAnswers(content, checkContext(facts, new Date(now)), job ? jobText(job) : '');
}

export function answersView(db: Db, row: VersionRow, jobId: number, now: number): AnswersView {
	const content = row.content as AnswerSet;
	return {
		...versionSummary(row, 'answers'),
		content,
		review: reviewAnswersNow(db, jobId, content, now),
	};
}

/** Drafts written answers to `questions` and saves them, with the standard answers, as an `ai` version. */
/** `stamp`: the job's `jobStamp` when the draft was asked for; the result saves only to that job. */
export async function draftAnswers(
	deps: Deps,
	jobId: number,
	questions: string,
	stamp: string | null,
): Promise<AiError | null> {
	const { db } = deps;
	const found = jobFor(db, jobId);
	if (!found || jobStamp(db, jobId) !== stamp) return null;
	const result = await runAi(deps, 'screening_answers', {
		system: answersSystem(promptName(db)),
		prompt: answersPrompt(factsForPrompt(db), found, questions),
		schema: answersPlan,
	});
	if (!result.ok) return result.error;
	// The job may have been deleted (and its id reused) while the AI was working.
	if (jobStamp(db, jobId) !== stamp) return null;
	const settings = readSettings(db);
	const content = applyAnswersPlan(result.data, standardFrom(settings.answers));
	const { provider, model } = settings.ai.tasks.screening_answers;
	saveVersion(db, jobId, 'answers', content, 'ai', {
		now: deps.now?.() ?? Date.now(),
		provider,
		model,
	});
	return null;
}
