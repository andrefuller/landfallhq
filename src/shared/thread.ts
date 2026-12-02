import { z } from 'zod';
import {
	type InteractionChannel,
	type InteractionDirection,
	type InterviewKind,
	interactionChannel,
	interactionDirection,
	interviewKind,
	isoDate,
	type JobContactRole,
	type JobRow,
	jobContactRole,
	type Ws5Method,
	ws5Method,
} from './api.js';

export { DATE_FLAG } from './thread-values.js';

export const pasteThread = z
	.object({
		text: z.string().trim().min(1).max(30_000),
		contactId: z.number().int().positive().optional(),
		jobId: z.number().int().positive().optional(),
		/** Read it anyway, though the app already has this email. */
		force: z.boolean().optional(),
	})
	.strict();

/** POST /api/paste/thread answers this, with no AI read, when the text is an email the app already has. */
export type ThreadStored = { stored: { mailId: number; jobId: number; subject: string } };

export type ContactDraft = {
	name: string;
	title?: string;
	company?: string;
	email?: string;
	phone?: string;
	linkedinUrl?: string;
	bookingUrl?: string;
};
export type FieldConflict = { field: string; existing: string; incoming: string };
export type CompanyProposal = { existingId: number | null; name: string; website: string | null };
export type ThreadInteraction = {
	key: string;
	date: string;
	dateFlagged: boolean;
	/** What it was, so a DOL row can name its source; review-only (not in the apply body). */
	kind: 'message' | 'call' | 'interview';
	channel: InteractionChannel;
	direction: InteractionDirection;
	summary: string;
	/** This message is the email the app already stored; it starts unticked so it isn't logged twice. */
	alreadyLogged?: boolean;
};
/** A DOL proposal: only for something they did (H2). Linked to its interaction by key. */
export type ThreadDol = {
	interactionKey: string;
	date: string;
	dateFlagged: boolean;
	position: string;
	employer: string;
	personNameTitle: string;
	/** Blank when the thread doesn't say: they pick one before saving. */
	method: Ws5Method | '';
	contactInfo: string;
	result: string;
};
/** POST /api/paste/thread: proposals only; nothing is saved until they confirm. */
export type ThreadReview = {
	pasteDate: string;
	channel: InteractionChannel;
	direction: InteractionDirection;
	contact: {
		existingId: number | null;
		draft: ContactDraft;
		fill: (keyof ContactDraft)[];
		conflicts: FieldConflict[];
	} | null;
	employer: CompanyProposal | null;
	agency: CompanyProposal | null;
	job: {
		existingId: number | null;
		title: string;
		location: string | null;
		workMode: JobRow['workMode'];
		/** Built by code from the recruiter's claims; appended to an existing job's notes. */
		notes: string | null;
		fill: string[];
		conflicts: FieldConflict[];
	} | null;
	jobRole: JobContactRole;
	interactions: ThreadInteraction[];
	task: { title: string; dueDate: string | null } | null;
	interview: {
		kind: InterviewKind;
		date: string | null;
		time: string | null;
		people: string;
		location: string;
	} | null;
	rejection: boolean;
	dol: ThreadDol[];
	/** Paste anyway of a stored email: its subject, for the "part of this is already in the app" line. */
	storedSubject?: string;
	/**
	 * No job title in the message and several jobs at the employer: theirs to pick from. (With
	 * only one, that job is `job`.)
	 */
	jobChoices?: JobChoice[];
	/** An email waiting in Unmatched that the paste contains: saving it on a job attaches it. */
	unmatched?: { mailId: number; subject: string };
};

export type JobChoice = { id: number; title: string; status: string };

const opt = (max: number) => z.string().trim().max(max).optional();
const contactFields = {
	name: z.string().trim().min(1).max(200),
	title: opt(200),
	company: opt(200),
	email: opt(320),
	phone: opt(100),
	linkedinUrl: opt(2000),
	bookingUrl: opt(2000),
};
const companyPick = z
	.object({
		id: z.number().int().positive().nullable(),
		name: z.string().trim().min(1).max(200),
		website: z
			.string()
			.url()
			.max(2000)
			.regex(/^https?:\/\//i)
			.optional(),
	})
	.strict();
const workMode = z.enum(['remote', 'hybrid', 'onsite']).optional();
const ws5Text = z.string().trim().max(500);

/** POST /api/paste/thread/apply: only what they ticked; an omitted key means unticked. */
export const threadApply = z
	.object({
		contact: z
			.union([
				z
					.object({
						id: z.number().int().positive(),
						set: z.object(contactFields).partial().strict(),
					})
					.strict(),
				z.object({ id: z.null(), create: z.object(contactFields).strict() }).strict(),
			])
			.optional(),
		employer: companyPick.optional(),
		agency: companyPick.optional(),
		job: z
			.union([
				z
					.object({
						id: z.number().int().positive(),
						appendNotes: z.string().trim().max(10_000).optional(),
						set: z
							.object({ title: z.string().trim().min(1).max(200), location: opt(500), workMode })
							.partial()
							.strict(),
					})
					.strict(),
				z
					.object({
						id: z.null(),
						create: z
							.object({
								title: z.string().trim().min(1).max(200),
								location: opt(500),
								workMode,
								notes: z.string().trim().max(10_000).optional(),
							})
							.strict(),
					})
					.strict(),
			])
			.optional(),
		jobRole: jobContactRole.optional(),
		/** The Unmatched email this paste contains: attached to the job it's saved on. */
		unmatchedMailId: z.number().int().positive().optional(),
		interactions: z
			.array(
				z
					.object({
						key: z.string().min(1).max(20),
						date: isoDate,
						channel: interactionChannel,
						direction: interactionDirection,
						summary: z.string().trim().min(1).max(5000),
					})
					.strict(),
			)
			.max(100),
		task: z
			.object({ title: z.string().trim().min(1).max(500), dueDate: isoDate.nullable() })
			.strict()
			.optional(),
		interview: z
			.object({
				kind: interviewKind,
				date: isoDate,
				time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
				durationMin: z.number().int().min(15).max(480).optional(),
				people: opt(500),
				location: opt(500),
			})
			.strict()
			.optional(),
		rejection: z.literal(true).optional(),
		dol: z
			.array(
				z
					.object({
						interactionKey: z.string().min(1).max(20),
						date: isoDate,
						position: ws5Text,
						employer: z.string().trim().min(1).max(500),
						personNameTitle: ws5Text,
						method: ws5Method,
						contactInfo: ws5Text,
						result: ws5Text,
					})
					.strict(),
			)
			.max(100),
	})
	.strict();
export type ThreadApply = z.input<typeof threadApply>;

export type ThreadApplied = {
	contactId: number | null;
	jobId: number | null;
	created: { interactions: number; dol: number; task: boolean; interview: boolean };
};
