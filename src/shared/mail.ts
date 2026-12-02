import { z } from 'zod';
import { type JobContactRole, jobContactRole } from './api.js';
import { type AUTO_KINDS, LOOKBACK_DAYS } from './mail-values.js';

export { AUTO_KINDS, LOOKBACK_DAYS, timeOf } from './mail-values.js';

/** Company replies (spec §7): what the mail check proposes, and how far a mail run has got. */

export const SIGNALS = [
	'interview',
	'assessment',
	'rejection',
	'offer',
	'request',
	'none',
] as const;
export type Signal = (typeof SIGNALS)[number];

/** Why the code prefilter skipped a message before any AI saw it. */
export const SKIP_REASONS = [
	'promotions',
	'social',
	'alert_sender',
	'own_address',
	'no_reply',
	'newsletter',
	'calendar_notice',
	'no_job_words',
	'unknown_sender',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export const PROPOSAL_KINDS = [
	'status',
	'interview',
	'task',
	'contact',
	'link_round',
	'fill_contact',
	'person_round',
	'prep',
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export const PROPOSAL_STATES = ['open', 'confirmed', 'dismissed', 'applied', 'undone'] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];

/** Payloads as stored, by kind. */
export type StatusPayload = {
	statusRole: 'rejected' | 'offer' | 'applied';
	/** The job's status when proposed (absent on older rows); confirm is a conflict once it moved. */
	fromStatusId?: number;
	/** Applied only: the day the application was confirmed (YYYY-MM-DD), logged as its date. */
	date?: string;
};
export type InterviewPayload = { startsAt?: string; kind: 'phone_screen' | 'other' };
/** `dueDate` is an ISO date or a date-time with offset. */
export type TaskPayload = { title: string; dueDate?: string };
export type ContactPayload = {
	name: string;
	email: string;
	existingContactId?: number;
	title?: string;
	role?: JobContactRole;
};
export type LinkRoundPayload = {
	interviewId: number;
	round: number | null;
	startsAt: string | null;
};
export type FillContactPayload = {
	contactId: number;
	name: string;
	fields: { email?: string; phone?: string; title?: string };
};
export type PersonRoundPayload = {
	contactId: number;
	name: string;
	interviewId: number;
	addToJob: boolean;
};
export type PrepPayload = { interviewId: number | null; tips: string[] };
export type PayloadOf = {
	status: StatusPayload;
	interview: InterviewPayload;
	task: TaskPayload;
	contact: ContactPayload;
	link_round: LinkRoundPayload;
	fill_contact: FillContactPayload;
	person_round: PersonRoundPayload;
	prep: PrepPayload;
};

export type AutoKind = (typeof AUTO_KINDS)[number];
/** Low-risk kinds that always apply on their own, and kinds that always wait for them. */
export const ALWAYS_AUTO = ['link_round', 'fill_contact', 'person_round'] as const;
export const NEVER_AUTO = ['status'] as const;

/** The source email a proposal or an unmatched reply cites. Never its body beyond the summary. */
export type MailRef = {
	id: number;
	gmailId: string;
	threadId: string;
	fromName: string;
	fromEmail: string;
	subject: string;
	date: number;
	summary: string | null;
};

export type ProposalItem = {
	[K in ProposalKind]: {
		id: number;
		kind: K;
		payload: PayloadOf[K];
		state: ProposalState;
		jobId: number;
		job: { title: string; company: string };
		mail: MailRef;
		createdAt: number;
		/** When it was applied, confirmed or dismissed; null while open. */
		decidedAt: number | null;
	};
}[ProposalKind];

export const proposalsQuery = z.object({
	state: z.enum(PROPOSAL_STATES).default('open'),
	jobId: z.coerce.number().int().positive().optional(),
});

/** An interview proposal without a usable time takes one on confirm. */
export const proposalConfirm = z
	.object({ startsAt: z.string().datetime({ offset: true }).optional() })
	.strict();

/** What they can change on an item before confirming it: never an id it points at (spec §5). */
const dateTime = z.string().datetime({ offset: true });

const noEdits = z.object({}).strict();
export const editablePayload = {
	task: z
		.object({
			title: z.string().trim().min(1).max(200),
			/** null clears it. */
			dueDate: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), dateTime]).nullable(),
		})
		.partial()
		.strict(),
	prep: z
		.object({ tips: z.array(z.string().trim().min(1).max(300)).min(1).max(20) })
		.partial()
		.strict(),
	contact: z
		.object({
			name: z.string().trim().min(1).max(200),
			title: z.string().trim().max(200),
			role: jobContactRole,
		})
		.partial()
		.strict(),
	interview: z
		.object({ startsAt: dateTime, kind: z.enum(['phone_screen', 'other']) })
		.partial()
		.strict(),
	status: noEdits,
	link_round: noEdits,
	fill_contact: noEdits,
	person_round: noEdits,
} satisfies Record<ProposalKind, z.ZodType>;

/** Confirm on a card: the ticked items, each with the fields they edited. */
export const cardConfirm = z
	.object({
		items: z
			.array(
				z
					.object({
						id: z.number().int().positive(),
						payload: z.record(z.string(), z.unknown()).optional(),
					})
					.strict(),
			)
			.max(50),
	})
	.strict();

/** Make this automatic: the item as they edited it on the card, if they did. */
export const automaticBody = z
	.object({ payload: z.record(z.string(), z.unknown()).optional() })
	.strict();

/**
 * One email on Today (spec §5): what the app did for it (`done`, applied) and what waits for their
 * OK (`ask`, open).
 */
export type EmailCard = {
	mail: MailRef & { interviewId: number | null };
	job: { id: number; title: string; company: string; logoUrl: string | null };
	round: { id: number; round: number | null; kind: string; startsAt: string | null } | null;
	done: ProposalItem[];
	ask: ProposalItem[];
};

export type UnmatchedItem = MailRef & {
	/** The day it arrived (YYYY-MM-DD) in their settings' time zone. */
	day: string;
};

/** What the AI read off a recruiter's first message (Ruling 39); '' when it wasn't quoted. */
export type OutreachExtract = {
	via: 'linkedin' | 'email';
	/** The LinkedIn conversation, for an InMail. */
	link: string | null;
	company: string;
	role: string;
	agency: string;
	recruiterTitle: string;
};

/**
 * New outreach on the Matches page, waiting for them to add, attach or dismiss it: one card per
 * recruiter per Gmail thread (Ruling 45). `count` is its messages, `lastDate` the newest one's.
 */
export type OutreachItem = MailRef & OutreachExtract & { count: number; lastDate: number };

export const outreachLookback = z
	.object({
		days: z
			.number()
			.int()
			.refine((d) => (LOOKBACK_DAYS as readonly number[]).includes(d)),
	})
	.strict();

export type OutreachResponse = {
	messages: OutreachItem[];
	/** What the AI turned down, newest first (Ruling 44), for them to move back. */
	rejected: OutreachItem[];
	/** The last look-back, and how far the next one reads. */
	lookback: { at: number | null; days: number; running: boolean };
	/** Recruiter messages stored but not read by the AI yet (Ollama down, or an AI error). */
	waiting: number;
};

/** Settings → Google, Hidden mail: what the AI found isn't about jobs (`not_job`), newest first. */
export type HiddenMailResponse = {
	/** How many are hidden in all; `items` holds the latest 50. */
	total: number;
	items: OutreachItem[];
};

/** Add: the company and role as they left them on the card. */
export const outreachAdd = z
	.object({
		company: z.string().trim().min(1).max(200),
		title: z.string().trim().min(1).max(200),
	})
	.strict();

/** A reply on a job that no AI has read yet (Ollama down or slow): shown as `Needs Ollama`. */
/** A reply on a job no AI has read yet; `failed` when it gave up after repeated failed reads. */
export type PendingItem = MailRef & {
	jobId: number;
	job: { title: string; company: string };
	failed: boolean;
};

export const mailAssign = z.object({ jobId: z.number().int().positive() }).strict();

export type MailProgress = {
	running: boolean;
	kind: 'check' | 'audit' | null;
	total: number;
	done: number;
	skipped: number;
	read: number;
	found: number;
	/** "{sender name} · {date}": never the subject or body. */
	current: string | null;
};

export type MailProgressResponse = MailProgress & {
	/** The last finished run's counts, or null before the first one. */
	last: { kind: 'check' | 'audit'; finishedAt: number; counts: Record<string, number> } | null;
};
