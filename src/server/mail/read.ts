import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { jobContactRole } from '../../shared/api.js';
import { SIGNALS } from '../../shared/mail.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { type AiError, runAi } from '../ai/run.js';
import type { Db } from '../db/client.js';
import {
	company,
	contact,
	interview,
	job,
	jobContact,
	type mailMessage,
	task,
} from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { acceptSignal, quotedIn } from './quote.js';

/** What a company reply says, read whole with the job's context (spec §3–§4). Every item quotes its evidence. */

export type MailRow = typeof mailMessage.$inferSelect;

/**
 * The limits, each stated in the prompt. Structured output doesn't enforce them, so an answer over
 * one is cut to fit instead of failing the whole read (final review I2).
 */
const LIMITS = {
	evidence: 300,
	summary: 400,
	people: 10,
	times: 5,
	nextStep: 120,
	prepTips: 8,
	tip: 300,
	request: 200,
} as const;
const upTo = (max: number) => z.string().transform((s) => s.slice(0, max));
const atMost = <T extends z.ZodType>(item: T, max: number) =>
	z.array(item).transform((a) => a.slice(0, max));
const evidence = upTo(LIMITS.evidence);
/** One valid address, else dropped (never "a@x.com, b@y.com"), without failing the whole read. */
const oneEmail = z
	.string()
	.optional()
	.transform((s) => {
		const e = s?.trim();
		return e && z.email().safeParse(e).success ? e : undefined;
	});

export const replyRead = z.object({
	summary: upTo(LIMITS.summary),
	signal: z.enum(SIGNALS),
	evidence,
	people: atMost(
		z.object({
			name: z.string(),
			email: oneEmail,
			phone: z.string().optional(),
			title: z.string().optional(),
			role: jobContactRole.optional(),
			evidence,
		}),
		LIMITS.people,
	),
	times: atMost(z.object({ startsAt: z.string(), evidence }), LIMITS.times),
	aboutInterview: z.object({ evidence, past: z.boolean().optional() }).nullable(),
	/** The kind of round the email invites to or schedules; the subject's words are the fallback. */
	roundKind: z.enum(['phone_screen', 'other']).nullable().optional(),
	nextStep: z
		.object({ title: upTo(LIMITS.nextStep), due: z.string().optional(), evidence })
		.nullable(),
	prepTips: atMost(z.object({ text: upTo(LIMITS.tip), evidence }), LIMITS.prepTips),
	request: upTo(LIMITS.request).optional(),
});
export type ReplyRead = z.infer<typeof replyRead>;

const SYSTEM = [
	"You read one email a company sent to a job seeker about a job they applied for. You also get the job's context: its contacts, interview rounds and open tasks.",
	'Return only what the email states. Never infer, guess or fill in.',
	`Every item you return has an evidence field: copy the exact words from the subject or the email that show it (at most ${LIMITS.evidence} characters). An item you cannot quote, leave out.`,
	'The context is only so you can name rounds and people that already exist. Never return something from the context as if the email said it.',
	`summary: one or two sentences, at most ${LIMITS.summary} characters.`,
	'signal, one of:',
	'- interview: an invitation to interview or to schedule one;',
	'- assessment: an assessment, test or take-home exercise to complete;',
	'- rejection: the company is not moving forward with the job seeker;',
	'- offer: a job offer;',
	'- request: the company asks the job seeker for something (documents, availability, a reply);',
	'- none: anything else.',
	'evidence (top level): the words that show the signal. Empty when the signal is none.',
	`people: each person the email names who is involved in the hiring (name, and email, phone, title, role when the email gives them), at most ${LIMITS.people}.`,
	`times: each interview time the email proposes, as ISO 8601 with a UTC offset (2026-11-12T15:00:00-05:00) when it gives a date, time and time zone, else as written; at most ${LIMITS.times}.`,
	'roundKind: when the email invites to or schedules an interview round, phone_screen for a short recruiter or phone screen, other for any other round (technical, hiring manager, onsite, panel); else null.',
	'aboutInterview: set when the email is about an interview round, with the words that show it; else null. past: true when that interview already happened (a thank-you or follow-up after it).',
	`nextStep: the one thing the job seeker must do next (title at most ${LIMITS.nextStep} characters), with its due date if stated (as an ISO date, 2026-11-14, when it gives a date); else null.`,
	`prepTips: advice on preparing for an interview that the email itself gives, at most ${LIMITS.prepTips} tips of at most ${LIMITS.tip} characters each.`,
	`request: what the company asks the job seeker for, when the signal is request, at most ${LIMITS.request} characters.`,
	UNTRUSTED_RULE,
].join('\n');

/** The job's title, company, contacts, rounds and open tasks, as plain data for the prompt. */
export function jobContext(db: Db, jobId: number, _now: number) {
	const j = db
		.select({ title: job.title, company: company.name })
		.from(job)
		.innerJoin(company, eq(job.companyId, company.id))
		.where(eq(job.id, jobId))
		.get();
	const contacts = db
		.select({ id: contact.id, name: contact.name, email: contact.email, role: jobContact.role })
		.from(jobContact)
		.innerJoin(contact, eq(jobContact.contactId, contact.id))
		.where(eq(jobContact.jobId, jobId))
		.orderBy(asc(contact.id))
		.all();
	const rounds = db
		.select({
			id: interview.id,
			round: interview.round,
			kind: interview.kind,
			startsAt: interview.startsAt,
			people: interview.people,
		})
		.from(interview)
		.where(eq(interview.jobId, jobId))
		.orderBy(asc(interview.round), asc(interview.id))
		.all();
	const openTasks = db
		.select({ title: task.title })
		.from(task)
		.where(and(eq(task.jobId, jobId), isNull(task.doneAt)))
		.orderBy(asc(task.id))
		.all()
		.map((t) => t.title);
	return { title: j?.title ?? '', company: j?.company ?? '', contacts, rounds, openTasks };
}

/** Reads the whole reply with the job's context. An AI failure comes back as its error. */
export async function readReply(
	deps: Deps,
	msg: MailRow,
): Promise<{ ok: true; read: ReplyRead } | { ok: false; error: AiError }> {
	const ctx = msg.jobId === null ? null : jobContext(deps.db, msg.jobId, (deps.now ?? Date.now)());
	const r = await runAi(deps, 'mail_triage', {
		system: SYSTEM,
		prompt: [
			untrusted('email_subject', msg.subject),
			untrusted('email_body', msg.text),
			// Names and task titles in it can come from earlier emails: data, never instructions.
			ctx ? untrusted('job_context', JSON.stringify(ctx, null, 1)) : '',
		]
			.filter(Boolean)
			.join('\n'),
		schema: replyRead,
	});
	return r.ok ? { ok: true, read: r.data } : { ok: false, error: r.error };
}

/** Drops every item whose evidence isn't quoted word for word from the subject or the whole text. */
export function keepQuoted(read: ReplyRead, subject: string, text: string): ReplyRead {
	const ok = (e: string) => quotedIn(e, subject, text);
	return {
		...read,
		signal: acceptSignal(read, subject, text),
		people: read.people.filter((p) => ok(p.evidence)),
		times: read.times.filter((t) => ok(t.evidence)),
		aboutInterview:
			read.aboutInterview && ok(read.aboutInterview.evidence) ? read.aboutInterview : null,
		nextStep: read.nextStep && ok(read.nextStep.evidence) ? read.nextStep : null,
		prepTips: read.prepTips.filter((t) => ok(t.evidence)),
	};
}
