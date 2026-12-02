import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { OutreachExtract } from '../../shared/mail.js';
import { ollamaReady } from '../ai/ollama.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import { serial } from '../ai/serial.js';
import { linkCompanyId, matchContact } from '../contacts/match.js';
import { contact, job, jobContact, mailMessage } from '../db/schema.js';
import type { MailParts } from '../google/gmail.js';
import { stripQuoted } from '../google/mime.js';
import type { Deps } from '../http/context.js';
import { findOrCreateCompany, startStatusId } from '../jobs/repo.js';
import { readSettings } from '../settings.js';
import { writeInteraction } from './interaction.js';
import { isHiringSystem, isNoReply, type PrefilterCtx, senderDomain } from './prefilter.js';
import { quotedIn } from './quote.js';
import { overAudit } from './sent.js';
import { OPENING } from './triage.js';

/**
 * New outreach (live-check addition, Rulings 37–42): a recruiter writing first, by LinkedIn InMail
 * or by email from someone the app doesn't know yet. Code picks the candidates; the AI reads only
 * those, and they decide on each one. Nothing here changes the message in Gmail.
 */

export const INMAIL_SENDER = 'inmail-hit-reply@linkedin.com';
/** Set once a look-back has run (Ruling 42); cleared to run one again. */
export const OUTREACH_BACKFILL_KEY = 'outreach_backfill';
/** How far the next look-back reads, in days (Ruling 43); 60 when unset. */
export const OUTREACH_DAYS_KEY = 'outreach_backfill_days';
export const BACKFILL_DAYS = 60;

/** `signal` on an ignored outreach row: who set it aside (Ruling 44). */
export const NOT_OUTREACH = 'not_outreach';
/** Not about jobs at all (an account statement, spam): never shown or counted anywhere. */
export const NOT_JOB = 'not_job';
export const DISMISSED = 'dismissed';
/** `signal` on a later message folded into an open card (Ruling 45). */
export const FOLLOW_UP = 'follow_up';
/** Gmail full-text words that narrow the 60-day inbox listing to likely outreach. */
export const BACKFILL_WORDS = '{recruiter recruiting recruit opportunity role position hiring}';

/**
 * Words a recruiter's first message uses, in the subject or opening (Ruling 38). Strong words pass
 * alone; weak ones (sales mail, statements and spam use them too) need a job word beside them.
 */
export const STRONG_WORDS =
	/\b(recruit\w*|headhunt\w*|talent (acquisition|partner)|(role|position|opening) (at|with|for)|open to (new|hearing|a chat|exploring|chat))/i;
export const WEAK_WORDS = /\b(opportunit\w*|hiring|your (background|profile|experience|resume))/i;
/** "Team" is left out: "the Avis team" signs off account mail. */
export const JOB_WORDS =
	/\b(roles?|positions?|jobs?|openings?|careers?|engineer\w*|developers?|engineering|software|candidates?|salary|compensation|interviews?)\b/i;

/** Two signals: a strong word, or a weak word with a job word, anywhere in the subject or opening. */
export function outreachWords(subject: string, opening: string): boolean {
	const hay = `${subject}\n${opening}`;
	return STRONG_WORDS.test(hay) || (WEAK_WORDS.test(hay) && JOB_WORDS.test(hay));
}

/**
 * Subject words only a recruiter uses. Sequencing tools (Gem, Outreach, HubSpot) add an unsubscribe
 * header to one-to-one recruiter mail; with one of these in the subject it isn't a newsletter.
 * "Opportunity" and "hiring" are left out: sales mail and webinars use them too.
 */
export const RECRUITER_SUBJECT =
	/\b(recruit\w*|headhunt\w*|talent (acquisition|partner)|your (background|profile|experience|resume)|(role|position|opening) (at|with|for))/i;

const CALENDAR_SENDER = 'calendar-notification@google.com';
const DIRECT_OPENING = 500;
const MAX_TEXT = 20_000;

export const isInMail = (m: MailParts): boolean => {
	const from = m.from.email.toLowerCase();
	if (!from.endsWith('@linkedin.com')) return false;
	return from === INMAIL_SENDER || m.headers['x-linkedin-class']?.toUpperCase() === 'INMAIL';
};

/** Gmail's bulk-mail headers: precedence bulk, list or junk, a mailing list id, a sender feedback id. */
const isBulk = (h: Record<string, string>) =>
	/^(bulk|list|junk)$/i.test(h.precedence?.trim() ?? '') ||
	h['list-id'] !== undefined ||
	h['feedback-id'] !== undefined;

const FILED_AWAY = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL'];
/** Categories that hold one-to-one recruiter mail sent by sequencing tools, and much else. */
const BULK_CATEGORIES = ['CATEGORY_UPDATES', 'CATEGORY_FORUMS'];

/**
 * The header and label half of outreachVia: 'linkedin' for an InMail, 'email' for a message whose
 * opening still has to be read, null when headers and labels alone rule it out. Reads no text, so
 * the mail check can run it on a metadata read.
 */
export function outreachCandidate(m: MailParts, ctx: PrefilterCtx): 'linkedin' | 'email' | null {
	if (isInMail(m)) return 'linkedin';
	const from = m.from.email.toLowerCase();
	if (FILED_AWAY.some((l) => m.labels.includes(l))) return null;
	if (m.labels.includes('SENT') || ctx.own.has(from) || ctx.alertSenders.has(from)) return null;
	if (from === CALENDAR_SENDER || isNoReply(from) || isHiringSystem(from, ctx.hiringDomains))
		return null;
	// Sequencing tools (Gem, Outreach, HubSpot) send one-to-one recruiter mail with list headers and
	// get filed under Updates: a plainly recruiter subject keeps it.
	const recruiter = RECRUITER_SUBJECT.test(m.subject);
	if (!recruiter) {
		if (m.headers['list-unsubscribe'] !== undefined || isBulk(m.headers)) return null;
		if (BULK_CATEGORIES.some((l) => m.labels.includes(l))) return null;
	}
	const domain = senderDomain(from);
	if (domain === '' || domain === 'linkedin.com' || domain.endsWith('.linkedin.com')) return null;
	return 'email';
}

/** InMail, or a direct first message from someone unknown that reads like a recruiter's. */
export function outreachVia(m: MailParts, ctx: PrefilterCtx): 'linkedin' | 'email' | null {
	const via = outreachCandidate(m, ctx);
	if (via !== 'email') return via;
	return outreachWords(m.subject, m.text.slice(0, DIRECT_OPENING)) ? 'email' : null;
}

// Stops at ? and #: the conversation is the path, so a tracking query on one email can't split it.
const THREAD_LINK = /https:\/\/www\.linkedin\.com\/messaging\/thread\/[^\s<>"?#]+/;

/** The LinkedIn conversation link in an InMail's text, if any, without query or fragment. */
export const linkedInThread = (text: string): string | null => THREAD_LINK.exec(text)?.[0] ?? null;

/**
 * An InMail's own message: what follows LinkedIn's "Reply <link>" header, up to its footer rule.
 * The text as given when that shape isn't there.
 */
export function inmailBody(text: string): string {
	const link = THREAD_LINK.exec(text);
	const start = link ? link.index + link[0].length : 0;
	const rest = text.slice(start);
	const footer = rest.search(/\n-{20,}\s*\n/);
	const body = (footer < 0 ? rest : rest.slice(0, footer)).trim();
	return body || text.trim();
}

/** Stores a candidate once (insert-or-ignore on the Gmail id) for the AI to read. Null if stored. */
export function storeOutreach(
	db: Deps['db'],
	m: MailParts,
	via: 'linkedin' | 'email',
	now: number,
	/** A later message folded into an open card: no AI read, shown with it (Ruling 45). */
	followUp = false,
): number | null {
	const body = via === 'linkedin' ? inmailBody(m.text) : stripQuoted(m.text);
	const link = via === 'linkedin' ? linkedInThread(m.text) : null;
	const values: typeof mailMessage.$inferInsert = {
		gmailId: m.id,
		threadId: m.threadId,
		kind: 'outreach',
		fromEmail: m.from.email,
		fromName: m.from.name,
		to: m.to,
		subject: m.subject,
		date: m.date,
		text: body.slice(0, MAX_TEXT),
		attachments: m.attachments ?? null,
		state: followUp ? 'new' : 'pending',
		signal: followUp ? FOLLOW_UP : null,
		extract: { via, link, company: '', role: '', agency: '', recruiterTitle: '' },
		createdAt: now,
	};
	const row = db
		.insert(mailMessage)
		.values(values)
		.onConflictDoUpdate(overAudit(values))
		.returning({ id: mailMessage.id })
		.get();
	return row?.id ?? null;
}

export const outreachOutput = z.object({
	isOutreach: z.boolean(),
	jobRelated: z.boolean(),
	summary: z.string().max(400),
	company: z.string().max(200),
	role: z.string().max(200),
	agency: z.string().max(200),
	recruiterTitle: z.string().max(200),
});
export type OutreachOutput = z.infer<typeof outreachOutput>;

export const OUTREACH_SYSTEM = [
	'You read one message a recruiter or hiring manager sent to a job seeker who has not applied.',
	'isOutreach: true when it offers or asks about a specific job or hiring for one; false for newsletters, sales pitches, event invitations, or anything else.',
	"jobRelated: true when the message is about jobs, hiring or careers at all (a job board digest, a career event, a recruiting firm's newsletter); false for anything else (account statements, shopping, spam, personal mail).",
	'summary: one or two sentences on the job and what they ask of the job seeker.',
	'company: the hiring company, copied exactly as written. Empty when the message does not name it.',
	'role: the job title, copied exactly as written. Empty when none is given.',
	'agency: the recruiting firm the sender works for, copied exactly as written, when it is not the hiring company. Otherwise empty.',
	'recruiterTitle: the sender’s own job title, copied exactly as written (for example "Senior Recruiter"). Otherwise empty.',
	UNTRUSTED_RULE,
].join('\n');

/** A field only when it is quoted word for word from the subject or opening (Ruling 39). */
const quoted = (v: string, subject: string, opening: string) =>
	quotedIn(v, subject, opening) ? v.trim() : '';

/** Shorter than this, a company or role ("IC", "Co") is a fragment, not a name. IBM and CTO pass. */
const MIN_NAME = 3;
/** A legal suffix alone ("Inc") names no company. */
const LEGAL_ONLY = /^(inc|llc|ltd|corp|corporation|co|group|gmbh|plc)\.?$/i;
/** A company or role, quoted and long enough to be a name. */
const named = (v: string, subject: string, opening: string) => {
	const q = quoted(v, subject, opening);
	return q.length >= MIN_NAME && !LEGAL_ONLY.test(q) ? q : '';
};

export type OutreachResult = 'new' | 'ignored' | 'pending' | 'skipped';

/**
 * Reads one stored candidate that is `pending`: `new` (on Matches for them to decide) or `ignored`
 * when it isn't outreach. Waiting on Ollama or an AI error leaves it `pending` for the next check.
 */
export function readOutreach(
	deps: Deps,
	id: number,
): Promise<{ result: OutreachResult; read: boolean }> {
	return serial(async () => {
		const { db } = deps;
		const row = db.select().from(mailMessage).where(eq(mailMessage.id, id)).get();
		if (row?.kind !== 'outreach' || row.state !== 'pending')
			return { result: 'skipped' as const, read: false };
		const task = readSettings(db).ai.tasks.mail_triage;
		if (task.provider === 'ollama' && !(await ollamaReady(deps, task.model)))
			return { result: 'pending' as const, read: false };

		const opening = row.text.slice(0, OPENING);
		const r = await runAi(deps, 'mail_triage', {
			system: OUTREACH_SYSTEM,
			prompt: `${untrusted('email_subject', row.subject)}\n${untrusted('outreach_message', opening)}`,
			schema: outreachOutput,
		});
		if (!r.ok) {
			db.update(mailMessage).set({ error: r.error }).where(eq(mailMessage.id, id)).run();
			return { result: 'pending' as const, read: true };
		}
		const prior: OutreachExtract = row.extract ?? {
			via: 'email',
			link: null,
			company: '',
			role: '',
			agency: '',
			recruiterTitle: '',
		};
		const extract: OutreachExtract = {
			...prior,
			company: named(r.data.company, row.subject, opening),
			role: named(r.data.role, row.subject, opening),
			agency: quoted(r.data.agency, row.subject, opening),
			recruiterTitle: quoted(r.data.recruiterTitle, row.subject, opening),
		};
		const state = r.data.isOutreach ? 'new' : 'ignored';
		const updated = db
			.update(mailMessage)
			.set({
				summary: r.data.summary,
				extract,
				state,
				// Job mail stays under Not outreach so a wrong call can be moved back; the rest is gone.
				signal: r.data.isOutreach ? null : r.data.jobRelated ? NOT_OUTREACH : NOT_JOB,
				error: null,
			})
			.where(and(eq(mailMessage.id, id), eq(mailMessage.state, 'pending')))
			.returning({ id: mailMessage.id })
			.get();
		return { result: updated ? state : ('skipped' as const), read: true };
	});
}

type Row = typeof mailMessage.$inferSelect;
type Q = Pick<Deps['db'], 'select'>;

/** Who wrote it: every InMail comes from one LinkedIn address, so its sender is the From name. */
export const senderKey = (r: { fromName: string; fromEmail: string }, via: 'linkedin' | 'email') =>
	via === 'linkedin' ? `n:${r.fromName.trim().toLowerCase()}` : `e:${r.fromEmail.toLowerCase()}`;

/**
 * Rows of one conversation: the Gmail thread, or for an InMail also its LinkedIn thread link, since
 * LinkedIn sends each message of a conversation as a Gmail thread of its own.
 */
export const sameConversation = (threadId: string, link: string | null): SQL =>
	link
		? (or(
				eq(mailMessage.threadId, threadId),
				sql`json_extract(${mailMessage.extract}, '$.link') = ${link}`,
			) as SQL)
		: eq(mailMessage.threadId, threadId);

/** The card's first message that the AI read (it carries the extract); a follow-up has none. */
export const cardRow = (group: Row[], picked: Row): Row =>
	group.find((r) => r.signal !== FOLLOW_UP) ?? picked;

/**
 * One recruiter's messages in one conversation, oldest first (Ruling 45): the card's open rows when
 * `states` is ['new'].
 */
export function threadGroup(db: Q, row: Row, states: Row['state'][]): Row[] {
	const via = row.extract?.via ?? 'email';
	const key = senderKey(row, via);
	const link = via === 'linkedin' ? (row.extract?.link ?? null) : null;
	return db
		.select()
		.from(mailMessage)
		.where(and(eq(mailMessage.kind, 'outreach'), sameConversation(row.threadId, link)))
		.orderBy(mailMessage.date, mailMessage.id)
		.all()
		.filter((r) => states.includes(r.state) && senderKey(r, r.extract?.via ?? via) === key);
}

/** The open outreach row `id`, or undefined. */
export const openOutreach = (db: Q, id: number): Row | undefined =>
	db
		.select()
		.from(mailMessage)
		.where(
			and(eq(mailMessage.id, id), eq(mailMessage.kind, 'outreach'), eq(mailMessage.state, 'new')),
		)
		.get();

/** The From name, or the address's local part, for a contact made from outreach. */
const senderName = (r: { fromName: string; fromEmail: string }) =>
	r.fromName.trim() || r.fromEmail.split('@')[0] || r.fromEmail;

/**
 * The contact an earlier InMail from this sender was linked to, when it has the same name and the
 * same non-empty title. An InMail carries no address or profile link (its From is LinkedIn's), so
 * name and title are all there is: the title keeps two people who share a name apart, and only
 * contacts made from or linked to an InMail are considered, never one they typed in.
 */
function inmailContact(tx: Q, name: string, title: string): number | null {
	const want = title.trim().toLowerCase();
	if (!want) return null;
	return (
		tx
			.select({ id: contact.id, name: contact.name, title: contact.title })
			.from(mailMessage)
			.innerJoin(contact, eq(contact.id, mailMessage.contactId))
			.where(
				and(
					sql`json_extract(${mailMessage.extract}, '$.via') = 'linkedin'`,
					sql`lower(trim(${mailMessage.fromName})) = ${name.trim().toLowerCase()}`,
				),
			)
			.orderBy(contact.id)
			.all()
			.find(
				(r) =>
					r.name.trim().toLowerCase() === name.trim().toLowerCase() &&
					r.title?.trim().toLowerCase() === want,
			)?.id ?? null
	);
}

/**
 * The recruiter behind an outreach message: their existing contact (by email for an email, else
 * by name and company, or for an InMail with no agency by name and title), or a new one.
 * `hiring` is the company of the job it lands on.
 */
export function recruiterContact(
	tx: Parameters<typeof findOrCreateCompany>[0],
	row: Row,
	hiring: { id: number; name: string },
	now: number,
): number {
	const x = row.extract;
	const name = senderName(row);
	const recruiterCompany = x?.agency || hiring.name;
	const email = (x?.via ?? 'email') === 'email' ? row.fromEmail.toLowerCase() : undefined;
	// With no agency the company is the job's, which differs per job: the same recruiter writing
	// about two companies' jobs is still one person.
	const inmail =
		x?.via === 'linkedin' && !x.agency ? inmailContact(tx, name, x.recruiterTitle) : null;
	return (
		matchContact(tx, { name, email, company: recruiterCompany }) ??
		inmail ??
		tx
			.insert(contact)
			.values({
				name,
				title: x?.recruiterTitle || null,
				company: recruiterCompany,
				// Linked like a contact made by hand, so it shows its company's logo.
				companyId: x?.agency ? linkCompanyId(tx, recruiterCompany) : hiring.id,
				email: email ?? null,
				notes: x?.link ? `LinkedIn conversation: ${x.link}` : null,
				createdAt: now,
			})
			.returning({ id: contact.id })
			.get().id
	);
}

/**
 * Add (Ruling 40): the job (start status), the recruiter as a contact on it, and the inbound
 * interaction, in one transaction. Null when the outreach isn't open any more.
 */
export function addOutreach(
	db: Deps['db'],
	id: number,
	input: { company: string; title: string },
	tz: string,
	now: number,
): { jobId: number; contactId: number } | null {
	return db.transaction((tx) => {
		const picked = openOutreach(tx, id);
		if (!picked) return null;
		const group = threadGroup(tx, picked, ['new']);
		// The card's first message that the AI read carries the extract; a follow-up has none.
		const row = cardRow(group, picked);
		const x = row.extract;
		const via = x?.via ?? 'email';
		const companyId = findOrCreateCompany(tx, input.company, undefined, []);
		const notes = [row.summary, x?.agency ? `Recruiter from ${x.agency}.` : '']
			.filter(Boolean)
			.join(' ');
		const made = tx
			.insert(job)
			.values({
				companyId,
				title: input.title,
				source: via === 'linkedin' ? 'LinkedIn InMail' : 'Recruiter email',
				sourceUrl: x?.link ?? null,
				notes: notes || null,
				statusId: startStatusId(tx),
				createdAt: now,
				updatedAt: now,
				lastActivityAt: now,
			})
			.returning({ id: job.id })
			.get();
		const contactId = recruiterContact(tx, row, { id: companyId, name: input.company }, now);
		tx.insert(jobContact)
			.values({ jobId: made.id, contactId, role: 'recruiter' })
			.onConflictDoNothing()
			.run();
		for (const r of group) {
			writeInteraction(
				tx,
				{ jobId: made.id, contactId, gmailId: r.gmailId, subject: r.subject, date: r.date, via },
				tz,
				now,
			);
			tx.update(mailMessage)
				.set({ state: 'done', jobId: made.id, contactId })
				.where(eq(mailMessage.id, r.id))
				.run();
		}
		return { jobId: made.id, contactId };
	});
}

/** Dismiss (Ruling 44): the whole card, marked as their choice, so its later messages stay away. */
export function dismissOutreach(db: Deps['db'], id: number): boolean {
	return db.transaction((tx) => {
		const picked = openOutreach(tx, id);
		if (!picked) return false;
		for (const r of threadGroup(tx, picked, ['new']))
			tx.update(mailMessage)
				.set({ state: 'ignored', signal: DISMISSED })
				.where(eq(mailMessage.id, r.id))
				.run();
		return true;
	});
}

/**
 * Move to outreach: one the AI turned down goes back on the list, from Not outreach or from Hidden
 * mail (NOT_JOB, in Settings → Google). False unless the AI turned it down.
 */
export function restoreOutreach(db: Deps['db'], id: number): boolean {
	const done = db
		.update(mailMessage)
		.set({ state: 'new', signal: null })
		.where(
			and(
				eq(mailMessage.id, id),
				eq(mailMessage.kind, 'outreach'),
				eq(mailMessage.state, 'ignored'),
				inArray(mailMessage.signal, [NOT_OUTREACH, NOT_JOB]),
			),
		)
		.returning({ id: mailMessage.id })
		.get();
	return done !== undefined;
}
