import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
	type AnySQLiteColumn,
	blob,
	check,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import {
	FACT_KINDS,
	FACT_SOURCES,
	type FitBreakdown,
	INTERACTION_CHANNELS,
	type WeighPoint,
} from '../../shared/api.js';
import type { ChatError, ChatSource } from '../../shared/ask.js';
import { AUDIT_KINDS, AUDIT_STATES } from '../../shared/audit.js';
import type { StoredBrief } from '../../shared/brief.js';
import { CALENDAR_ASK_KINDS, CALENDAR_ASK_STATES } from '../../shared/calendar.js';
import { DRAFT_KINDS, DRAFT_LEFTOVERS, DRAFT_STATES } from '../../shared/drafts.js';
import { type OutreachExtract, PROPOSAL_KINDS, PROPOSAL_STATES } from '../../shared/mail.js';
import {
	BOARD_KINDS,
	type Breakdown,
	MATCH_SOURCES,
	MATCH_STATES,
	type MatchSource,
} from '../../shared/matches.js';
import type { NotClaim } from '../../shared/not-claims.js';
import type { CheckIssue } from '../../shared/resume.js';

const ms = (name: string) => integer(name).notNull();

export const user = sqliteTable('user', {
	id: integer('id').primaryKey(),
	username: text('username').notNull().unique(),
	passwordHash: text('password_hash').notNull(),
	createdAt: ms('created_at'),
});

export const session = sqliteTable('session', {
	idHash: text('id_hash').primaryKey(),
	userId: integer('user_id')
		.notNull()
		.references(() => user.id, { onDelete: 'cascade' }),
	createdAt: ms('created_at'),
	lastSeenAt: ms('last_seen_at'),
	expiresAt: ms('expires_at'),
});

export const setting = sqliteTable('setting', {
	key: text('key').primaryKey(),
	value: text('value').notNull(),
	updatedAt: ms('updated_at'),
});

export const secret = sqliteTable('secret', {
	name: text('name').primaryKey(),
	iv: blob('iv', { mode: 'buffer' }).notNull(),
	ciphertext: blob('ciphertext', { mode: 'buffer' }).notNull(),
	tag: blob('tag', { mode: 'buffer' }).notNull(),
	updatedAt: ms('updated_at'),
});

export const auditLog = sqliteTable('audit_log', {
	id: integer('id').primaryKey(),
	at: ms('at'),
	actor: text('actor').notNull(),
	action: text('action').notNull(),
	detail: text('detail'),
});

const bool = (name: string) => integer(name, { mode: 'boolean' });

export const status = sqliteTable('status', {
	id: integer('id').primaryKey(),
	label: text('label').notNull(),
	role: text('role').unique(),
	position: integer('position').notNull(),
	isEnd: bool('is_end').notNull().default(false),
	hidden: bool('hidden').notNull().default(false),
});

export const company = sqliteTable(
	'company',
	{
		id: integer('id').primaryKey(),
		name: text('name').notNull(),
		website: text('website'),
		websiteSource: text('website_source', { enum: ['manual', 'job', 'evidence'] }),
		logoStoredName: text('logo_stored_name'),
		logoMime: text('logo_mime'),
		size: text('size'),
		industry: text('industry'),
		description: text('description'),
		/** Detail fields the user edited by hand; enrichment never overwrites them. */
		editedFields: text('edited_fields', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** When details were last fetched from the website. */
		fetchedAt: integer('fetched_at'),
		/** When the logo last changed (stored, fetched or removed): its URL's cache-buster. */
		logoUpdatedAt: integer('logo_updated_at'),
		/** Document color: null = not read from the logo yet, '' = none in the logo, else '#rrggbb'. */
		docColor: text('doc_color'),
		fetchError: text('fetch_error'),
	},
	(t) => [uniqueIndex('company_name_lower_idx').on(sql`lower(${t.name})`)],
);

export const job = sqliteTable('job', {
	id: integer('id').primaryKey(),
	// Never reused, unlike id (SQLite reuses the highest id after a delete): an AI run checks it
	// before saving to the job it started for.
	uid: text('uid').$defaultFn(() => randomUUID()),
	companyId: integer('company_id')
		.notNull()
		.references(() => company.id, { onDelete: 'restrict' }),
	title: text('title').notNull(),
	location: text('location'),
	workMode: text('work_mode', { enum: ['remote', 'hybrid', 'onsite'] }),
	salaryMin: integer('salary_min'),
	salaryMax: integer('salary_max'),
	description: text('description'),
	applyMethod: text('apply_method', { enum: ['email', 'web', 'other'] }),
	applyTarget: text('apply_target'),
	source: text('source'),
	sourceUrl: text('source_url'),
	mustHaves: text('must_haves', { mode: 'json' }).$type<string[]>().notNull().default([]),
	niceToHaves: text('nice_to_haves', { mode: 'json' }).$type<string[]>().notNull().default([]),
	fitScore: integer('fit_score'),
	fitBreakdown: text('fit_breakdown', { mode: 'json' }).$type<FitBreakdown>(),
	fitScoredAt: integer('fit_scored_at'),
	notes: text('notes'),
	/** Tailor's switch: accent this job's resume and cover letter with the company's docColor. */
	useCompanyColor: bool('use_company_color').notNull().default(false),
	statusId: integer('status_id')
		.notNull()
		.references(() => status.id, { onDelete: 'restrict' }),
	createdAt: ms('created_at'),
	updatedAt: ms('updated_at'),
	lastActivityAt: ms('last_activity_at'),
});

export const jobStatusEvent = sqliteTable('job_status_event', {
	id: integer('id').primaryKey(),
	jobId: integer('job_id')
		.notNull()
		.references(() => job.id, { onDelete: 'cascade' }),
	fromStatusId: integer('from_status_id'),
	toStatusId: integer('to_status_id').notNull(),
	at: ms('at'),
	/** `undo`: Undo on a mail item put back the status it had; that move and this one don't count. */
	reason: text('reason', { enum: ['manual', 'applied', 'interview', 'undo'] }).notNull(),
});

export const contact = sqliteTable('contact', {
	id: integer('id').primaryKey(),
	name: text('name').notNull(),
	title: text('title'),
	company: text('company'),
	email: text('email'),
	/** More addresses they confirmed for this person (from replies); matched like `email`. */
	otherEmails: text('other_emails', { mode: 'json' }).$type<string[]>().notNull().default([]),
	phone: text('phone'),
	linkedinUrl: text('linkedin_url'),
	bookingUrl: text('booking_url'),
	notes: text('notes'),
	companyId: integer('company_id').references(() => company.id, { onDelete: 'set null' }),
	createdAt: ms('created_at'),
});

export const jobContact = sqliteTable(
	'job_contact',
	{
		jobId: integer('job_id')
			.notNull()
			.references(() => job.id, { onDelete: 'cascade' }),
		contactId: integer('contact_id')
			.notNull()
			.references(() => contact.id, { onDelete: 'cascade' }),
		role: text('role', { enum: ['recruiter', 'hiring_manager', 'interviewer', 'other'] }),
	},
	(t) => [primaryKey({ columns: [t.jobId, t.contactId] })],
);

export const interaction = sqliteTable('interaction', {
	id: integer('id').primaryKey(),
	contactId: integer('contact_id').references(() => contact.id, { onDelete: 'set null' }),
	jobId: integer('job_id').references(() => job.id, { onDelete: 'set null' }),
	kind: text('kind', { enum: ['call', 'email', 'message', 'meeting', 'note'] }).notNull(),
	channel: text('channel', { enum: INTERACTION_CHANNELS }),
	direction: text('direction', { enum: ['inbound', 'outbound'] }),
	date: text('date').notNull(),
	summary: text('summary').notNull(),
	nextSteps: text('next_steps'),
	/** The Gmail message it came from (spec §7); unique, so a message is attached once. */
	gmailMessageId: text('gmail_message_id').unique(),
	createdAt: ms('created_at'),
});

export const interview = sqliteTable('interview', {
	id: integer('id').primaryKey(),
	jobId: integer('job_id')
		.notNull()
		.references(() => job.id, { onDelete: 'cascade' }),
	round: integer('round'),
	kind: text('kind', {
		enum: ['phone_screen', 'technical', 'portfolio_review', 'onsite', 'final', 'other'],
	}).notNull(),
	startsAt: text('starts_at'),
	durationMin: integer('duration_min'),
	location: text('location'),
	people: text('people'),
	prepNotes: text('prep_notes'),
	/** What they asked you to send or do ("Send updated resume"): the thank-you can answer it. */
	askedFor: text('asked_for'),
	outcome: text('outcome', { enum: ['pending', 'passed', 'rejected', 'cancelled'] })
		.notNull()
		.default('pending'),
	createdAt: ms('created_at'),
	// Never reused, unlike id: stamped on the Calendar event the app creates (spec §10).
	uid: text('uid').$defaultFn(() => randomUUID()),
	/** The linked Google Calendar event: one the app made, or a recruiter's invite it found. */
	calendarEventId: text('calendar_event_id'),
	/** True only for an event the app created; anyone else's is followed, never edited. */
	calendarOwned: integer('calendar_owned', { mode: 'boolean' }).notNull().default(false),
	/** Changed in the app since the last push. */
	calendarDirty: integer('calendar_dirty', { mode: 'boolean' }).notNull().default(false),
	/** Failed pushes in a row; at MAX_PUSH_FAILS the sync stops retrying until the round is edited. */
	calendarFailCount: integer('calendar_fail_count').notNull().default(0),
	/** When the app and the event last agreed (ms). */
	calendarSyncedAt: integer('calendar_synced_at'),
	/**
	 * When the sync cancelled this round because its event was deleted in Calendar (ms); shown
	 * under the round. Cleared when the round is un-cancelled.
	 */
	calendarRemovedAt: integer('calendar_removed_at'),
	updatedAt: integer('updated_at').notNull().default(0),
	/** When the app last changed the time (start or length); conflicts with Calendar use this. */
	timeUpdatedAt: integer('time_updated_at').notNull().default(0),
	/** Evening-before push for this round; null follows the notify settings. */
	remindEvening: integer('remind_evening', { mode: 'boolean' }),
	/** Minutes before the start for the lead push (0 = off); null follows the notify settings. */
	remindMinutes: integer('remind_minutes'),
	/** When the mail check last failed to draft its thank-you (ms): retried once a day, not every run. */
	thankYouFailedAt: integer('thank_you_failed_at'),
});

/** Pushes already sent (reminders), so each goes out once. */
export const pushSent = sqliteTable('push_sent', {
	key: text('key').primaryKey(),
	sentAt: integer('sent_at').notNull(),
});

/** Events the app created for interviews since deleted; the calendar sync deletes them. */
export const calendarRemoval = sqliteTable('calendar_removal', {
	eventId: text('event_id').primaryKey(),
	createdAt: ms('created_at'),
});

/**
 * A question from the calendar sync (Today → From your calendar): "Add round on {date}?" for an
 * invite from a company in the pipeline, or "Was Round n cancelled?" for one you declined. One per
 * event and kind, so an answered or dismissed one isn't asked again.
 */
export const calendarAsk = sqliteTable(
	'calendar_ask',
	{
		id: integer('id').primaryKey(),
		kind: text('kind', { enum: CALENDAR_ASK_KINDS }).notNull(),
		eventId: text('event_id').notNull(),
		jobId: integer('job_id')
			.notNull()
			.references(() => job.id, { onDelete: 'cascade' }),
		/** The round a `cancelled` ask is about. */
		interviewId: integer('interview_id').references(() => interview.id, { onDelete: 'cascade' }),
		title: text('title').notNull().default(''),
		startsAt: text('starts_at').notNull(),
		durationMin: integer('duration_min').notNull(),
		state: text('state', { enum: CALENDAR_ASK_STATES }).notNull().default('open'),
		createdAt: ms('created_at'),
		decidedAt: integer('decided_at'),
	},
	(t) => [uniqueIndex('calendar_ask_event_kind_idx').on(t.eventId, t.kind)],
);

/**
 * Gmail drafts the app made whose rows were closed or deleted without Gmail being reached (a job
 * deleted or closed); the mail check deletes them. Only ever the app's own draft ids.
 */
export const draftRemoval = sqliteTable('draft_removal', {
	gmailDraftId: text('gmail_draft_id').primaryKey(),
	createdAt: ms('created_at'),
});

export const interviewBrief = sqliteTable('interview_brief', {
	interviewId: integer('interview_id')
		.primaryKey()
		.references(() => interview.id, { onDelete: 'cascade' }),
	// Generated by the AI; validated and cited facts only (see the brief module).
	content: text('content', { mode: 'json' }).$type<StoredBrief>().notNull(),
	provider: text('provider').notNull(),
	model: text('model').notNull(),
	inputHash: text('input_hash').notNull(),
	createdAt: ms('created_at'),
});

export const task = sqliteTable('task', {
	id: integer('id').primaryKey(),
	jobId: integer('job_id').references(() => job.id, { onDelete: 'set null' }),
	contactId: integer('contact_id').references(() => contact.id, { onDelete: 'set null' }),
	title: text('title').notNull(),
	dueDate: text('due_date'),
	doneAt: integer('done_at'),
	createdAt: ms('created_at'),
});

// One row per offer (tied to a job) plus at most one "current job" baseline to compare against.
export const offer = sqliteTable(
	'offer',
	{
		id: integer('id').primaryKey(),
		kind: text('kind', { enum: ['offer', 'baseline'] }).notNull(),
		jobId: integer('job_id')
			.unique()
			.references(() => job.id, { onDelete: 'cascade' }),
		label: text('label'),
		baseSalary: integer('base_salary'),
		signingBonus: integer('signing_bonus'),
		bonusTargetPct: real('bonus_target_pct'),
		equityGrant: integer('equity_grant'),
		vestYears: integer('vest_years').notNull().default(4),
		cliffMonths: integer('cliff_months').notNull().default(12),
		matchPct: real('match_pct'),
		matchCap: integer('match_cap'),
		healthPremiumMonthly: integer('health_premium_monthly'),
		ptoDays: integer('pto_days'),
		workMode: text('work_mode', { enum: ['remote', 'hybrid', 'onsite'] }),
		workNote: text('work_note'),
		startDate: text('start_date'),
		answerBy: text('answer_by'),
		notes: text('notes'),
		createdAt: ms('created_at'),
		updatedAt: ms('updated_at'),
	},
	(t) => [
		uniqueIndex('offer_one_baseline_idx').on(t.kind).where(sql`${t.kind} = 'baseline'`),
		check(
			'offer_kind_shape',
			sql`(${t.kind} = 'offer' and ${t.jobId} is not null) or (${t.kind} = 'baseline' and ${t.jobId} is null and ${t.label} is not null)`,
		),
	],
);

// The last "weigh the offers" AI result: a single row, id always 1.
export const offerWeigh = sqliteTable('offer_weigh', {
	id: integer('id').primaryKey(),
	at: ms('at'),
	points: text('points', { mode: 'json' }).$type<WeighPoint[]>().notNull(),
	dropped: integer('dropped').notNull(),
	inputsHash: text('inputs_hash').notNull(),
});

// The last "this week in words" AI result per range and week, keyed `${range}:${weekStart}`.
export const analyticsSummary = sqliteTable('analytics_summary', {
	key: text('key').primaryKey(),
	at: ms('at'),
	paragraphs: text('paragraphs', { mode: 'json' }).$type<string[]>().notNull(),
	dropped: integer('dropped').notNull(),
	inputsHash: text('inputs_hash').notNull(),
});

// The wrap-up offered after accepting a job: what they ticked, and when they said Not now.
export const wrapUp = sqliteTable('wrap_up', {
	id: integer('id').primaryKey(),
	jobId: integer('job_id')
		.notNull()
		.unique()
		.references(() => job.id, { onDelete: 'cascade' }),
	createdAt: ms('created_at'),
	done: text('done', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
	dismissedAt: integer('dismissed_at'),
});

export const application = sqliteTable('application', {
	id: integer('id').primaryKey(),
	jobId: integer('job_id')
		.notNull()
		.unique()
		.references(() => job.id, { onDelete: 'cascade' }),
	date: text('date').notNull(),
	method: text('method'),
	contactInfo: text('contact_info'),
	// The approved versions they sent (spec M3 §11); a deleted version leaves its pin null.
	resumeVersionId: integer('resume_version_id').references(
		(): AnySQLiteColumn => tailoredDocVersion.id,
		{ onDelete: 'set null' },
	),
	coverVersionId: integer('cover_version_id').references(
		(): AnySQLiteColumn => tailoredDocVersion.id,
		{ onDelete: 'set null' },
	),
	answersVersionId: integer('answers_version_id').references(
		(): AnySQLiteColumn => tailoredDocVersion.id,
		{ onDelete: 'set null' },
	),
	// The standard answers Apply showed when no answers version was pinned: a copy of what they
	// could send, since Settings can change later. Null when an answers version was pinned.
	standardAnswers: text('standard_answers', { mode: 'json' }).$type<
		{ label: string; text: string }[]
	>(),
	createdAt: ms('created_at'),
});

const wsText = (name: string) => text(name).notNull().default('');

export const dolActivity = sqliteTable('dol_activity', {
	id: integer('id').primaryKey(),
	type: text('type', { enum: ['employer_contact', 'other'] }).notNull(),
	state: text('state', { enum: ['suggested', 'logged'] }).notNull(),
	date: text('date').notNull(),
	position: wsText('position'),
	employer: wsText('employer'),
	/** Optional: WS 5 (11/26) asks for the employer's name and address; the name is enough. */
	employerAddress: wsText('employer_address'),
	personNameTitle: wsText('person_name_title'),
	method: wsText('method'),
	contactInfo: wsText('contact_info'),
	result: wsText('result'),
	activity: wsText('activity'),
	/**
	 * The section's own pick (shared/ws5.ts `CHOICES`): Resources Used at a career center, Yes or
	 * No to applying at a job fair, or the type of a job test. '' when not given.
	 */
	choice: wsText('choice'),
	/** A job test's Test/exam activity: registered, applied or took it. */
	testActivity: wsText('test_activity'),
	/** The WS 5 (11/26) section (shared/ws5.ts); null takes the default for the row's origin. */
	section: text('section'),
	origin: text('origin', {
		enum: ['application', 'interaction', 'interview', 'manual', 'email', 'review'],
	}).notNull(),
	originId: integer('origin_id'),
	/** The Gmail message an `email` suggestion came from (spec §8). */
	sourceMessageId: text('source_message_id'),
	jobId: integer('job_id').references(() => job.id, { onDelete: 'set null' }),
	loggedAt: integer('logged_at'),
	createdAt: ms('created_at'),
	updatedAt: ms('updated_at'),
});

/** Days whose "Searched for jobs" suggestion (from match reviews) they marked not applicable. */
export const dolReviewDismissed = sqliteTable('dol_review_dismissed', {
	date: text('date').primaryKey(),
});

export const dolWeek = sqliteTable('dol_week', {
	weekStart: text('week_start').primaryKey(),
	collapseRepeats: bool('collapse_repeats').notNull().default(false),
	/** Work was reported on this week's certification: one activity toward the requirement. */
	reportedWork: bool('reported_work').notNull().default(false),
});

export const attachment = sqliteTable('attachment', {
	id: integer('id').primaryKey(),
	dolActivityId: integer('dol_activity_id')
		.notNull()
		.references(() => dolActivity.id, { onDelete: 'restrict' }),
	fileName: text('file_name').notNull(),
	mime: text('mime').notNull(),
	size: integer('size').notNull(),
	storedName: text('stored_name').notNull(),
	createdAt: ms('created_at'),
});

// One row per AI call: counts and timing only, never the prompt or the output.
export const aiRun = sqliteTable('ai_run', {
	id: integer('id').primaryKey(),
	at: ms('at'),
	task: text('task').notNull(),
	provider: text('provider').notNull(),
	model: text('model').notNull(),
	inputTokens: integer('input_tokens').notNull().default(0),
	outputTokens: integer('output_tokens').notNull().default(0),
	durationMs: integer('duration_ms').notNull().default(0),
	outcome: text('outcome', {
		enum: ['ok', 'invalid_output', 'provider_error', 'no_key', 'bad_key'],
	}).notNull(),
});

export const profileFact = sqliteTable('profile_fact', {
	id: integer('id').primaryKey(),
	kind: text('kind', { enum: FACT_KINDS }).notNull(),
	parentId: integer('parent_id').references((): AnySQLiteColumn => profileFact.id, {
		onDelete: 'cascade',
	}),
	company: text('company'),
	title: text('title'),
	text: text('text'),
	startYear: integer('start_year'),
	startMonth: integer('start_month'),
	endYear: integer('end_year'),
	endMonth: integer('end_month'),
	isCurrent: bool('is_current'),
	groupLabel: text('group_label'),
	location: text('location'),
	base: bool('base').notNull().default(false),
	basePosition: integer('base_position'),
	/** A role printed only when tailoring finds it helps the job (or they add it); never on the base resume. */
	onlyWhenRelevant: bool('only_when_relevant').notNull().default(false),
	source: text('source', { enum: FACT_SOURCES }).notNull(),
	/** Created by hand on Profile (including "It's true, add to profile"). Edits and imports never change it. */
	handMade: bool('hand_made').notNull().default(false),
	createdAt: ms('created_at'),
	updatedAt: ms('updated_at'),
});

export const resumeCompany = sqliteTable(
	'resume_company',
	{
		id: integer('id').primaryKey(),
		// Stored as entered, matched ignoring case (upsertCompany); unique ignoring ASCII case.
		name: text('name').notNull(),
		location: text('location'),
		positioning: text('positioning'),
	},
	(t) => [uniqueIndex('resume_company_name_lower').on(sql`lower(${t.name})`)],
);

export const tailoredDoc = sqliteTable(
	'tailored_doc',
	{
		id: integer('id').primaryKey(),
		jobId: integer('job_id')
			.notNull()
			.references(() => job.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: ['resume', 'cover_letter', 'answers'] }).notNull(),
		createdAt: ms('created_at'),
	},
	(t) => [uniqueIndex('tailored_doc_job_kind').on(t.jobId, t.kind)],
);

export const tailoredDocVersion = sqliteTable(
	'tailored_doc_version',
	{
		id: integer('id').primaryKey(),
		// Never reused, unlike id: a PDF render checks it before attaching the file to this version.
		uid: text('uid').$defaultFn(() => randomUUID()),
		docId: integer('doc_id')
			.notNull()
			.references(() => tailoredDoc.id, { onDelete: 'cascade' }),
		n: integer('n').notNull(),
		content: text('content', { mode: 'json' }).notNull(),
		cause: text('cause', { enum: ['ai', 'edit', 'restore'] }).notNull(),
		restoredFrom: integer('restored_from'),
		provider: text('provider'),
		model: text('model'),
		approvedAt: integer('approved_at'),
		pdfStoredName: text('pdf_stored_name'),
		pdfSource: text('pdf_source', { enum: ['gotenberg', 'upload'] }),
		// What the print page and PDF render from, taken when approved, so a later profile, contact
		// or company edit doesn't change what was approved and sent. Null before approval.
		renderSnapshot: text('render_snapshot', { mode: 'json' }),
		createdAt: ms('created_at'),
	},
	(t) => [uniqueIndex('tailored_doc_version_doc_n').on(t.docId, t.n)],
);

/** Each scheduled job's last run (spec §5). Counts and an error message only, never mail content. */
export const scheduleState = sqliteTable('schedule_state', {
	job: text('job').primaryKey(),
	/** When it last ran (ok or error). A skipped run leaves it, so the job runs once Google is back. */
	lastRunAt: integer('last_run_at'),
	/** When that run finished; `every` jobs count their interval from here. */
	lastFinishedAt: integer('last_finished_at'),
	lastOutcome: text('last_outcome', { enum: ['ok', 'error', 'skipped'] }).notNull(),
	lastCounts: text('last_counts', { mode: 'json' })
		.$type<Record<string, number>>()
		.notNull()
		.default({}),
	lastError: text('last_error'),
	/** The last ok run that found something (`foundSomething`), so an empty run doesn't hide it. */
	lastFoundAt: integer('last_found_at'),
	lastFoundCounts: text('last_found_counts', { mode: 'json' }).$type<Record<string, number>>(),
});

/** Sync cursors (Gmail historyId, Calendar syncToken and the like), by key. */
export const syncState = sqliteTable('sync_state', {
	key: text('key').primaryKey(),
	value: text('value').notNull(),
	updatedAt: ms('updated_at'),
});

/** Mail the app read (spec §6–§9). Text is capped at 20,000 characters; attachments are never stored. */
export const mailMessage = sqliteTable('mail_message', {
	id: integer('id').primaryKey(),
	gmailId: text('gmail_id').notNull().unique(),
	threadId: text('thread_id').notNull(),
	kind: text('kind', { enum: ['alert', 'reply', 'sent', 'audit', 'outreach'] }).notNull(),
	fromEmail: text('from_email').notNull(),
	fromName: text('from_name').notNull().default(''),
	to: text('to', { mode: 'json' }).$type<string[]>().notNull().default([]),
	subject: text('subject').notNull().default(''),
	date: ms('date'),
	text: text('text').notNull().default(''),
	jobId: integer('job_id').references(() => job.id, { onDelete: 'set null' }),
	contactId: integer('contact_id').references(() => contact.id, { onDelete: 'set null' }),
	state: text('state', {
		enum: ['new', 'pending', 'done', 'unmatched', 'ignored', 'failed'],
	}).notNull(),
	signal: text('signal'),
	summary: text('summary'),
	error: text('error'),
	/** Outreach only (Ruling 37): what the AI read off it, each field quoted from the message. */
	extract: text('extract', { mode: 'json' }).$type<OutreachExtract>(),
	/** The interview this reply was matched to, when it was about one round. */
	interviewId: integer('interview_id').references(() => interview.id, { onDelete: 'set null' }),
	handledAt: integer('handled_at'),
	/** When planReply read it into proposals (ms). Only planned replies get a card on Today. */
	plannedAt: integer('planned_at'),
	/** Failed AI reads of this reply; at MAX_READ_FAILS it is set to `failed` and not read again. */
	readFails: integer('read_fails').notNull().default(0),
	/** Its attachments' file names ([] for none); null when not known (stored before, or deleted). */
	attachments: text('attachments', { mode: 'json' }).$type<string[]>(),
	/** When the app found it deleted from Gmail while checking its attachments; null otherwise. */
	goneAt: integer('gone_at'),
	/**
	 * When the DOL audit's AI found this row's message (stored by the mail check as another kind)
	 * is not an activity, so a rescan doesn't read it again. Audit rows record that by `state`.
	 */
	auditIgnoredAt: integer('audit_ignored_at'),
	createdAt: ms('created_at'),
});

/** A Greenhouse, Lever or Ashby board they watch. Its roles become matches. */
export const watchedBoard = sqliteTable(
	'watched_board',
	{
		id: integer('id').primaryKey(),
		kind: text('kind', { enum: BOARD_KINDS }).notNull(),
		slug: text('slug').notNull(),
		company: text('company').notNull(),
		url: text('url').notNull(),
		addedAt: ms('added_at'),
		lastCheckedAt: integer('last_checked_at'),
		lastError: text('last_error'),
		lastFailedAt: integer('last_failed_at'),
		openRoles: integer('open_roles').notNull().default(0),
		matching: integer('matching').notNull().default(0),
	},
	(t) => [uniqueIndex('watched_board_kind_slug_idx').on(t.kind, t.slug)],
);

/**
 * A posting from an alert email (spec §6), never a job or DOL row until saved. `key` is the board's
 * job ID where there is one, else `textKey` (normalized company|title|location). Dismissed rows
 * are kept so they never come back.
 */
export const match = sqliteTable(
	'match',
	{
		id: integer('id').primaryKey(),
		key: text('key').notNull().unique(),
		textKey: text('text_key').notNull(),
		boardId: text('board_id'),
		source: text('source', { enum: MATCH_SOURCES }).notNull(),
		title: text('title').notNull(),
		company: text('company').notNull(),
		location: text('location'),
		url: text('url').notNull(),
		quickFit: integer('quick_fit').notNull(),
		why: text('why').notNull().default(''),
		firstSeenAt: ms('first_seen_at'),
		lastSeenAt: ms('last_seen_at'),
		seenCount: integer('seen_count').notNull().default(1),
		mailMessageId: integer('mail_message_id').references(() => mailMessage.id, {
			onDelete: 'set null',
		}),
		state: text('state', { enum: MATCH_STATES }).notNull().default('new'),
		jobId: integer('job_id').references(() => job.id, { onDelete: 'set null' }),
		duplicateJobId: integer('duplicate_job_id').references(() => job.id, { onDelete: 'set null' }),
		/** Null for rows scored before breakdowns existed, until they're rescored. */
		breakdown: text('breakdown', { mode: 'json' }).$type<Breakdown>(),
		outside: integer('outside', { mode: 'boolean' }).notNull().default(false),
		/** What the board said about the work place; null when it didn't say. */
		workplace: text('workplace', { enum: ['remote', 'hybrid', 'onsite'] }),
		/** Plain text from the board; reaches the AI only through readPosting. */
		description: text('description'),
		postedAt: integer('posted_at'),
		pay: text('pay'),
		watchedBoardId: integer('watched_board_id').references(() => watchedBoard.id, {
			onDelete: 'set null',
		}),
		goneAt: integer('gone_at'),
		/** When they saved or dismissed it; null while new or later, and for rows decided before this existed. */
		decidedAt: integer('decided_at'),
		otherSources: text('other_sources', { mode: 'json' })
			.$type<MatchSource[]>()
			.notNull()
			.default(sql`'[]'`),
	},
	(t) => [
		index('match_text_key_idx').on(t.textKey),
		index('match_state_idx').on(t.state),
		index('match_review_idx').on(t.state, t.outside, t.quickFit),
	],
);

/**
 * What a company reply implies (spec §7): never written until they confirm. `payload` depends on
 * `kind` (see PROPOSAL_KINDS in shared/mail).
 */
export const proposal = sqliteTable(
	'proposal',
	{
		id: integer('id').primaryKey(),
		mailMessageId: integer('mail_message_id')
			.notNull()
			.references(() => mailMessage.id, { onDelete: 'cascade' }),
		jobId: integer('job_id')
			.notNull()
			.references(() => job.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: PROPOSAL_KINDS }).notNull(),
		payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		state: text('state', { enum: PROPOSAL_STATES }).notNull().default('open'),
		/** The words in the email that led to this proposal. */
		evidence: text('evidence').notNull().default(''),
		/** What to reverse if an applied proposal is undone; null until applied. */
		undo: text('undo', { mode: 'json' }).$type<Record<string, unknown>>(),
		createdAt: ms('created_at'),
		decidedAt: integer('decided_at'),
	},
	(t) => [index('proposal_state_idx').on(t.state), index('proposal_job_idx').on(t.jobId)],
);

/**
 * A follow-up or thank-you (spec §8). Text is checked by H1 before a Gmail draft is made; the app
 * only ever creates, updates and deletes the Gmail draft it made itself (`gmailDraftId`).
 */
export const draft = sqliteTable(
	'draft',
	{
		id: integer('id').primaryKey(),
		kind: text('kind', { enum: DRAFT_KINDS }).notNull(),
		jobId: integer('job_id')
			.notNull()
			.references(() => job.id, { onDelete: 'cascade' }),
		interviewId: integer('interview_id').references(() => interview.id, { onDelete: 'set null' }),
		contactId: integer('contact_id').references(() => contact.id, { onDelete: 'set null' }),
		state: text('state', { enum: DRAFT_STATES }).notNull(),
		subject: text('subject').notNull(),
		body: text('body').notNull(),
		issues: text('issues', { mode: 'json' }).$type<CheckIssue[]>().notNull().default([]),
		notClaims: text('not_claims', { mode: 'json' }).$type<NotClaim[]>().notNull().default([]),
		gmailDraftId: text('gmail_draft_id'),
		/** The draft message's id, for Open in Gmail; it changes when the draft is updated. */
		gmailMessageId: text('gmail_message_id'),
		/** The thread it replies in, or the thread Gmail gave the new message. */
		gmailThreadId: text('gmail_thread_id'),
		/** Message-ID of the mail it replies to; null for a new message. */
		inReplyTo: text('in_reply_to'),
		/** The last redraft's AI error. */
		error: text('error'),
		/** Their notes on what it should say, given with Redraft; reused by every later redraft. */
		guidance: text('guidance'),
		/** The text is their wording (Edit, or taken from Gmail): Redraft revises it, never starts over. */
		ownText: integer('own_text', { mode: 'boolean' }).notNull().default(false),
		/** The resume version attached to it (its PDF goes with the Gmail draft). */
		resumeVersionId: integer('resume_version_id').references(() => tailoredDocVersion.id, {
			onDelete: 'set null',
		}),
		/** They opened it from the app, or the mail check saw it edited in Gmail (ms; the first time). */
		openedAt: integer('opened_at'),
		/** The mail check found its Gmail draft gone with no sent message yet (ms). */
		goneAt: integer('gone_at'),
		/** Sent, but the app's Gmail draft is still there: they are asked before it is deleted. */
		leftover: text('leftover', { enum: DRAFT_LEFTOVERS }),
		/** Done by their own email, not this draft (a thank-you they wrote themselves). */
		ownEmail: integer('own_email', { mode: 'boolean' }).notNull().default(false),
		/** The sent message that sent it, and when (ms); null when they said so themselves. */
		sentMessageId: text('sent_message_id'),
		sentAt: integer('sent_at'),
		createdAt: ms('created_at'),
		updatedAt: ms('updated_at'),
	},
	(t) => [index('draft_state_idx').on(t.state), index('draft_job_idx').on(t.jobId)],
);

/**
 * A possible DOL activity the audit scan found in Gmail (spec §9). Never a DOL row until they click
 * Add to log; `duplicate` ones matched a row already there (spec §11) and aren't offered.
 */
export const auditCandidate = sqliteTable(
	'audit_candidate',
	{
		id: integer('id').primaryKey(),
		gmailId: text('gmail_id').notNull().unique(),
		kind: text('kind', { enum: AUDIT_KINDS }).notNull(),
		date: text('date').notNull(),
		weekStart: text('week_start').notNull(),
		subject: text('subject').notNull().default(''),
		fromName: text('from_name').notNull().default(''),
		fromEmail: text('from_email').notNull().default(''),
		employer: text('employer').notNull().default(''),
		position: text('position').notNull().default(''),
		method: text('method').notNull().default(''),
		contactInfo: text('contact_info').notNull().default(''),
		companyId: integer('company_id').references(() => company.id, { onDelete: 'set null' }),
		jobId: integer('job_id').references(() => job.id, { onDelete: 'set null' }),
		state: text('state', { enum: AUDIT_STATES }).notNull(),
		dolActivityId: integer('dol_activity_id').references(() => dolActivity.id, {
			onDelete: 'set null',
		}),
		duplicateOf: integer('duplicate_of').references(() => dolActivity.id, {
			onDelete: 'set null',
		}),
		createdAt: ms('created_at'),
	},
	(t) => [index('audit_candidate_week_idx').on(t.weekStart, t.state)],
);

/** One "Ask anything" conversation. */
export const chat = sqliteTable('chat', {
	id: integer('id').primaryKey(),
	title: text('title').notNull(),
	createdAt: ms('created_at'),
	updatedAt: ms('updated_at'),
});

export const chatMessage = sqliteTable(
	'chat_message',
	{
		id: integer('id').primaryKey(),
		chatId: integer('chat_id')
			.notNull()
			.references(() => chat.id, { onDelete: 'cascade' }),
		role: text('role', { enum: ['user', 'assistant'] }).notNull(),
		text: text('text').notNull().default(''),
		sources: text('sources', { mode: 'json' }).$type<ChatSource[]>().notNull().default([]),
		error: text('error').$type<ChatError>(),
		createdAt: ms('created_at'),
	},
	(t) => [index('chat_message_chat_idx').on(t.chatId, t.id)],
);
