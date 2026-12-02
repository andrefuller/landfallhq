// Screening answers (spec M3 §10): factual answers copied from the stored standard answers, and
// written answers the AI drafts from their pasted questions, each labeled about_me or why_here.

import { z } from 'zod';
import type { RunError } from './ai.js';
import type { StandardAnswers } from './api.js';
import { type NotClaim, notClaims } from './not-claims.js';
import type { CheckIssue, VersionSummary } from './resume.js';

export type FactualAnswer = { key: keyof StandardAnswers; label: string; text: string };
export type WrittenAnswer = {
	question: string;
	kind: 'about_me' | 'why_here';
	text: string;
	factIds: number[];
};
export type AnswerSet = {
	factual: FactualAnswer[];
	written: WrittenAnswer[];
	/** Flags they marked "Not a claim, keep it" (see not-claims.ts). */
	notClaims?: NotClaim[];
};

const text = z.string().max(2000);
const question = z.string().max(1000);

/** Validates answer set content posted by the client (save, approve). reviewAnswers checks the rest. */
export const answerSet: z.ZodType<AnswerSet> = z
	.object({
		factual: z
			.array(
				z
					.object({
						key: z.enum(['workAuthorization', 'salary', 'startDate', 'relocation']),
						label: z.string().max(100),
						text,
					})
					.strict(),
			)
			.max(4),
		written: z
			.array(
				z
					.object({
						question,
						kind: z.enum(['about_me', 'why_here']),
						text,
						factIds: z.array(z.number().int()).max(20),
					})
					.strict(),
			)
			.max(20),
		notClaims: notClaims.optional(),
	})
	.strict();

export type AnswersReview = {
	/** Per written answer, in order. `fromJob`: job terms in a why_here answer, marked "From the job". */
	written: { issues: CheckIssue[]; fromJob: string[] }[];
	/** Issues not kept as "Not a claim". Factual answers are never checked. */
	blocking: number;
};

export type AnswersView = VersionSummary & { content: AnswerSet; review: AnswersReview };

export type AnswersResponse = {
	generating: boolean;
	/** The last failed run; cleared when the next one starts. */
	error: RunError | null;
	noProfile: boolean;
	/** The non-empty stored standard answers, in key order. */
	standard: FactualAnswer[];
	latest: AnswersView | null;
	/** Newest first. */
	versions: VersionSummary[];
};
