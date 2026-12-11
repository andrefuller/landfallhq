import { z } from 'zod';
import { aiSettings } from './ai.js';
import { INTERACTION_CHANNELS, WS5_METHODS } from './api-values.js';
import type { AppliedInfo } from './apply.js';
import { HEX } from './color.js';
import { type DeadlineState, isTimeZone } from './dates.js';
import type { CanAttachResume, InterviewThankYou } from './drafts.js';
import { googleSettings } from './google.js';
import { dataSettings, notifySettings } from './notify.js';
import { WS5_SECTIONS, type Ws5Section } from './ws5.js';

export {
	CHANNEL_LABELS,
	canStartJobs,
	INTERACTION_CHANNELS,
	INTERVIEW_KIND_LABELS,
	MAX_CALENDAR_PUSH_FAILS,
	MAX_UPLOAD,
	STANDARD_ANSWER_LABELS,
	WS5_METHODS,
} from './api-values.js';

const ws5Section = z.enum(WS5_SECTIONS);

export const loginBody = z.object({
	// Phones auto-capitalize; usernames are stored lowercase.
	username: z.string().trim().toLowerCase().min(1).max(64),
	password: z.string().min(1).max(1024),
});

/** First-run account creation; a missing code is a wrong code (401), not a bad request. */
export const setupBody = loginBody.extend({ code: z.string().max(64).default('') });

export const themeSchema = z.enum(['dark', 'light', 'system']);
export type Theme = z.infer<typeof themeSchema>;

export const CLOSED_QUIET = ['last_contact', 'closed', 'off'] as const;
/** What a closed job's pipeline row counts: days since the last contact, since it closed, or nothing. */
export type ClosedQuiet = (typeof CLOSED_QUIET)[number];
const pipelineFields = {
	startStatusId: z.number().int().nullable(),
	closedQuiet: z.enum(CLOSED_QUIET),
};
export const pipelineSettings = z.object({
	startStatusId: pipelineFields.startStatusId.default(null),
	closedQuiet: pipelineFields.closedQuiet.default('last_contact'),
});
/** A PUT may send one pipeline field: the other keeps its saved value. */
const pipelinePatch = z.object(pipelineFields).partial();

export const isoDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine((d) => {
		const t = Date.parse(`${d}T00:00:00Z`);
		return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
	});

const dolFields = {
	enabled: z.boolean(),
	required: z.number().int().min(1).max(10),
	timeZone: z.string().refine(isTimeZone),
	idKind: z.enum(['nys_id', 'ssn_last4', 'none']),
	laidOffOn: isoDate.nullable(),
};
export const dolSettings = z.object({
	enabled: dolFields.enabled.default(false),
	required: dolFields.required.default(3),
	timeZone: dolFields.timeZone.default('America/New_York'),
	idKind: dolFields.idKind.default('none'),
	laidOffOn: dolFields.laidOffOn.default(null),
});
/** A PUT may send some DOL fields: the ones it leaves out keep their saved values. */
const dolSettingsPatch = z.object(dolFields).partial();

const contactText = z.string().max(500).default('');
const contactUrl = z
	.string()
	.max(500)
	.regex(/^(https?:\/\/.*)?$/)
	.default('');
export const contactDetails = z.object({
	/** Your first and last name: the Today greeting, the WS 5, and spotting yourself in mail. */
	firstName: z.string().max(100).default(''),
	lastName: z.string().max(100).default(''),
	name: contactText,
	location: contactText,
	email: contactText,
	phone: contactText.optional(),
	website: contactText,
	websiteUrl: contactUrl,
	linkedin: contactText,
	linkedinUrl: contactUrl,
	github: contactText.optional(),
	githubUrl: contactUrl.optional(),
});
export type ContactDetails = z.infer<typeof contactDetails>;
/** Contact details a resume import proposes: only fields found, each filled in only if empty. */
export const contactImport = z
	.object({
		name: z.string().max(500),
		location: z.string().max(500),
		email: z.string().max(500),
		phone: z.string().max(500),
		website: z.string().max(500),
		websiteUrl: z
			.string()
			.max(500)
			.regex(/^https?:\/\//),
		linkedin: z.string().max(500),
		linkedinUrl: z
			.string()
			.max(500)
			.regex(/^https?:\/\//),
		github: z.string().max(500),
		githubUrl: z
			.string()
			.max(500)
			.regex(/^https?:\/\//),
	})
	.partial()
	.strict();
export type ContactImport = z.infer<typeof contactImport>;

/** The stored factual answers (spec M3 §10): copied into an answer set as written, never by the AI. */
const standardText = z.string().max(1000);
export const standardAnswers = z
	.object({
		workAuthorization: standardText.default(''),
		salary: standardText.default(''),
		startDate: standardText.default(''),
		relocation: standardText.default(''),
	})
	.strict();
/** A PUT may send some answers: the ones it leaves out keep their saved text. */
const standardAnswersPatch = z
	.object({
		workAuthorization: standardText,
		salary: standardText,
		startDate: standardText,
		relocation: standardText,
	})
	.partial()
	.strict();
export type StandardAnswers = z.infer<typeof standardAnswers>;

export const matchSettings = z.object({ paused: z.boolean().default(false) });

export const settingsSchema = z.object({
	theme: themeSchema,
	pipeline: pipelineSettings,
	dol: dolSettings,
	ai: aiSettings,
	contact: contactDetails,
	answers: standardAnswers,
	google: googleSettings,
	notify: notifySettings,
	data: dataSettings,
	matches: matchSettings,
});
export type Settings = z.infer<typeof settingsSchema>;
export const settingsPatch = settingsSchema
	.extend({ pipeline: pipelinePatch, dol: dolSettingsPatch, answers: standardAnswersPatch })
	.partial()
	.strict();
export const DEFAULT_SETTINGS: Settings = {
	theme: 'dark',
	pipeline: pipelineSettings.parse({}),
	dol: dolSettings.parse({}),
	ai: aiSettings.parse({}),
	contact: contactDetails.parse({}),
	answers: standardAnswers.parse({}),
	google: googleSettings.parse({}),
	notify: notifySettings.parse({}),
	data: dataSettings.parse({}),
	matches: matchSettings.parse({}),
};

export const secretValue = z.object({ value: z.string().min(1).max(4096) });

/** The running build: package.json version and, in Docker, the commit it was built from. */
export type AppVersion = { version: string; commit: string | null };
export type AuthStatus = { hasUser: boolean; authenticated: boolean; username?: string };
export type ApiErrorCode =
	| 'bad_origin'
	| 'unauthenticated'
	| 'no_user'
	| 'invalid_credentials'
	| 'user_exists'
	| 'bad_setup_code'
	| 'rate_limited'
	| 'bad_request'
	| 'not_found'
	| 'too_large'
	| 'unsupported_media_type'
	| 'conflict'
	| 'use_applied_flow'
	| 'status_in_use'
	| 'status_has_role'
	| 'already_applied'
	| 'bad_pin'
	| 'invalid_start_status'
	| 'ai_no_key'
	| 'ai_bad_key'
	| 'ai_invalid_output'
	| 'ai_unavailable'
	| 'run_failed'
	| 'no_profile'
	| 'no_standard_answers'
	| 'no_website'
	| 'fetch_failed'
	| 'bad_file'
	| 'notes_too_long'
	| 'no_base'
	| 'blocked'
	| 'not_approved'
	| 'profile_changed'
	| 'pdf_sent'
	| 'pdf_unavailable'
	| 'google_not_connected'
	| 'google_reconnect'
	| 'needs_time'
	| 'no_withdrawn_status'
	| 'dismissed'
	| 'already_drafted'
	| 'not_started'
	| 'no_resume'
	| 'draft_failed'
	| 'busy'
	| 'nothing_to_retry';

const optText = z.string().max(500).optional();
// Only web links: these become hrefs, and `javascript:` is a valid URL too.
const optUrl = z
	.url()
	.max(2000)
	.refine((u) => /^https?:\/\//i.test(u))
	.optional();

export const jobInput = z.object({
	company: z.string().trim().min(1).max(200),
	website: optUrl,
	title: z.string().trim().min(1).max(200),
	location: optText,
	workMode: z.enum(['remote', 'hybrid', 'onsite']).optional(),
	salaryMin: z.number().int().min(0).optional(),
	salaryMax: z.number().int().min(0).optional(),
	description: z.string().max(50_000).optional(),
	applyMethod: z.enum(['email', 'web', 'other']).optional(),
	applyTarget: optText,
	source: optText,
	sourceUrl: optUrl,
	mustHaves: z.array(z.string().max(300)).max(40).optional(),
	niceToHaves: z.array(z.string().max(300)).max(40).optional(),
	notes: z.string().max(10_000).optional(),
});
export type JobInput = z.infer<typeof jobInput>;
export const jobPatch = jobInput
	// Tailor's "Use {company}'s color" switch: accents this job's resume and cover letter.
	.extend({ useCompanyColor: z.boolean() })
	.partial()
	.strict();
export type JobPatch = z.infer<typeof jobPatch>;

export const statusInput = z.object({ label: z.string().trim().min(1).max(60) });
export const statusPatch = z
	.object({
		label: z.string().trim().min(1).max(60),
		isEnd: z.boolean(),
		hidden: z.boolean(),
	})
	.partial()
	.strict();
export const statusOrder = z.object({ ids: z.array(z.number().int()).max(200) }).strict();
export const jobStatusBody = z.object({ statusId: z.number().int() }).strict();

/** Room beyond MAX_UPLOAD for multipart boundaries and part headers, so a file of exactly MAX_UPLOAD fits. */
export const MULTIPART_OVERHEAD = 64 * 1024;

export type StatusRow = {
	id: number;
	label: string;
	role: string | null;
	position: number;
	isEnd: boolean;
	hidden: boolean;
};

export type FitBreakdown = {
	requirements: {
		text: string;
		kind: 'must' | 'nice';
		result: 'met' | 'partial' | 'missing';
		factIds: number[];
		note: string;
		downgraded: boolean;
	}[];
};

export type JobRow = {
	id: number;
	companyId: number;
	title: string;
	location: string | null;
	workMode: 'remote' | 'hybrid' | 'onsite' | null;
	salaryMin: number | null;
	salaryMax: number | null;
	description: string | null;
	applyMethod: 'email' | 'web' | 'other' | null;
	applyTarget: string | null;
	source: string | null;
	sourceUrl: string | null;
	mustHaves: string[];
	niceToHaves: string[];
	fitScore: number | null;
	fitBreakdown: FitBreakdown | null;
	fitScoredAt: number | null;
	notes: string | null;
	/** Accent this job's resume and cover letter with the company's document color. */
	useCompanyColor: boolean;
	statusId: number;
	createdAt: number;
	updatedAt: number;
	lastActivityAt: number;
};

export type JobListItem = JobRow & {
	status: StatusRow;
	company: { id: number; name: string; logoUrl: string | null };
	nextStep: string | null;
	/** The contacts linked to the job, by name. */
	people: { id: number; name: string; role: JobContactRole | null }[];
	/**
	 * The last real contact (YYYY-MM-DD, their time zone): a logged call, email, message or meeting,
	 * the application, or an interview that happened; the day the job was added when there's none.
	 */
	lastContact: string;
	/** Days since `lastContact`. */
	daysQuiet: number;
	/**
	 * A closed job's closing day (YYYY-MM-DD, their time zone): its latest move into the end status
	 * it is in, else its last change. Null while the job is open.
	 */
	closedOn: string | null;
};

export const ws5Method = z.enum(WS5_METHODS);
export type Ws5Method = z.infer<typeof ws5Method>;

const versionId = z.number().int().positive();
export const appliedBody = z
	.object({
		date: isoDate,
		method: ws5Method,
		contactInfo: z.string().max(500).optional(),
		// The approved versions they sent; each must be this job's, of the matching kind (spec M3 §11).
		pins: z
			.object({ resume: versionId, cover: versionId.optional(), answers: versionId.optional() })
			.strict()
			.optional(),
		// The standard answers Apply showed when no answers version is pinned. They must still
		// match Settings, so the record is what they saw.
		standardShown: z
			.array(z.object({ label: z.string().max(100), text: z.string().max(2000) }).strict())
			.max(4)
			.optional(),
	})
	.strict();
export type AppliedBody = z.infer<typeof appliedBody>;

export type DolRow = {
	id: number;
	type: 'employer_contact' | 'other';
	state: 'suggested' | 'logged';
	date: string;
	position: string;
	employer: string;
	employerAddress: string;
	personNameTitle: string;
	method: string;
	contactInfo: string;
	result: string;
	activity: string;
	/** The section's own pick (shared/ws5.ts `CHOICES`); '' when not given. */
	choice: string;
	/** A job test's Test/exam activity; '' otherwise. */
	testActivity: string;
	/** The WS 5 section chosen for it; null means the default (shared/ws5.ts `sectionOf`). */
	section: string | null;
	origin: 'application' | 'interaction' | 'interview' | 'manual' | 'email' | 'review';
	originId: number | null;
	sourceMessageId: string | null;
	jobId: number | null;
	loggedAt: number | null;
	createdAt: number;
	updatedAt: number;
};

const optStr = (max: number) => z.string().max(max).optional();
export const contactInput = z
	.object({
		name: z.string().trim().min(1).max(200),
		title: optStr(200),
		company: optStr(200),
		// Empty clears it; anything else must look like an email (pat.acme.com is refused).
		email: z.string().trim().max(320).pipe(z.literal('').or(z.email())).optional(),
		/** More addresses for the same person, matched like `email`. */
		otherEmails: z.array(z.string().trim().max(320).pipe(z.email())).max(20).optional(),
		phone: optStr(100),
		linkedinUrl: optStr(2000),
		bookingUrl: optStr(2000),
		notes: optStr(5000),
	})
	.strict();
export const contactPatch = contactInput.partial().strict();

export const jobContactRole = z.enum(['recruiter', 'hiring_manager', 'interviewer', 'other']);
export const jobContactBody = z
	.object({
		role: jobContactRole,
		/** Link with this role only if not on the job yet: someone already there keeps theirs. */
		keepRole: z.literal(true).optional(),
	})
	.strict();

export const interactionKind = z.enum(['call', 'email', 'message', 'meeting', 'note']);

export const interactionChannel = z.enum(INTERACTION_CHANNELS);
export type InteractionChannel = z.infer<typeof interactionChannel>;
export const interactionDirection = z.enum(['inbound', 'outbound']);
export type InteractionDirection = z.infer<typeof interactionDirection>;
const CHANNEL_OF_KIND = {
	call: 'phone',
	email: 'email',
	meeting: 'in_person',
	message: 'other',
	note: null,
} as const;
export const channelOfKind = (kind: z.infer<typeof interactionKind>): InteractionChannel | null =>
	CHANNEL_OF_KIND[kind];

export const interactionInput = z
	.object({
		contactId: z.number().int().positive().optional(),
		jobId: z.number().int().positive().optional(),
		kind: interactionKind,
		channel: interactionChannel.optional(),
		direction: interactionDirection.optional(),
		date: isoDate,
		summary: z.string().min(1).max(5000),
		nextSteps: z.string().trim().max(5000).optional(),
		countsForDol: z.boolean(),
		result: z.string().max(500).optional(),
	})
	.strict();

/** Move an activity entry to another person or job; null clears that link (one must stay). */
export const interactionPatch = z
	.object({
		contactId: z.number().int().positive().nullable().optional(),
		jobId: z.number().int().positive().nullable().optional(),
	})
	.strict();

export const taskInput = z
	.object({
		title: z.string().trim().min(1).max(500),
		dueDate: isoDate.nullable().optional(),
		jobId: z.number().int().positive().optional(),
		contactId: z.number().int().positive().optional(),
	})
	.strict();
/** A move sets both links: the task belongs to one job or one person afterwards, never both. */
export const taskPatch = z
	.object({
		title: z.string().trim().min(1).max(500),
		dueDate: isoDate.nullable(),
		done: z.boolean(),
		jobId: z.number().int().positive().nullable(),
		contactId: z.number().int().positive().nullable(),
	})
	.partial()
	.strict()
	.refine((t) => !(t.jobId != null && t.contactId != null), {
		message: 'A task belongs to one job or one person',
	});

export const interviewKind = z.enum([
	'phone_screen',
	'technical',
	'portfolio_review',
	'onsite',
	'final',
	'other',
]);
const startsAt = z.string().datetime({ offset: true });
const duration = z.number().int().min(15).max(480);
export const interviewInput = z
	.object({
		kind: interviewKind,
		startsAt,
		durationMin: duration.default(60),
		location: z.string().trim().max(500).optional(),
		people: z.string().trim().max(500).optional(),
		prepNotes: z.string().max(5000).optional(),
		askedFor: z.string().trim().max(500).optional(),
		remindEvening: z.boolean().nullable().optional(),
		remindMinutes: z.number().int().min(0).max(1440).nullable().optional(),
	})
	.strict();
export const interviewPatch = z
	.object({
		kind: interviewKind,
		startsAt,
		durationMin: duration,
		location: z.string().trim().max(500).nullable(),
		people: z.string().trim().max(500).nullable(),
		prepNotes: z.string().max(5000).nullable(),
		askedFor: z.string().trim().max(500).nullable(),
		outcome: z.enum(['pending', 'passed', 'rejected', 'cancelled']),
		remindEvening: z.boolean().nullable(),
		remindMinutes: z.number().int().min(0).max(1440).nullable(),
	})
	.partial()
	.strict();

// DOL weekly log (WS5). Text fields stay '' when unknown; nothing is guessed.
const ws5Text = z.string().trim().max(500);
const ws5Required = z.string().trim().min(1).max(500);
const employerFields = {
	date: isoDate,
	position: ws5Text,
	employer: ws5Required,
	employerAddress: ws5Text,
	section: ws5Section,
	personNameTitle: ws5Text,
	method: ws5Method,
	contactInfo: ws5Text,
	result: ws5Text,
};
const otherFields = {
	date: isoDate,
	activity: ws5Text,
	employer: ws5Text,
	choice: ws5Text,
	testActivity: ws5Text,
	section: ws5Section,
};

/** Manual entry: one of the two WS5 sections. Optional text fields default to ''. */
export const dolManualInput = z.discriminatedUnion('type', [
	z
		.object({
			type: z.literal('employer_contact'),
			date: isoDate,
			employer: ws5Required,
			method: ws5Method,
			position: ws5Text.default(''),
			employerAddress: ws5Text.default(''),
			personNameTitle: ws5Text.default(''),
			contactInfo: ws5Text.default(''),
			result: ws5Text.default(''),
			section: ws5Section.optional(),
		})
		.strict(),
	z
		.object({
			type: z.literal('other'),
			date: isoDate,
			// What the section asks to describe; an agency is named in `employer` instead.
			activity: ws5Text.default(''),
			// Where it happened, when the section asks: the career center, the fair, the agency.
			employer: ws5Text.default(''),
			choice: ws5Text.default(''),
			testActivity: ws5Text.default(''),
			section: ws5Section.optional(),
		})
		.strict(),
]);
export type DolManualInput = z.infer<typeof dolManualInput>;

/** Edits (and confirm overrides) only touch the fields of the row's own section. */
export const dolEmployerPatch = z.object(employerFields).partial().strict();
export const dolOtherPatch = z.object(otherFields).partial().strict();
export type DolPatch = z.infer<typeof dolEmployerPatch> | z.infer<typeof dolOtherPatch>;

export const dolCollapseBody = z.object({ collapse: z.boolean() }).strict();
export const dolWorkBody = z.object({ worked: z.boolean() }).strict();

/** One counted activity as the WS5 and the certification take it (collapsed repeats merged). */
export type Ws5Row = {
	section: Ws5Section;
	date: string;
	position: string;
	employer: string;
	employerAddress: string;
	personNameTitle: string;
	method: string;
	contactInfo: string;
	result: string;
	activity: string;
	choice: string;
	testActivity: string;
};

export type WeekSummary = {
	/** Counted activities in date order, each in its WS 5 section. */
	ws5Rows: Ws5Row[];
	/** The activities counted: the rows, plus one for reported work. */
	count: number;
	/** Work was reported on this week's certification: it counts as one, with no row. */
	reportedWork: boolean;
	/** Enough activities, and (when 2 or more are required) not all on one day. */
	met: boolean;
	/** Enough activities, but all on one day: WS 5 (11/26) doesn't count that week as met. */
	sameDay: boolean;
	repeats: Array<{ employer: string; count: number }>;
	suggested: DolRow[];
};

/** A logged row with its proof files (the web shows `.length` as the count). */
export type DolLoggedRow = DolRow & { attachments: Omit<AttachmentRow, 'dolActivityId'>[] };

/** A job moved from Offer to Withdrawn: an offer they turned down. */
export type RefusedOffer = { jobId: number; title: string; company: string; date: string };

export type DolWeekResponse = {
	week: { start: string; end: string };
	deadline: DeadlineState;
	today: string;
	collapseRepeats: boolean;
	summary: WeekSummary;
	/** Offers turned down this week: the certification asks "I refused a job offer". */
	refusedOffers: RefusedOffer[];
	rows: DolLoggedRow[];
	/** `emails`: on an email suggestion, how many emails they sent that employer this week. */
	suggested: (DolRow & { emails?: number })[];
	/** Unconfirmed suggestions dated before this week; `latest` is the newest one's date. */
	earlier: EarlierSuggestions;
	/** The current run of weeks, always for the real today, whichever week is viewed. */
	run: DolRun;
};

/** The last few weeks of the search (oldest first) and consecutive met weeks ending now. */
export type DolRun = {
	weeks: { start: string; met: boolean; current: boolean }[];
	inARow: number;
};

export type EarlierSuggestions = { count: number; latest: string | null };

export type AttachmentRow = {
	id: number;
	dolActivityId: number;
	fileName: string;
	mime: string;
	size: number;
	createdAt: number;
};

// Response shapes for the job panel and contacts (mirrors the server's rows).
export type JobContactRole = z.infer<typeof jobContactRole>;
export type InteractionKind = z.infer<typeof interactionKind>;
export type InterviewKind = z.infer<typeof interviewKind>;

export type ContactRow = {
	id: number;
	name: string;
	title: string | null;
	company: string | null;
	email: string | null;
	/** More addresses for the same person, matched like `email`. */
	otherEmails: string[];
	phone: string | null;
	linkedinUrl: string | null;
	bookingUrl: string | null;
	notes: string | null;
	companyId: number | null;
	createdAt: number;
};

export type InteractionRow = {
	id: number;
	contactId: number | null;
	jobId: number | null;
	kind: InteractionKind;
	channel: InteractionChannel | null;
	direction: InteractionDirection | null;
	date: string;
	summary: string;
	nextSteps: string | null;
	createdAt: number;
};

export type TaskRow = {
	id: number;
	jobId: number | null;
	contactId: number | null;
	title: string;
	dueDate: string | null;
	doneAt: number | null;
	createdAt: number;
};

export type InterviewRow = {
	id: number;
	jobId: number;
	round: number;
	kind: InterviewKind;
	startsAt: string;
	durationMin: number;
	location: string | null;
	people: string | null;
	prepNotes: string | null;
	/** What they asked you to send or do, e.g. "Send updated resume". */
	askedFor?: string | null;
	outcome: 'pending' | 'passed' | 'rejected' | 'cancelled';
	createdAt: number;
	/** The linked Google Calendar event (spec §10), if any. */
	calendarEventId?: string | null;
	/** True when the app made that event; false for a recruiter's invite it follows. */
	calendarOwned?: boolean;
	/** Changed in the app since the last push: the event isn't there yet, or is out of date. */
	calendarDirty?: boolean;
	/** Failed pushes in a row; MAX_CALENDAR_PUSH_FAILS means the sync gave up until it is edited. */
	calendarFailCount?: number;
	/** When the sync cancelled it because its event was deleted in Google Calendar (ms). */
	calendarRemovedAt?: number | null;
	/** Reminder overrides; null follows the notify settings. */
	remindEvening?: boolean | null;
	remindMinutes?: number | null;
	/** The round's thank-you draft (GET /api/jobs/:id/interviews), or null when it has none. */
	thankYou?: InterviewThankYou | null;
};

/** GET /api/jobs/:id/interviews */
export type JobInterviews = {
	interviews: InterviewRow[];
	/** Whether "Attach my resume" can be ticked for a new thank-you. */
	canAttachResume: CanAttachResume;
};

export type StatusEventRow = {
	id: number;
	jobId: number;
	fromStatusId: number | null;
	toStatusId: number;
	at: number;
	reason: 'manual' | 'applied' | 'interview' | 'undo';
};

/**
 * What deleting a job removes, for the confirmation (GET /api/jobs/:id/deletion). Contacts,
 * interactions, tasks, mail and logged DOL entries stay; they just lose the link to the job.
 */
export type JobDeletion = {
	interviews: number;
	/** Calendar events the app made for those interviews; a recruiter's invite is left alone. */
	calendarEvents: number;
	applications: number;
	/** Tailored resume, cover letter and answers documents, with all their versions. */
	documents: number;
	pdfs: number;
	/** Open drafts the app made in Gmail. */
	gmailDrafts: number;
	/** Every draft row, including ones that never reached Gmail. */
	drafts: number;
	/** Unconfirmed DOL suggestions, which go with the job. */
	dolSuggested: number;
	/** Logged DOL entries, which are kept. */
	dolKept: number;
	/** The offer on this job, which goes with it. */
	offer: boolean;
};

export type JobDetail = JobListItem & {
	history: StatusEventRow[];
	contacts: (ContactRow & { role: JobContactRole | null })[];
	interactions: (InteractionRow & { mail: InteractionMail | null })[];
	tasks: TaskRow[];
	application: AppliedInfo | null;
	offerId: number | null;
};

/** The Gmail message an interaction came from: enough for `Open in Gmail`, never the body. */
export type InteractionMail = {
	threadId: string;
	fromName: string;
	fromEmail: string;
	summary: string | null;
	/** Its attachments' file names ([] for none); null while not yet checked, or when deleted. */
	attachments: string[] | null;
	/** Found deleted from Gmail: its attachments can't be known. */
	deletedFromGmail: boolean;
};

export type ContactJobLink = {
	id: number;
	title: string;
	company: string;
	role: JobContactRole | null;
};
export type ContactListItem = ContactRow & {
	logoUrl: string | null;
	/** `closed`: the job is in an end status (Rejected, Withdrawn, Accepted…). */
	jobs: (ContactJobLink & { closed: boolean })[];
	lastInteractionDate: string | null;
};
export type ContactDetail = ContactRow & {
	logoUrl: string | null;
	jobs: ContactJobLink[];
	interactions: InteractionRow[];
	tasks: TaskRow[];
};

export type InteractionResponse = {
	interaction: InteractionRow;
	dol: DolRow | null;
	suggestedTask?: { title: string };
};

/** GET /api/today: the morning dashboard. Dates are in the DOL time zone. */
export type TodayInterview = InterviewRow & {
	job: { title: string; company: string; logoUrl: string | null };
};

export type TodayResponse = {
	today: string;
	/** The DOL time zone, for showing interview times. */
	timeZone: string;
	greetingName: string;
	interviews: TodayInterview[];
	/** Tomorrow's interviews, same shape, in the DOL zone. */
	tomorrow: TodayInterview[];
	tasks: (TaskRow & {
		overdue: boolean;
		job: { title: string } | null;
		contact: { name: string } | null;
	})[];
	/** Null while DOL tracking is off. */
	dol: {
		count: number;
		required: number;
		/** Enough, and not all on one day (WeekSummary.met). */
		met: boolean;
		sameDay: boolean;
		deadline: DeadlineState;
		weekStart: string;
		weekEnd: string;
		earlier: EarlierSuggestions;
		run: DolRun;
	} | null;
	quiet: JobListItem[];
	/** The Withdrawn status, for Withdraw on a long-quiet job; null when there is none. */
	withdrawStatusId: number | null;
	/** Rounds on earlier days with no outcome yet, on open jobs: "How did it go?". */
	pastRounds: TodayInterview[];
	/** Whether any job exists at all: false on a fresh install. */
	hasJobs: boolean;
};

export const FACT_KINDS = [
	'role',
	'bullet',
	'skill',
	'education',
	'project',
	'summary',
	'headline',
	'about',
] as const;
export type FactKind = (typeof FACT_KINDS)[number];
export const FACT_SOURCES = ['resume_pdf', 'linkedin_export', 'about_me', 'manual'] as const;
export type FactSource = (typeof FACT_SOURCES)[number];

const factYear = z.number().int().min(1950).max(2100).optional();
const factMonth = z.number().int().min(1).max(12).optional();
export const factDraft = z.object({
	kind: z.enum(FACT_KINDS),
	company: optText,
	title: optText,
	text: z.string().max(5000).optional(),
	startYear: factYear,
	startMonth: factMonth,
	endYear: factYear,
	endMonth: factMonth,
	isCurrent: z.boolean().optional(),
	groupLabel: optText,
	location: optText,
	/** A role: printed only when tailoring finds it helps the job, never on the base resume. */
	onlyWhenRelevant: z.boolean().optional(),
});
export type FactDraft = z.infer<typeof factDraft>;

export const factCreate = z.object({
	draft: factDraft,
	parentId: z.number().int().positive().optional(),
});
export const factUpdate = z.object({
	draft: factDraft,
	/** Moves a bullet to another role; only valid for a bullet and a role target. */
	parentId: z.number().int().positive().optional(),
});
export const aboutInput = z.object({ text: z.string().max(5000) });

export type FactRow = {
	[K in keyof FactDraft]-?: Exclude<FactDraft[K], undefined> | null;
} & {
	id: number;
	kind: FactKind;
	parentId: number | null;
	source: FactSource;
	/** Created by hand, not imported. An edit changes `source` to manual but never this. */
	handMade: boolean;
	base: boolean;
	basePosition: number | null;
	createdAt: number;
	updatedAt: number;
};
export type ResumeCompanyRow = {
	id: number;
	name: string;
	location: string | null;
	positioning: string | null;
};
export const resumeCompanyInput = z.object({
	name: z.string().trim().min(1).max(500),
	location: optText,
	positioning: z.string().max(500).optional(),
});
export type ProfileResponse = { facts: FactRow[]; companies: ResumeCompanyRow[] };

export const IMPORT_SOURCES = ['resume_pdf', 'linkedin_export'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export type ImportItem = {
	key: string;
	parentKey: string | null;
	draft: FactDraft;
	status: 'new' | 'same' | 'conflict' | 'kept';
	existing: FactRow | null;
	conflicts: (keyof FactDraft)[];
	defaultChoice: 'incoming' | 'existing';
};
export type ImportReview = {
	source: ImportSource;
	items: ImportItem[];
	/** Resume imports only: company layout details found, with the saved row they would update. */
	companies: {
		name: string;
		location: string | null;
		positioning: string | null;
		existing: ResumeCompanyRow | null;
	}[];
	/**
	 * Resume imports only: contact details found on the resume for fields that are still empty in
	 * Settings, or null. Applied only when ticked, and never over a saved value.
	 */
	contact?: ContactImport | null;
};

/**
 * Apply a reviewed import. `incoming` creates a new item (existingId null) or merges the draft
 * into the existing fact (never `manual`/`about_me` facts). `existing` and `skip` change nothing.
 * Any item with `choice: 'existing'` and an `existingId` still maps its `key` to that fact, so
 * the client must also post `same`/`kept` roles that have posted bullets; a bullet whose parent
 * key is skipped or unresolvable is skipped.
 */
export const importApply = z.object({
	source: z.enum(IMPORT_SOURCES),
	items: z
		.array(
			z.object({
				key: z.string(),
				parentKey: z.string().nullable(),
				/** An existing role to save a bullet under; wins over parentKey. */
				parentId: z.number().int().nullable().optional(),
				draft: factDraft.refine((d) => d.kind !== 'about'),
				existingId: z.number().int().nullable(),
				choice: z.enum(['incoming', 'existing', 'skip']),
			}),
		)
		.max(2000),
	companies: z.array(resumeCompanyInput).max(200).default([]),
	contact: contactImport.optional(),
});

export const pasteJob = z
	.object({
		url: z
			.url()
			.max(2000)
			.refine((u) => /^https?:\/\//i.test(u))
			.optional(),
		text: z.string().max(60_000).optional(),
	})
	.refine((v) => v.url !== undefined || (v.text !== undefined && v.text.trim() !== ''));

/** One reviewed difference between a saved job and a recruiter's message or PDF. */
export type JobChange =
	| { field: 'title' | 'location' | 'workMode'; old: string | null; next: string }
	| {
			field: 'apply';
			old: { method: string | null; target: string | null };
			next: { method: string | null; target: string | null };
	  }
	| {
			field: 'salary';
			old: { min: number | null; max: number | null };
			next: { min: number | null; max: number | null };
	  }
	| { field: 'mustHaves' | 'niceToHaves'; old: string[]; added: string[] }
	| { field: 'description'; old: string | null; next: string; mode: 'fill' | 'append' };

export type JobUpdateRead =
	| { needText: true }
	| {
			needText: false;
			changes: JobChange[];
			mismatch: { title: string; company: string } | null;
	  };

const changeList = z.array(z.string().trim().min(1).max(300)).max(40);
const salaryEnd = z.number().int().min(0).nullable();

/** The ticked changes sent back to save. Values follow jobInput's limits. */
export const jobUpdateApply = z.object({
	changes: z
		.array(
			z.discriminatedUnion('field', [
				z.object({ field: z.literal('title'), next: z.string().trim().min(1).max(200) }),
				z.object({ field: z.literal('location'), next: z.string().trim().min(1).max(500) }),
				z.object({ field: z.literal('workMode'), next: z.enum(['remote', 'hybrid', 'onsite']) }),
				z.object({
					field: z.literal('apply'),
					next: z.object({
						method: z.enum(['email', 'web', 'other']).nullable(),
						target: z.string().trim().min(1).max(500).nullable(),
					}),
				}),
				z.object({
					field: z.literal('salary'),
					next: z.object({ min: salaryEnd, max: salaryEnd }),
				}),
				z.object({ field: z.literal('mustHaves'), added: changeList }),
				z.object({ field: z.literal('niceToHaves'), added: changeList }),
				z
					.object({
						field: z.literal('description'),
						next: z.string().trim().min(1).max(50_000),
						mode: z.enum(['fill', 'append']),
					})
					// An append is a dated recruiter section, so it carries its heading.
					.refine(
						(c) =>
							c.mode !== 'append' ||
							(c.next.startsWith('From the recruiter (') && c.next.includes('):\n')),
					),
			]),
		)
		.min(1)
		.max(8)
		.refine((all) => new Set(all.map((c) => c.field)).size === all.length),
});
export type JobUpdateApply = z.infer<typeof jobUpdateApply>;

/** A pipeline job a new posting duplicates: "Already in your pipeline: {status} {date}". */
export type PipelineDuplicate = {
	id: number;
	title: string;
	company: string;
	status: string;
	/** YYYY-MM-DD the job got its status (the application date for Applied). */
	date: string;
};

export type PasteJobResponse =
	| { needText: true; sourceUrl: string }
	| {
			needText: false;
			draft: JobInput;
			sourceUrl: string | null;
			duplicates: PipelineDuplicate[];
	  };

export type CompanyDetail = {
	id: number;
	name: string;
	website: string | null;
	websiteSource: 'manual' | 'job' | 'evidence' | null;
	size: string | null;
	industry: string | null;
	description: string | null;
	editedFields: string[];
	logoUrl: string | null;
	/** They uploaded or pasted the logo ('logo' in editedFields); Refresh never replaces it. */
	logoSupplied: boolean;
	/**
	 * The document color: null = not read from the logo yet, '' = the logo has none, else
	 * '#rrggbb'. 'docColor' in editedFields means you set it; the logo never overwrites it then.
	 */
	docColor: string | null;
	fetchedAt: number | null;
	fetchError: string | null;
};

/** POST /api/companies/:id/logo-url: an image URL, fetched once through the safe fetch. */
export const logoUrlBody = z
	.object({
		url: z
			.url()
			.max(2000)
			.refine((u) => /^https?:\/\//i.test(u)),
	})
	.strict();

/** A company's document color: '' (none) or '#rrggbb', lowercase. */
const docColor = z.union([z.literal(''), z.string().regex(HEX)]);

export const companyPatch = z
	.object({
		name: z.string().trim().min(1).max(200),
		website: z
			.url()
			.max(2000)
			.refine((u) => /^https?:\/\//i.test(u))
			.nullable(),
		size: z.string().max(200),
		industry: z.string().max(200),
		description: z.string().max(2000),
		docColor: docColor,
	})
	.partial()
	.strict();

/** POST /api/companies/:id/doc-color-from-logo: what the web read from the logo. */
export const docColorFromLogoBody = z.object({ color: docColor }).strict();

const offerInt = z.number().int().min(0).max(1e10).nullable().optional();
const offerPct = z.number().min(0).max(100).nullable().optional();
const offerLabel = z.string().trim().min(1).max(80);
export const offerFields = z
	.object({
		baseSalary: offerInt,
		signingBonus: offerInt,
		bonusTargetPct: offerPct,
		equityGrant: offerInt,
		// Optional but never null: the columns are NOT NULL with defaults.
		vestYears: z.number().int().min(1).max(10).optional(),
		cliffMonths: z.number().int().min(0).max(60).optional(),
		matchPct: offerPct,
		matchCap: offerInt,
		healthPremiumMonthly: offerInt,
		ptoDays: offerInt,
		workMode: z.enum(['remote', 'hybrid', 'onsite']).nullable().optional(),
		workNote: z.string().max(200).nullable().optional(),
		startDate: isoDate.nullable().optional(),
		answerBy: isoDate.nullable().optional(),
		notes: z.string().max(5000).nullable().optional(),
	})
	.strict();
export const offerInput = z.discriminatedUnion('kind', [
	offerFields.extend({ kind: z.literal('offer'), jobId: z.number().int().positive() }),
	offerFields
		.omit({ startDate: true, answerBy: true })
		.extend({ kind: z.literal('baseline'), label: offerLabel }),
]);
export const offerPatch = offerFields.extend({ label: offerLabel.optional() }).partial().strict();
export type OfferInput = z.infer<typeof offerInput>;
export type OfferPatch = z.infer<typeof offerPatch>;

export type OfferRow = {
	id: number;
	kind: 'offer' | 'baseline';
	jobId: number | null;
	label: string | null;
	baseSalary: number | null;
	signingBonus: number | null;
	bonusTargetPct: number | null;
	equityGrant: number | null;
	vestYears: number;
	cliffMonths: number;
	matchPct: number | null;
	matchCap: number | null;
	healthPremiumMonthly: number | null;
	ptoDays: number | null;
	workMode: 'remote' | 'hybrid' | 'onsite' | null;
	workNote: string | null;
	startDate: string | null;
	answerBy: string | null;
	notes: string | null;
	createdAt: number;
	updatedAt: number;
};
export type OfferItem = OfferRow & {
	job: {
		id: number;
		title: string;
		company: string;
		logoUrl: string | null;
		statusLabel: string;
		past: boolean;
	} | null;
};
export type WeighPoint = { text: string; offerIds: number[] };
export type WeighResult = { at: number; points: WeighPoint[]; dropped: number; stale: boolean };
export type OffersResponse = {
	today: string;
	offers: OfferItem[];
	baseline: OfferItem | null;
	weigh: WeighResult | null;
};

export type WrapUpItemKey = 'withdraw' | 'pause' | 'dol';
export type WrapUp = {
	id: number;
	job: { id: number; title: string; company: string };
	done: WrapUpItemKey[];
	open: { id: number; title: string; company: string; statusId: number; status: string }[];
	weekStart: string;
};
export type WrapUpResponse = { items: WrapUp[] };
export const wrapUpApplyBody = z.object({
	withdraw: z.array(z.object({ jobId: z.number().int(), statusId: z.number().int() })).optional(),
	pause: z.boolean().optional(),
	dol: z.boolean().optional(),
});
export type WrapUpApplyBody = z.infer<typeof wrapUpApplyBody>;
export type WrapUpApplyResponse = {
	withdrew: number;
	skipped: { jobId: number; title: string }[];
	paused: boolean;
	done: WrapUpItemKey[];
	/** Every applicable item is now done, so the row is closed and leaves Today. */
	closed: boolean;
};
