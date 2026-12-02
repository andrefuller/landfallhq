// The cover letter (spec M3 §9): an opening about the company and role, up to two proof points
// that cite their facts, and a brief close.

import { z } from 'zod';
import type { RunError } from './ai.js';
import { type NotClaim, notClaims } from './not-claims.js';
import type { CheckIssue, DocColor, VersionSummary } from './resume.js';

export type CoverProof = { text: string; factIds: number[] };
export type CoverLetter = {
	opening: string;
	proofs: CoverProof[];
	close: string;
	/** Flags they marked "Not a claim, keep it" (see not-claims.ts). */
	notClaims?: NotClaim[];
};

const text = z.string().max(2000);

/** Validates cover letter content posted by the client (save, approve). reviewCover checks the rest. */
export const coverLetter: z.ZodType<CoverLetter> = z
	.object({
		opening: text,
		proofs: z.array(z.object({ text, factIds: z.array(z.number().int()).max(20) }).strict()).max(2),
		close: text,
		notClaims: notClaims.optional(),
	})
	.strict();

export type CoverReview = {
	/** `fromJob`: terms their profile doesn't support that the job names, marked "From the job". */
	opening: { text: string; issues: CheckIssue[]; fromJob: string[] };
	proofs: {
		text: string;
		factIds: number[];
		issues: CheckIssue[];
		cited: { factId: number; text: string }[];
	}[];
	close: { text: string; issues: CheckIssue[]; fromJob: string[] };
	/** Shown as a count; about 250 is the aim, with no hard limit. */
	words: number;
	/** Issues not kept as "Not a claim". */
	blocking: number;
};

export type CoverView = VersionSummary & {
	content: CoverLetter;
	review: CoverReview;
	pdfSource: 'gotenberg' | 'upload' | null;
	/** Approved under a name since changed: treated as blocked; "Approve again" makes a fresh version. */
	profileChanged: boolean;
};

export type CoverResponse = {
	generating: boolean;
	/** The last failed run; cleared when the next one starts. */
	error: RunError | null;
	noProfile: boolean;
	latest: CoverView | null;
	/** Newest first. */
	versions: VersionSummary[];
	docColor: DocColor;
};
