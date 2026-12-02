// Resume document types. Projects are an optional section: tailoring picks them per job.

import { z } from 'zod';
import type { RunError } from './ai.js';
import { type NotClaim, notClaims } from './not-claims.js';

export interface ResumeIdentity {
	name: string;
	title: string;
	location: string;
	email: string;
	phone?: string;
	website: string;
	websiteUrl: string;
	linkedin: string;
	linkedinUrl: string;
	github?: string;
	githubUrl?: string;
}

export interface ResumeRole {
	title: string;
	period: string;
	bullets: string[];
}

export interface ResumeCompany {
	company: string;
	location: string;
	positioning?: string;
	roles: ResumeRole[];
}

export interface ResumeSkillGroup {
	label: string;
	skills: string[];
}

export interface ResumeEducation {
	institution: string;
	degree: string;
	location?: string;
	period?: string;
}

export interface ResumeProject {
	name: string;
	description: string;
}

export interface Resume {
	identity: ResumeIdentity;
	summary: string;
	experience: ResumeCompany[];
	skills: ResumeSkillGroup[];
	education: ResumeEducation[];
	/** Left out when there are none, so resumes from before projects compare equal. */
	projects?: ResumeProject[];
	/** The company's document color, already made readable (readableAccent); set only when the job's switch is on. */
	accent?: string;
}

export type BaseBullet = { factId: number; text: string };
export type BaseRole = {
	factId: number;
	company: string;
	title: string;
	period: string;
	bullets: BaseBullet[];
	/** Printed only when tailoring (or they) choose it for a job. */
	optional: boolean;
};
export type BaseResume = {
	identity: ResumeIdentity;
	headline: { factId: number; text: string } | null;
	headlineOptions: string[];
	summary: { factId: number; text: string } | null;
	roles: BaseRole[];
	companies: Record<string, { location: string; positioning: string | null }>;
	skillGroups: { label: string; skills: { factId: number; text: string }[] }[];
	education: {
		factId: number;
		institution: string;
		degree: string;
		location: string | null;
		period: string | null;
	}[];
	/** Every profile project; `base` ones show on the base resume and on versions from before projects. */
	projects: { factId: number; name: string; text: string; base: boolean }[];
	candidates: (BaseBullet & {
		roleFactId: number;
		source: 'linkedin_export' | 'manual' | 'resume_pdf';
	})[];
};

export type TailoredBullet = {
	factId: number;
	text: string;
	replaces: number | null;
	swap: 'pending' | 'accepted' | 'rejected' | null;
};
export type TailoredResume = {
	/** Flags they marked "Not a claim, keep it" (see not-claims.ts). */
	notClaims?: NotClaim[];
	headline: string;
	summary: { text: string; factIds: number[] } | null;
	roles: { roleFactId: number; bullets: TailoredBullet[] }[];
	skillGroups: { label: string; skillIds: number[] }[];
	/**
	 * The projects shown, in order, each citing its own project fact. Absent on versions from
	 * before projects: those show the base projects.
	 */
	projects?: TailoredProject[];
	/**
	 * Base roles left off this resume. Absent (versions from before this, and the base resume):
	 * the "only when relevant" roles.
	 */
	omittedRoles?: number[];
};
export type TailoredProject = { factId: number; text: string };

export type ReviewState = 'kept' | 'moved' | 'reworded' | 'swap_in' | 'dropped';
export type ReviewBullet = {
	path: string;
	factId: number;
	text: string;
	baseText: string | null;
	basePos: number | null;
	pos: number | null;
	states: ReviewState[];
	swap: TailoredBullet['swap'];
	replacesText: string | null;
	source: 'resume_pdf' | 'linkedin_export' | 'manual';
	issues: CheckIssue[];
};
export type ResumeReview = {
	headline: { text: string; allowed: boolean };
	summary: { text: string; baseText: string | null; issues: CheckIssue[] } | null;
	/** Every base role in base order; dropped bullets are included with `pos` null. */
	roles: {
		roleFactId: number;
		company: string;
		title: string;
		period: string;
		bullets: ReviewBullet[];
		/** "Only when relevant" on the profile. */
		optional: boolean;
		/** On this resume; a role left off counts no issues. */
		shown: boolean;
	}[];
	skillGroups: { label: string; skills: { factId: number; text: string; dropped: boolean }[] }[];
	/** Every profile project: those shown first, in order, then the rest (`included` false). */
	projects: ReviewProject[];
	/** Issues, plus pending swaps, plus a disallowed headline. */
	blocking: number;
};

export type ReviewProject = {
	factId: number;
	name: string;
	text: string;
	baseText: string;
	included: boolean;
	issues: CheckIssue[];
};

/** Why the H1 term check blocked a piece of tailored text. */
export type CheckIssue =
	| { kind: 'uncited' }
	| { kind: 'unknown_term'; term: string } // bundled term not in profile, or capitalized name not in cited facts
	| { kind: 'unknown_number'; term: string }
	| { kind: 'bad_span'; term: string; months: number } // months: the time in the roles it was measured against
	| { kind: 'stock_phrase'; term: string }; // a cliché from STOCK_PHRASES (cover letter, answers)

const factId = z.number().int();
const text = z.string().max(2000);

/** Validates tailored content posted by the client (save, approve). buildReview checks the rest. */
export const tailoredResume: z.ZodType<TailoredResume> = z
	.object({
		headline: text,
		summary: z
			.object({ text, factIds: z.array(factId).max(200) })
			.strict()
			.nullable(),
		roles: z
			.array(
				z
					.object({
						roleFactId: factId,
						bullets: z
							.array(
								z
									.object({
										factId,
										text,
										replaces: factId.nullable(),
										swap: z.enum(['pending', 'accepted', 'rejected']).nullable(),
									})
									.strict(),
							)
							.max(200),
					})
					.strict(),
			)
			.max(100),
		skillGroups: z
			.array(z.object({ label: text, skillIds: z.array(factId).max(200) }).strict())
			.max(100),
		projects: z.array(z.object({ factId, text }).strict()).max(50).optional(),
		omittedRoles: z.array(factId).max(100).optional(),
		notClaims: notClaims.optional(),
	})
	.strict();

/** The kinds of tailored document, each with its own numbered versions. */
export type DocKind = 'resume' | 'cover_letter' | 'answers';

export type VersionSummary = {
	id: number;
	kind: DocKind;
	n: number;
	cause: 'ai' | 'edit' | 'restore';
	restoredFrom: number | null;
	createdAt: number;
	approvedAt: number | null;
	hasPdf: boolean;
};
/** What the review sheet needs from the base resume: the headline choices and the summary to restore. */
export type BaseChoices = {
	headlineOptions: string[];
	baseSummary: { factId: number; text: string } | null;
};
export type VersionView = VersionSummary &
	BaseChoices & {
		content: TailoredResume;
		review: ResumeReview;
		pdfSource: 'gotenberg' | 'upload' | null;
		/**
		 * Approved, but what it was approved showing (its snapshot) no longer matches the profile:
		 * a role, bullet, skill or education entry changed or is gone. Treated as blocked; "Approve
		 * again" makes a fresh version.
		 */
		profileChanged: boolean;
	};
export type TailorResponse = BaseChoices & {
	generating: boolean;
	/** The last failed run; cleared when the next one starts. */
	error: RunError | null;
	noBase: boolean;
	latest: VersionView | null;
	/** Newest first. */
	versions: VersionSummary[];
	docColor: DocColor;
};

/** The job's company color for Tailor's switch: `color` is the company's docColor, `on` the job's switch. */
export type DocColor = { company: string; color: string | null; on: boolean };
