import { z } from 'zod';
import type { InterviewKind } from './api.js';

/** A pasted bio: appended to a contact's notes, or a new contact linked to the job as interviewer. */
export const bioInput = z.union([
	z
		.object({ contactId: z.number().int().positive(), bio: z.string().trim().min(1).max(5000) })
		.strict(),
	z
		.object({ name: z.string().trim().min(1).max(200), bio: z.string().trim().min(1).max(5000) })
		.strict(),
]);

/** The interview prep brief. Every claim about the applicant cites profile_fact ids (H1). */
export type BriefPerson = {
	name: string;
	contactId: number | null;
	known: boolean;
	summary: string;
};
export type BriefMatch = {
	requirement: string;
	result: 'met' | 'partial' | 'gap';
	factIds: number[];
	note: string;
	/** The AI claimed met or partial without a valid citation, so code made it a gap. */
	downgraded: boolean;
};
export type BriefQuestion = { question: string; story: string | null; factIds: number[] };
export type BriefContent = {
	summary: string;
	people: BriefPerson[];
	roleNeeds: string[];
	matches: BriefMatch[];
	questions: BriefQuestion[];
	askThem: string[];
};
/**
 * What `interview_brief.content` holds: the checked brief plus what re-checking its summary on read
 * needs. `claim` is kept only while it cites valid facts; `focus` never describes the applicant.
 */
export type StoredBrief = BriefContent & {
	focus: string;
	claim: { text: string; factIds: number[] } | null;
};
export type BriefHeader = {
	company: string;
	logoUrl: string | null;
	jobTitle: string;
	round: number;
	kind: InterviewKind;
	startsAt: string;
	location: string | null;
	timeZone: string;
};
export type BriefResponse = {
	header: BriefHeader;
	/** `modelName` is the provider's name for the model when its model list gives one, else the id. */
	brief: (BriefContent & { createdAt: number; model: string; modelName: string }) | null;
	stale: boolean;
	generating: boolean;
	/** When the generation now running started (server time), or null when none is. */
	startedAt: number | null;
	noProfile: boolean;
	/** A short label for every fact id the brief cites. */
	facts: Record<number, string>;
};
