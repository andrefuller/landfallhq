// Follow-ups and thank-yous (spec §8): the AI drafts, code checks (H1), and only a clean draft
// with a recipient becomes a Gmail draft. The app never sends; they review and send in Gmail.

import { and, asc, desc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { dateIn, daysBetween } from '../../shared/dates.js';
import {
	BODY_MAX,
	type DraftContact,
	type DraftError,
	type DraftKind,
	type DraftState,
	OPEN_DRAFT_STATES,
	SUBJECT_MAX,
} from '../../shared/drafts.js';
import { unkept } from '../../shared/not-claims.js';
import type { CheckIssue, Resume } from '../../shared/resume.js';
import { applicantName, UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import { serial } from '../ai/serial.js';
import {
	application,
	contact,
	draft,
	draftRemoval,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	status,
	tailoredDocVersion,
} from '../db/schema.js';
import { jobFor } from '../docs/job-text.js';
import type { Gmail } from '../google/gmail.js';
import { setReplyTo, stripQuoted } from '../google/mime.js';
import { google, readTokens } from '../google/oauth.js';
import { GoogleAuthError, GoogleHttpError } from '../google/request.js';
import type { Deps } from '../http/context.js';
import { listFacts } from '../profile/repo.js';
import { readSettings } from '../settings.js';
import { checkContext, checkFree, withoutTechnologies } from '../tailor/check.js';
import { deleteAppDraft } from './delete.js';
import { resumeAttachment } from './resume.js';

type Db = Deps['db'];
export type DraftRow = typeof draft.$inferSelect;

/** A thank-you is drafted only for an interview that ended this recently (no backlog on day one). */
const THANK_YOU_WINDOW_MS = 3 * 86_400_000;
const DEFAULT_DURATION_MIN = 60;
/** A thank-you whose AI call or Gmail save failed is tried again this long after. */
const THANK_YOU_RETRY_MS = 86_400_000;

export const KIND_LABELS: Record<string, string> = {
	phone_screen: 'Phone screen',
	technical: 'Technical',
	portfolio_review: 'Portfolio review',
	onsite: 'Onsite',
	final: 'Final',
	other: 'Other',
};

const later = (a: string | null, b: string | null) =>
	a === null ? b : b === null || a > b ? a : b;
const dayOf = (ms: number, tz: string) => dateIn(new Date(ms).toISOString(), tz);

/**
 * Applied jobs still open whose quiet stretch has reached `followUpDays`. The stretch starts at the
 * latest of: the application, their last outbound email, any inbound interaction, and the last
 * follow-up drafted (so a dismissed one isn't redrafted the next morning). A job with an open
 * follow-up, or `maxFollowUps` follow-ups in any state (dismissed ones too), is never due.
 */
export function dueFollowUps(db: Db, now: number, tz: string): { jobId: number }[] {
	const { followUpDays, maxFollowUps } = readSettings(db).google;
	const today = dayOf(now, tz);
	const applied = db
		.select({ jobId: application.jobId, date: application.date })
		.from(application)
		.innerJoin(job, eq(job.id, application.jobId))
		.innerJoin(status, eq(status.id, job.statusId))
		.where(eq(status.isEnd, false))
		.orderBy(application.jobId)
		.all();
	const out: { jobId: number }[] = [];
	for (const a of applied) {
		const drafts = db
			.select({ state: draft.state, createdAt: draft.createdAt, updatedAt: draft.updatedAt })
			.from(draft)
			.where(and(eq(draft.jobId, a.jobId), eq(draft.kind, 'follow_up')))
			.all();
		if (drafts.some((d) => (OPEN_DRAFT_STATES as readonly string[]).includes(d.state))) continue;
		if (drafts.length >= maxFollowUps) continue;
		const lastDraft = drafts.reduce<string | null>(
			(m, d) => later(m, dayOf(Math.max(d.createdAt, d.updatedAt), tz)),
			null,
		);
		const touches = db
			.select({ date: interaction.date, direction: interaction.direction, kind: interaction.kind })
			.from(interaction)
			.where(eq(interaction.jobId, a.jobId))
			.all()
			.filter(
				(i) => i.direction === 'inbound' || (i.direction === 'outbound' && i.kind === 'email'),
			)
			.reduce<string | null>((m, i) => later(m, i.date), null);
		const since = later(later(a.date, touches), lastDraft) ?? a.date;
		if (daysBetween(since, today) >= followUpDays) out.push({ jobId: a.jobId });
	}
	return out;
}

/**
 * Interviews that ended (start + duration) in the last few days, not cancelled, on a job still
 * open, with no thank-you yet, and not failed in the last day (a failure is tried once a day, not
 * every mail run).
 */
export function dueThankYous(db: Db, now: number): { jobId: number; interviewId: number }[] {
	const rows = db
		.select({
			id: interview.id,
			jobId: interview.jobId,
			startsAt: interview.startsAt,
			durationMin: interview.durationMin,
			failedAt: interview.thankYouFailedAt,
		})
		.from(interview)
		.innerJoin(job, eq(job.id, interview.jobId))
		.innerJoin(status, eq(status.id, job.statusId))
		.where(
			and(
				isNotNull(interview.startsAt),
				ne(interview.outcome, 'cancelled'),
				eq(status.isEnd, false),
			),
		)
		.orderBy(interview.id)
		.all();
	const drafted = new Set(
		db
			.select({ id: draft.interviewId })
			.from(draft)
			.where(and(eq(draft.kind, 'thank_you'), isNotNull(draft.interviewId)))
			.all()
			.map((d) => d.id),
	);
	return rows
		.filter((r) => {
			const start = Date.parse(r.startsAt ?? '');
			if (Number.isNaN(start) || drafted.has(r.id)) return false;
			if (r.failedAt !== null && now - r.failedAt < THANK_YOU_RETRY_MS) return false;
			const end = start + (r.durationMin ?? DEFAULT_DURATION_MIN) * 60_000;
			return end <= now && end > now - THANK_YOU_WINDOW_MS;
		})
		.map((r) => ({ jobId: r.jobId, interviewId: r.id }));
}

type ContactRow = {
	id: number;
	name: string;
	email: string | null;
	otherEmails: string[];
	role: string | null;
};

/** The contact's address: `email`, else the first other address. */
export const emailOf = (c: Pick<ContactRow, 'email' | 'otherEmails'>): string | null =>
	c.email?.trim() || c.otherEmails.find((e) => e.trim())?.trim() || null;

const asRecipient = (c: ContactRow | undefined): DraftContact | null => {
	const email = c ? emailOf(c) : null;
	return c && email ? { id: c.id, name: c.name, email, role: c.role } : null;
};

/** The job's contacts, oldest first. */
export const jobContacts = (db: Db, jobId: number): ContactRow[] =>
	db
		.select({
			id: contact.id,
			name: contact.name,
			email: contact.email,
			otherEmails: contact.otherEmails,
			role: jobContact.role,
		})
		.from(jobContact)
		.innerJoin(contact, eq(contact.id, jobContact.contactId))
		.where(eq(jobContact.jobId, jobId))
		.orderBy(contact.id)
		.all();

/** A contact by id with its role on the job (null when not linked), or undefined. */
export function contactFor(db: Db, jobId: number, contactId: number): DraftContact | null {
	const c = db
		.select({
			id: contact.id,
			name: contact.name,
			email: contact.email,
			otherEmails: contact.otherEmails,
		})
		.from(contact)
		.where(eq(contact.id, contactId))
		.get();
	if (!c) return null;
	const role = jobContacts(db, jobId).find((x) => x.id === contactId)?.role ?? null;
	return asRecipient({ ...c, role });
}

/**
 * Who a draft goes to: a contact with an email, or null. A thank-you goes to the job's
 * interviewer, then its recruiter; a follow-up to the contact of the last email, then the
 * recruiter.
 */
export function recipientFor(db: Db, kind: DraftKind, jobId: number): DraftContact | null {
	const linked = jobContacts(db, jobId);
	const byRole = (role: string) => asRecipient(linked.find((c) => c.role === role && emailOf(c)));
	if (kind === 'thank_you') return byRole('interviewer') ?? byRole('recruiter');
	const last = db
		.select({ contactId: interaction.contactId })
		.from(interaction)
		.where(
			and(
				eq(interaction.jobId, jobId),
				eq(interaction.kind, 'email'),
				isNotNull(interaction.contactId),
			),
		)
		.orderBy(desc(interaction.date), desc(interaction.id))
		.get();
	const fromLast = last?.contactId ? contactFor(db, jobId, last.contactId) : null;
	return fromLast ?? byRole('recruiter');
}

/** The latest mail on the job with this address, from it or to it: the thread to reply in. */
function threadFor(db: Db, jobId: number, email: string) {
	const e = email.toLowerCase();
	return db
		.select({
			gmailId: mailMessage.gmailId,
			threadId: mailMessage.threadId,
			subject: mailMessage.subject,
			fromEmail: mailMessage.fromEmail,
			to: mailMessage.to,
		})
		.from(mailMessage)
		.where(and(eq(mailMessage.jobId, jobId), inArray(mailMessage.kind, ['reply', 'sent'])))
		.orderBy(desc(mailMessage.date), desc(mailMessage.id))
		.all()
		.find((m) => m.fromEmail.toLowerCase() === e || m.to.some((t) => t.toLowerCase() === e));
}

/** The reply subject a draft takes from this thread ("Re: …"), or null for no thread. */
function threadSubject(db: Db, threadId: string | null): string | null {
	if (threadId === null) return null;
	const m = db
		.select({ subject: mailMessage.subject })
		.from(mailMessage)
		.where(eq(mailMessage.threadId, threadId))
		.orderBy(asc(mailMessage.date))
		.get();
	return m ? reSubject(m.subject) : null;
}

const RE = /^\s*((re|fwd?|aw)\s*:\s*)+/i;
/** Subject for comparing: Re:/Fwd: dropped, lowercased, spaces collapsed. */
export const normSubject = (s: string) =>
	s.replace(RE, '').replace(/\s+/g, ' ').trim().toLowerCase();
const reSubject = (s: string) => `Re: ${s.replace(RE, '').trim()}`.slice(0, SUBJECT_MAX);

// ——— The AI ———

export const draftPlan = z.object({
	subject: z.string().max(SUBJECT_MAX),
	body: z.string().max(BODY_MAX),
});

/** Said when their resume PDF goes with the draft: the email mentions it, in their words. */
const ATTACHED_RULE = `Their updated resume is attached to this email. Say so in one short sentence, after the thanks: "As requested, I've attached my updated resume." when the interview's "They asked for" line or their last email show they asked for it, otherwise "I've attached my updated resume." Say nothing else about the resume.`;

/** Their own notes on what to say (Redraft). The facts check still reads the result as usual. */
const GUIDANCE_RULE = `They wrote notes on what this email should say. Follow them: include what they ask for (topics you discussed, people to thank, next steps, tone), within the rules above.`;

/** Their own wording is in the prompt (edited in Gmail or the app): revise it, don't start over. */
const REVISE_RULE = `They already edited this email; their current version is below. Revise it rather than writing a new one: keep their wording, structure and sign-off, and change only what their notes ask for and what the rules above require.`;

/** A thank-you may answer what the round says they asked for, without claiming anything is attached. */
const ASKED_RULE = `The interview lists what they asked for: you may say in one short sentence that they will follow up with anything besides the resume. Never say anything else is attached.`;

export function draftSystem(
	kind: DraftKind,
	signOff: string,
	resumeAttached = false,
	askedFor = false,
	guided = false,
	revising = false,
): string {
	const what =
		kind === 'thank_you'
			? 'a short thank-you email after an interview'
			: 'a short, polite follow-up email asking where the application stands';
	const name = applicantName(signOff);
	const from = name === 'the applicant' ? name : `${name}, the applicant`;
	return `You draft ${what}, from ${from}. They review and send it themselves. ${UNTRUSTED_RULE}
Make no claim about them that isn't in the provided documents (the resume and cover letter they sent): no skill, technology, tool, number, name or achievement that isn't there. When unsure, leave it out.
Under 120 words, plain and direct, no stock phrases. Greet the recipient by first name when one is given, else "Hello,". ${signOff ? `Sign off with "${signOff}".` : 'Sign off without a name.'}${kind === 'thank_you' && askedFor ? `\n${ASKED_RULE}` : ''}${resumeAttached ? `\n${ATTACHED_RULE}` : ''}${guided ? `\n${GUIDANCE_RULE}` : ''}${revising ? `\n${REVISE_RULE}` : ''}
subject: at most ${SUBJECT_MAX} characters. body: plain text, at most ${BODY_MAX} characters.`;
}

/** An approved resume snapshot as plain text: summary, roles and bullets, skills. */
function resumeText(r: Resume): string {
	return [
		r.summary,
		...r.experience.flatMap((c) =>
			c.roles.flatMap((role) => [
				`${role.title}, ${c.company}`,
				...role.bullets.map((b) => `- ${b}`),
			]),
		),
		...r.skills.map((g) => `${g.label}: ${g.skills.join(', ')}`),
		...(r.projects ?? []).map((p) => `Project: ${p.name}. ${p.description}`),
	]
		.filter(Boolean)
		.join('\n');
}

const snapshotOf = (db: Db, versionId: number | null) =>
	versionId === null
		? null
		: (db
				.select({ s: tailoredDocVersion.renderSnapshot })
				.from(tailoredDocVersion)
				.where(eq(tailoredDocVersion.id, versionId))
				.get()?.s ?? null);

/** Everything a draft is about, read once: the prompt and the check both use it. */
function inputsFor(db: Db, jobId: number, interviewId: number | null, recipient: string | null) {
	const j = jobFor(db, jobId);
	if (!j) return null;
	const app = db.select().from(application).where(eq(application.jobId, jobId)).get();
	const resume = snapshotOf(db, app?.resumeVersionId ?? null) as Resume | null;
	const cover = snapshotOf(db, app?.coverVersionId ?? null) as { paragraphs?: string[] } | null;
	const iv =
		interviewId === null
			? undefined
			: db.select().from(interview).where(eq(interview.id, interviewId)).get();
	const lastReply =
		db
			.select({ summary: mailMessage.summary, subject: mailMessage.subject })
			.from(mailMessage)
			.where(and(eq(mailMessage.jobId, jobId), eq(mailMessage.kind, 'reply')))
			.orderBy(desc(mailMessage.date), desc(mailMessage.id))
			.get() ?? null;
	// Every email about the round, oldest first: the invite's details stay in a thank-you even
	// after a newer email (their "next steps") becomes the last one.
	const roundMail = iv
		? db
				.select({ summary: mailMessage.summary, subject: mailMessage.subject })
				.from(mailMessage)
				.where(and(eq(mailMessage.interviewId, iv.id), eq(mailMessage.kind, 'reply')))
				.orderBy(asc(mailMessage.date), asc(mailMessage.id))
				.all()
				.map((m) => m.summary || m.subject)
				.filter(Boolean)
		: [];
	const me = readSettings(db).contact;
	const name = [me.firstName, me.lastName].filter(Boolean).join(' ') || me.name;
	return {
		j,
		app,
		resume,
		cover,
		iv,
		lastReply,
		roundMail,
		recipient,
		name,
		first: me.firstName || name,
	};
}
type Inputs = NonNullable<ReturnType<typeof inputsFor>>;

/**
 * What checkFree may take as "from the job" (Ruling 21): only the draft's own inputs that name
 * people or the role (job title, company, recipient, interview people and kind, their name). Never
 * the posting itself, so a term the job asks for is still a claim they must back. The title is
 * posting text too, so its technologies are dropped: "the Staff Engineer role" passes, but
 * "Senior Rust Engineer" doesn't back "I have shipped Rust services". No dates or numbers: those
 * are masked in the checked text instead (see maskDates).
 */
function contextText(x: Inputs): string {
	return [
		withoutTechnologies(x.j.title),
		x.j.company,
		x.recipient,
		x.iv?.people,
		x.iv ? (KIND_LABELS[x.iv.kind] ?? x.iv.kind) : null,
		x.name,
	]
		.filter((v): v is string => Boolean(v))
		.join('\n');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
	'(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const WEEKDAY = '(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\\s+';
/** An ISO date, or "Oct 30" / "October 30th, 2026", optionally after a weekday. */
const DATE_PHRASE = new RegExp(
	`(?<![\\p{L}\\p{N}])(?:${WEEKDAY})?(?:(\\d{4}-\\d{2}-\\d{2})|${MONTH}\\s+([12]\\d|3[01]|[1-9])(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?)(?![\\p{L}\\p{N}])`,
	'gu',
);
const ROUND = /(?<![\p{L}\p{N}])round\s+(\d+)(?![\p{L}\p{N}])/giu;

/** The dates (YYYY-MM-DD) and round numbers a draft may name without a claim: the job's own. */
export type Masked = { dates: readonly string[]; rounds: readonly number[] };

/** Whether a date phrase names one of `dates`: the ISO day, or its month and day (and year, if given). */
function namesDate(dates: readonly string[], iso?: string, month?: string, d?: string, y?: string) {
	if (iso) return dates.includes(iso);
	const m = MONTHS.indexOf((month ?? '').slice(0, 3).toLowerCase()) + 1;
	const md = `-${String(m).padStart(2, '0')}-${String(Number(d)).padStart(2, '0')}`;
	return dates.some((x) => x.endsWith(md) && (!y || x.startsWith(y)));
}

/**
 * The text with the job's own date phrases (applied, interview days) and its own "Round N" blanked
 * out, so "thanks for Oct 30" isn't a number claim. Any other date or round ("On March 1, 2015 I
 * founded…") stays, and its numbers still need their profile.
 */
export const maskDates = (text: string, keep: Masked) =>
	text
		.replace(DATE_PHRASE, (m, iso, month, d, y) =>
			namesDate(keep.dates, iso, month, d, y) ? ' '.repeat(m.length) : m,
		)
		.replace(ROUND, (m, n) => (keep.rounds.includes(Number(n)) ? ' '.repeat(m.length) : m));

/** The job's application day and its rounds' days and numbers, in `tz`. */
function maskedFor(db: Db, jobId: number, x: Inputs, tz: string): Masked {
	const rounds = db
		.select({ round: interview.round, startsAt: interview.startsAt })
		.from(interview)
		.where(eq(interview.jobId, jobId))
		.all();
	const dates = [
		...(x.app?.date ? [x.app.date] : []),
		...rounds.flatMap((r) => (r.startsAt ? [dateIn(r.startsAt, tz)] : [])),
	];
	return { dates, rounds: rounds.flatMap((r) => (r.round === null ? [] : [r.round])) };
}

/** Their own current version of the email, which Redraft revises. */
type Base = { subject: string; body: string };

function draftPrompt(
	kind: DraftKind,
	x: Inputs,
	guidance: string | null,
	base: Base | null,
): string {
	const parts = [
		`The job:\n${untrusted('job', `Title: ${x.j.title}\nCompany: ${x.j.company}`)}`,
		`Resume they sent:\n${x.resume ? resumeText(x.resume) : '(none on file)'}`,
		`Cover letter they sent:\n${x.cover?.paragraphs?.join('\n\n') || '(none on file)'}`,
	];
	if (x.app) parts.push(`They applied on ${x.app.date}.`);
	if (x.recipient) parts.push(`Recipient: ${untrusted('recipient', x.recipient)}`);
	if (kind === 'thank_you' && x.iv)
		parts.push(
			`The interview:\n${untrusted(
				'interview',
				[
					`Kind: ${KIND_LABELS[x.iv.kind] ?? x.iv.kind}`,
					`People: ${x.iv.people ?? ''}`,
					...(x.iv.askedFor?.trim() ? [`They asked for: ${x.iv.askedFor.trim()}`] : []),
				].join('\n'),
			)}`,
		);
	const last = x.lastReply?.summary || x.lastReply?.subject;
	const round = kind === 'thank_you' ? x.roundMail.filter((m) => m !== last) : [];
	if (round.length)
		parts.push(
			`Earlier emails about this interview, oldest first, summarized:\n${untrusted('round_mail', round.join('\n'))}`,
		);
	if (last) parts.push(`Their last email, summarized:\n${untrusted('last_reply', last)}`);
	if (guidance) parts.push(`Their notes on what this email should say:\n${guidance}`);
	if (base)
		parts.push(`Their current version, to revise:\nSubject: ${base.subject}\n\n${base.body}`);
	return parts.join('\n\n');
}

/** In the shared queue with the other mail AI: one read at a time across the process. */
async function writeDraft(
	deps: Deps,
	kind: DraftKind,
	x: Inputs,
	resumeAttached: boolean,
	guidance: string | null = null,
	base: Base | null = null,
) {
	return serial(() =>
		runAi(deps, 'follow_up', {
			system: draftSystem(
				kind,
				x.first,
				resumeAttached,
				Boolean(x.iv?.askedFor?.trim()),
				Boolean(guidance),
				base !== null,
			),
			prompt: draftPrompt(kind, x, guidance, base),
			schema: draftPlan,
		}),
	);
}

const same = (a: string, b: string) =>
	a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/**
 * What the Gmail draft says now, when it was saved in Gmail since the app last wrote it and its
 * text differs from the app's copy; null when it wasn't changed there (or is gone from Gmail).
 */
export async function gmailVersion(
	gmail: Gmail,
	row: DraftRow,
): Promise<{ subject: string; body: string; messageId: string } | null> {
	if (row.state !== 'in_gmail' || !row.gmailDraftId) return null;
	const messageId = await gmail.draftMessageId(row.gmailDraftId);
	if (!messageId || messageId === row.gmailMessageId) return null;
	const m = await gmail.get(messageId);
	const subject = m.subject.trim();
	const body = stripQuoted(m.text).trim();
	return same(subject, row.subject) && same(body, row.body) ? null : { subject, body, messageId };
}

// ——— Settling: check, then Gmail ———

/**
 * The text H1 checks: the body, and the subject unless it is still the reply subject taken from
 * their thread (Ruling 23: an edited reply subject is their text and is checked).
 */
export function checkedText(
	db: Db,
	d: Pick<DraftRow, 'subject' | 'body' | 'inReplyTo' | 'gmailThreadId'>,
): string {
	const theirs =
		d.inReplyTo !== null &&
		d.gmailThreadId !== null &&
		db
			.select({ subject: mailMessage.subject })
			.from(mailMessage)
			.where(eq(mailMessage.threadId, d.gmailThreadId))
			.all()
			.some((m) => reSubject(m.subject) === d.subject);
	return theirs ? d.body : `${d.subject}\n\n${d.body}`;
}

/** Their From address: the setting, else the connected account. */
export function fromAddress(deps: Deps): string {
	return readSettings(deps.db).google.fromAddress || readTokens(deps)?.email || '';
}

export type DraftChange = Partial<
	Pick<DraftRow, 'subject' | 'body' | 'notClaims' | 'contactId' | 'ownText'>
>;

/**
 * Checks the draft, with `change` applied in memory, and brings Gmail in line: a clean, addressed
 * draft is created (or updated) in Gmail; a blocked or unaddressed one has no Gmail draft (the one
 * this row made is deleted). Nothing is written until Gmail has answered, so a failure leaves the
 * row exactly as it was. H1 fails closed: a draft whose inputs can't be read is blocked.
 *
 * Only an open draft is settled. A draft closed meanwhile (sent or dismissed by mail sync or
 * Dismiss) is left alone: its state is checked again just before the Gmail call and in the final
 * UPDATE, and a Gmail draft made for it in that window is deleted (it is ours). Returns the state
 * the row is in afterwards.
 */
export async function settle(
	deps: Deps,
	gmail: Gmail,
	id: number,
	change: DraftChange = {},
): Promise<DraftState> {
	const { db } = deps;
	const now = (deps.now ?? Date.now)();
	const row = db.select().from(draft).where(eq(draft.id, id)).get();
	if (!row) throw new Error('draft not found');
	if (!isOpenState(row.state)) return row.state;
	const next = { ...row, ...change };
	const to = next.contactId === null ? null : contactFor(db, next.jobId, next.contactId);

	// Before its first Gmail draft, reply in the thread of the last mail with this person: also when
	// a newer one came in since a thread was picked (a blocked draft keeps its thread meanwhile).
	if (to && !next.gmailDraftId) {
		const t = threadFor(db, row.jobId, to.email);
		if (t && (!next.inReplyTo || t.threadId !== next.gmailThreadId)) {
			// Their own subject stays; the one taken from the old thread follows the new one.
			const keepSubject =
				next.inReplyTo !== null && next.subject !== threadSubject(db, next.gmailThreadId);
			let header = '';
			try {
				header = (await gmail.get(t.gmailId)).messageIdHeader;
			} catch (e) {
				if (!(e instanceof GoogleHttpError && e.status === 404)) throw e;
			}
			if (header)
				Object.assign(next, {
					inReplyTo: header,
					gmailThreadId: t.threadId,
					subject: keepSubject ? next.subject : reSubject(t.subject),
				});
		}
	}

	const x = inputsFor(db, next.jobId, next.interviewId, to?.name ?? null);
	const text = checkedText(db, next);
	const issues: CheckIssue[] = x
		? checkFree(
				maskDates(text, maskedFor(db, next.jobId, x, readSettings(db).dol.timeZone)),
				checkContext(listFacts(db), new Date(now)),
				{
					jobText: contextText(x),
				},
			).issues
		: [{ kind: 'uncited' }];
	const blocking = unkept(issues, text, next.notClaims).length > 0;

	// Closed while we read the thread or checked: no Gmail call.
	const closedNow = stateOf(db, id);
	if (!isOpenState(closedNow)) return closedNow;

	let state: DraftState;
	let created: string | null = null;
	if (blocking || !to) {
		if (next.gmailDraftId)
			await deleteAppDraft(db, gmail, next.gmailDraftId, {
				via: 'redraft_blocked',
				draftId: id,
				now,
			});
		Object.assign(next, {
			gmailDraftId: null,
			gmailMessageId: null,
			gmailThreadId: next.inReplyTo ? next.gmailThreadId : null,
		});
		state = blocking ? 'blocked' : 'needs_contact';
	} else {
		// The attached resume goes with it (a file gone from disk leaves it off).
		const attachment = resumeAttachment(deps, next.resumeVersionId);
		const input = {
			from: fromAddress(deps),
			to: [to.email],
			subject: next.subject,
			body: next.body,
			...(attachment ? { attachment } : {}),
			...(next.inReplyTo && next.gmailThreadId
				? { threadId: next.gmailThreadId, inReplyTo: next.inReplyTo }
				: {}),
		};
		let r: Awaited<ReturnType<Gmail['createDraft']>> | null = null;
		if (next.gmailDraftId) {
			try {
				r = await gmail.updateDraft(next.gmailDraftId, input);
			} catch (e) {
				// They deleted it in Gmail meanwhile: make a new one.
				if (!(e instanceof GoogleHttpError && e.status === 404)) throw e;
			}
		}
		if (!r) {
			r = await gmail.createDraft(input);
			created = r.draftId;
		}
		Object.assign(next, {
			gmailDraftId: r.draftId,
			gmailMessageId: r.messageId,
			gmailThreadId: r.threadId,
		});
		state = 'in_gmail';
	}
	const written = db
		.update(draft)
		.set({
			state,
			subject: next.subject,
			body: next.body,
			notClaims: next.notClaims,
			contactId: next.contactId,
			ownText: next.ownText,
			error: null,
			issues,
			gmailDraftId: next.gmailDraftId,
			gmailMessageId: next.gmailMessageId,
			gmailThreadId: next.gmailThreadId,
			inReplyTo: next.inReplyTo,
			updatedAt: now,
		})
		.where(and(eq(draft.id, id), inArray(draft.state, [...OPEN_DRAFT_STATES])))
		.run();
	if (written.changes === 0) {
		// Closed during the Gmail call: the draft we just made must not stay in Gmail. If deleting
		// it fails, the mail check deletes it later; the closed row gets no error.
		if (created)
			await deleteAppDraft(db, gmail, created, {
				via: 'closed_while_writing',
				draftId: id,
				now,
			}).catch((e: unknown) => {
				if (e instanceof GoogleAuthError) throw e;
				db.insert(draftRemoval)
					.values({ gmailDraftId: created, createdAt: now })
					.onConflictDoNothing()
					.run();
			});
		return stateOf(db, id);
	}
	return state;
}

const isOpenState = (s: string): boolean => (OPEN_DRAFT_STATES as readonly string[]).includes(s);
const stateOf = (db: Db, id: number): DraftState =>
	db.select({ state: draft.state }).from(draft).where(eq(draft.id, id)).get()?.state ?? 'dismissed';

const clip = (s: string, max: number) => s.trim().slice(0, max);

/** The job exists and its status is not an end. */
const jobOpen = (db: Db, jobId: number): boolean =>
	db
		.select({ isEnd: status.isEnd })
		.from(job)
		.innerJoin(status, eq(status.id, job.statusId))
		.where(eq(job.id, jobId))
		.get()?.isEnd === false;

/**
 * Drafts a follow-up or thank-you and settles it. 'failed' when the AI or Gmail failed (no row is
 * kept, so the next run tries again); 'skipped' when Google isn't connected or the job is gone.
 * A GoogleAuthError is rethrown so the scheduler stops for this tick.
 */
export async function makeDraft(
	deps: Deps,
	kind: DraftKind,
	jobId: number,
	interviewId?: number,
	/** A resume version to attach (its PDF goes with the Gmail draft). */
	resumeVersionId?: number,
): Promise<DraftState | 'failed' | 'skipped'> {
	const { db } = deps;
	const g = google(deps);
	if (!g) return 'skipped';
	const to = recipientFor(db, kind, jobId);
	const x = inputsFor(db, jobId, interviewId ?? null, to?.name ?? null);
	if (!x) return 'skipped';
	const ai = await writeDraft(deps, kind, x, resumeVersionId !== undefined);
	if (!ai.ok) return 'failed';
	// Closed (or deleted) while the AI wrote: a closed job keeps no draft.
	if (!jobOpen(db, jobId)) return 'skipped';
	const now = (deps.now ?? Date.now)();
	const row = db
		.insert(draft)
		.values({
			kind,
			jobId,
			interviewId: interviewId ?? null,
			contactId: to?.id ?? null,
			resumeVersionId: resumeVersionId ?? null,
			state: 'needs_contact',
			subject: clip(ai.data.subject, SUBJECT_MAX) || 'Following up',
			body: clip(ai.data.body, BODY_MAX),
			createdAt: now,
			updatedAt: now,
		})
		.returning({ id: draft.id })
		.get();
	try {
		return await settle(deps, g.gmail, row.id);
	} catch (e) {
		db.delete(draft).where(eq(draft.id, row.id)).run();
		if (e instanceof GoogleAuthError) throw e;
		return 'failed';
	}
}

/**
 * Drafts being changed now, by id (Ruling 24): PATCH and Redraft each hold it while they run, so
 * two settles can never each create a Gmail draft. 'redraft' shows the card working.
 */
export const busy = new Map<number, 'patch' | 'redraft'>();

/**
 * Writes the draft again (Redraft) in the background. The new text is settled in memory and saved
 * only when that succeeds (their kept flags are cleared, since the text is new); an AI, Google or
 * Gmail failure keeps the old text and state and records the error. The caller holds `busy`.
 */
export async function redraft(deps: Deps, id: number): Promise<void> {
	const { db } = deps;
	busy.set(id, 'redraft');
	// Only on a draft still open: a closed one keeps no error.
	const fail = (error: DraftError) =>
		db
			.update(draft)
			.set({ error, updatedAt: (deps.now ?? Date.now)() })
			.where(and(eq(draft.id, id), inArray(draft.state, [...OPEN_DRAFT_STATES])))
			.run();
	try {
		const row = db.select().from(draft).where(eq(draft.id, id)).get();
		if (!row || !(OPEN_DRAFT_STATES as readonly string[]).includes(row.state)) return;
		const to = row.contactId === null ? null : contactFor(db, row.jobId, row.contactId);
		const x = inputsFor(db, row.jobId, row.interviewId, to?.name ?? null);
		if (!x) return;
		const g = google(deps);
		if (!g) return void fail('google_not_connected');
		// Their own wording is revised, not replaced: what Gmail has now when they changed it there,
		// else the app's copy when it is theirs (Edit, or Use Gmail's version).
		let base: Base | null = row.ownText ? { subject: row.subject, body: row.body } : null;
		try {
			const inGmail = await gmailVersion(g.gmail, row);
			if (inGmail) base = { subject: inGmail.subject, body: inGmail.body };
		} catch (e) {
			return void fail(e instanceof GoogleAuthError ? 'google_reconnect' : 'gmail_failed');
		}
		const ai = await writeDraft(
			deps,
			row.kind,
			x,
			row.resumeVersionId !== null,
			row.guidance,
			base,
		);
		if (!ai.ok) return void fail(ai.error);
		try {
			await settle(deps, g.gmail, id, {
				// A reply keeps their thread's subject.
				subject: row.inReplyTo ? row.subject : clip(ai.data.subject, SUBJECT_MAX),
				body: clip(ai.data.body, BODY_MAX),
				notClaims: [],
				// Revised from their wording, it is still theirs for the next redraft.
				ownText: base !== null,
			});
		} catch (e) {
			fail(e instanceof GoogleAuthError ? 'google_reconnect' : 'gmail_failed');
		}
	} finally {
		busy.delete(id);
	}
}

/**
 * Thank-yous for interviews that ended, one at a time: run with the 10-minute mail check, so a
 * round gets one within a run of its end. A failure is recorded on the interview and tried again a
 * day later (`dueThankYous`). `{ skipped: 1 }` while Google isn't connected.
 */
export async function runThankYous(deps: Deps): Promise<Record<string, number>> {
	if (!google(deps)) return { skipped: 1 };
	const { db } = deps;
	const now = (deps.now ?? Date.now)();
	const counts = { thank_yous: 0, thank_yous_failed: 0 };
	for (const t of dueThankYous(db, now)) {
		const r = await makeDraft(deps, 'thank_you', t.jobId, t.interviewId);
		if (r === 'failed') {
			counts.thank_yous_failed++;
			db.update(interview)
				.set({ thankYouFailedAt: now })
				.where(eq(interview.id, t.interviewId))
				.run();
		} else if (r !== 'skipped') counts.thank_yous++;
	}
	return counts;
}

/**
 * The daily `followups` job: follow-ups for quiet applications, one at a time (thank-yous run with
 * the mail check: `runThankYous`). `{ skipped: 1 }` while Google isn't connected (Ruling 11).
 */
export async function runFollowups(deps: Deps): Promise<Record<string, number>> {
	if (!google(deps)) return { skipped: 1 };
	const { db } = deps;
	const now = (deps.now ?? Date.now)();
	const tz = readSettings(db).dol.timeZone;
	const counts: Record<string, number> = {
		follow_up: 0,
		in_gmail: 0,
		blocked: 0,
		needs_contact: 0,
		failed: 0,
	};
	for (const f of dueFollowUps(db, now, tz)) {
		const r = await makeDraft(deps, 'follow_up', f.jobId);
		if (r === 'skipped') continue;
		if (r !== 'failed') counts.follow_up = (counts.follow_up ?? 0) + 1;
		counts[r] = (counts[r] ?? 0) + 1;
	}
	return counts;
}

/**
 * After a mail check: an app draft still in Gmail moves to the newest email its recipient sent on
 * the job, when that email is in another thread and newer than anything in the draft's thread
 * (they wrote again after the draft was made: "Next Steps" after the invite it was replying to).
 * The draft is read back from Gmail and only its reply headers change, so edits made there stay;
 * its subject follows only while it is still the one taken from the old thread. Returns how many
 * moved. One that fails is left as it was and tried again at the next check.
 */
export async function rethreadDrafts(db: Db, gmail: Gmail, now: number): Promise<number> {
	const open = db
		.select()
		.from(draft)
		.where(and(eq(draft.state, 'in_gmail'), isNotNull(draft.gmailDraftId), isNull(draft.goneAt)))
		.all();
	let moved = 0;
	for (const d of open) {
		if (busy.has(d.id) || !d.gmailDraftId || d.contactId === null) continue;
		const to = contactFor(db, d.jobId, d.contactId);
		if (!to) continue;
		const e = to.email.toLowerCase();
		// Their newest email on the job.
		const t = db
			.select({
				gmailId: mailMessage.gmailId,
				threadId: mailMessage.threadId,
				subject: mailMessage.subject,
				date: mailMessage.date,
				fromEmail: mailMessage.fromEmail,
			})
			.from(mailMessage)
			.where(and(eq(mailMessage.jobId, d.jobId), eq(mailMessage.kind, 'reply')))
			.orderBy(desc(mailMessage.date), desc(mailMessage.id))
			.all()
			.find((m) => m.fromEmail.toLowerCase() === e);
		if (!t || t.threadId === d.gmailThreadId) continue;
		const inThread =
			d.gmailThreadId === null
				? undefined
				: db
						.select({ date: mailMessage.date })
						.from(mailMessage)
						.where(eq(mailMessage.threadId, d.gmailThreadId))
						.orderBy(desc(mailMessage.date))
						.get()?.date;
		if (inThread !== undefined && t.date <= inThread) continue;
		busy.set(d.id, 'patch');
		try {
			const header = (await gmail.get(t.gmailId)).messageIdHeader;
			if (!header) continue;
			const followSubject = d.subject === threadSubject(db, d.gmailThreadId);
			const subject = followSubject ? reSubject(t.subject) : d.subject;
			const current = await gmail.getDraft(d.gmailDraftId);
			const r = await gmail.updateDraftRaw(
				d.gmailDraftId,
				setReplyTo(current.raw, { inReplyTo: header, ...(followSubject ? { subject } : {}) }),
				t.threadId,
			);
			const edited = current.messageId !== d.gmailMessageId;
			db.update(draft)
				.set({
					gmailThreadId: r.threadId,
					gmailMessageId: r.messageId,
					inReplyTo: header,
					subject,
					// Edited in Gmail before this: still counts as opened.
					...(edited ? { openedAt: d.openedAt ?? now } : {}),
					updatedAt: now,
				})
				.where(and(eq(draft.id, d.id), eq(draft.state, 'in_gmail')))
				.run();
			moved++;
		} catch (err) {
			if (!(err instanceof GoogleHttpError)) throw err;
			console.error(`drafts: couldn't move draft ${d.id} to the newer thread: ${err.message}`);
		} finally {
			busy.delete(d.id);
		}
	}
	return moved;
}
