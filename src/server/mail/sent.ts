import { and, asc, desc, eq, gte, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { addDays, dateIn, weekOf } from '../../shared/dates.js';
import { type DraftLeftover, OPEN_DRAFT_STATES } from '../../shared/drafts.js';
import type { SkipReason } from '../../shared/mail.js';
import {
	company,
	contact,
	draft,
	interaction,
	interview,
	job,
	mailMessage,
	task,
} from '../db/schema.js';
import { suggestEmail } from '../dol/record.js';
import { busy, type DraftRow } from '../drafts/followups.js';
import { logResumeSent, sentResume } from '../drafts/resume.js';
import type { Gmail, MailParts } from '../google/gmail.js';
import { stripQuoted } from '../google/mime.js';
import type { Deps } from '../http/context.js';
import { draftThreadJob, linkedWith } from './match.js';
import { openJobs, type PrefilterCtx, prefilter } from './prefilter.js';

/**
 * Sent mail (spec §8): what they sent from Gmail. It passes the code prefilter first, so personal
 * mail is skipped unread. Any message to a contact on an open job is an outbound email on the job
 * and a *suggested* DOL row (H2: they confirm it); one in a job's thread to no contact on it is
 * logged on the job only. Mail to a closed job (no open one matches) is only logged on it. A stored sent message that looks like one of their drafts marks that draft
 * sent, whether or not Gmail still lists the draft. Nothing here calls the AI.
 */

type Db = Deps['db'];

export type SentCounts = {
	/** Sent messages recorded on a job (with a suggested DOL row when sent to a contact on it). */
	sent: number;
	drafts_sent: number;
	drafts_dismissed: number;
	/** Rounds whose thank-you was their own email. */
	thank_yous_own: number;
	/** "Send the resume" tasks ticked by a sent email. */
	tasks_ticked: number;
	skipped: number;
} & Partial<Record<`skipped_${SkipReason}`, number>>;

const day = (ms: number, tz: string) => dateIn(new Date(ms).toISOString(), tz);

/** Stored by the mail check already. A row the DOL audit stored doesn't count: it isn't handled. */
export const storedByCheck = (db: Pick<Db, 'select'>, gmailId: string): boolean =>
	db
		.select({ id: mailMessage.id })
		.from(mailMessage)
		.where(and(eq(mailMessage.gmailId, gmailId), ne(mailMessage.kind, 'audit')))
		.get() !== undefined;

/**
 * The conflict clause for the mail check's insert: a row the DOL audit stored first becomes this
 * kind (any other row is left alone, as before). The audit's proof text is kept when the mail check
 * keeps none, and a message the audit found is no activity stays read for a rescan.
 */
export function overAudit(values: typeof mailMessage.$inferInsert) {
	const { gmailId: _id, createdAt: _at, text, ...rest } = values;
	return {
		target: mailMessage.gmailId,
		setWhere: eq(mailMessage.kind, 'audit'),
		set: {
			...rest,
			error: rest.error ?? null,
			// The audit's failed reads are not this kind's.
			readFails: 0,
			text: text ? text : sql`${mailMessage.text}`,
			auditIgnoredAt: sql`case when ${mailMessage.state} = 'ignored' then coalesce(${mailMessage.auditIgnoredAt}, ${mailMessage.createdAt}) else ${mailMessage.auditIgnoredAt} end`,
		},
	};
}

const DAY_MS = 86_400_000;
/** A draft gone from Gmail with no sent message seen is taken as deleted after this long. */
export const GONE_WAIT_MS = DAY_MS;
/** Their own email counts as a round's thank-you when sent this soon after the round ended. */
const OWN_THANKS_MS = 3 * DAY_MS;
const THANKS = /\bthank(s| you)\b/i;
/** Longer than this, an email is about more than thanks. */
const THANKS_MAX_WORDS = 150;
const GREETING = /^\s*(hi|hello|hey|dear|good (morning|afternoon|evening))\b[^.!?\n]{0,40}$/i;
/** A sign-off line ("Thanks," "Best regards,"): where the email ends. */
const SIGN_OFF =
	/^\s*((many )?thanks|thank you|best|best regards|kind regards|regards|cheers|all the best)( again| so much| in advance)?[,.!]*\s*$/i;
/** A sentence that is only thanks ("Thanks!" after a question): a sign-off, not the point. */
const THANKS_ONLY = /^((many )?thanks|thank you)( again| so much| in advance)?[,.!]*$/i;

/**
 * Whether a sent email is mainly a thank-you (rule 4): its own text (quoted history dropped) is
 * short, and thanks is in the subject or in its first two sentences after any greeting. Thanks
 * only at the end of an email about something else doesn't count.
 */
export function mainlyThanks(subject: string, text: string): boolean {
	const own = stripQuoted(text).trim();
	if (own.split(/\s+/).filter(Boolean).length > THANKS_MAX_WORDS) return false;
	if (THANKS.test(subject)) return true;
	const lines = own.split('\n').filter((l) => l.trim());
	if (lines[0] && GREETING.test(lines[0])) lines.shift();
	// Opening with "Thank you!" is the point; the same words later are a sign-off.
	const end = lines.findIndex((l, i) => i > 0 && SIGN_OFF.test(l));
	const body = (end === -1 ? lines : lines.slice(0, end)).join(' ');
	return body
		.split(/(?<=[.!?])\s+/)
		.map((x) => x.trim())
		.filter((x, i) => x && !(i > 0 && THANKS_ONLY.test(x)))
		.slice(0, 2)
		.some((x) => THANKS.test(x));
}

/** A subject's words: Re:/Fwd:/Fw: dropped (repeated), lowercased, punctuation and extra spaces gone. */
const words = (s: string) =>
	s
		.replace(/^\s*((re|fwd?)\s*:\s*)+/i, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]+/gu, ' ')
		.split(/\s+/)
		.filter(Boolean);

/** The same subject once cleaned up, or most of the same words (an edited subject). */
export function similarSubject(a: string, b: string): boolean {
	const x = words(a);
	const y = words(b);
	if (x.join(' ') === y.join(' ')) return true;
	const ys = new Set(y);
	const shared = new Set(x.filter((w) => ys.has(w))).size;
	const all = new Set([...x, ...y]).size;
	return all > 0 && shared / all >= 0.6;
}

type SentLike = { threadId: string; to: string[]; subject: string; date: number };
type DraftLike = Pick<DraftRow, 'gmailThreadId' | 'subject' | 'createdAt' | 'openedAt'>;

/**
 * Whether sent message `m` is draft `d` going out (rule 1): sent after the draft was made, in its
 * thread or to its recipient (`emails`), with a subject like the draft's — or any subject in its
 * thread once they had opened it (they may have rewritten it). Whether Gmail still lists the draft
 * doesn't matter.
 */
export function looksLikeDraft(m: SentLike, d: DraftLike, emails: readonly string[]): boolean {
	if (m.date < d.createdAt) return false;
	const sameThread = d.gmailThreadId !== null && m.threadId === d.gmailThreadId;
	if (!sameThread && !m.to.some((t) => emails.includes(t.toLowerCase()))) return false;
	return (
		similarSubject(m.subject, d.subject) ||
		(sameThread && d.openedAt !== null && m.date >= d.openedAt)
	);
}

/** Every address of the draft's contact, lowercased. */
function emailsOf(db: Pick<Db, 'select'>, contactId: number | null): string[] {
	if (contactId === null) return [];
	const c = db
		.select({ email: contact.email, otherEmails: contact.otherEmails })
		.from(contact)
		.where(eq(contact.id, contactId))
		.get();
	return c
		? [c.email ?? '', ...c.otherEmails].map((e) => e.trim().toLowerCase()).filter(Boolean)
		: [];
}

type Tx = Pick<Db, 'select' | 'insert' | 'update'>;
/** What a run shares: sent messages whose resume already ticked a task. */
export type SentRun = { tz: string; now: number; counts: SentCounts; ticked: Set<string> };

/**
 * Ticks one open task on the job about sending the resume (title says resume and send, email or
 * share), with an Activity line. Never any other task. True when one was ticked.
 */
export function tickResumeTask(tx: Tx, jobId: number, date: string, now: number): boolean {
	const t = tx
		.select({ id: task.id, title: task.title })
		.from(task)
		.where(and(eq(task.jobId, jobId), isNull(task.doneAt)))
		.orderBy(asc(task.id))
		.all()
		.find((x) => /r[eé]sum[eé]/i.test(x.title) && /send|email|share/i.test(x.title));
	if (!t) return false;
	tx.update(task).set({ doneAt: now }).where(eq(task.id, t.id)).run();
	const on = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	});
	tx.insert(interaction)
		.values({
			jobId,
			kind: 'note',
			date,
			summary: `Ticked “${t.title}”: sent ${on}`,
			createdAt: now,
		})
		.run();
	return true;
}

/**
 * Closes the draft as sent (by `sent`, or by them saying so when its id is null). `leftover` keeps
 * the app's Gmail draft and asks them about it; otherwise it is forgotten. Their own email (`own`)
 * logs no resume: the draft's PDF never went.
 */
export function markDraftSent(
	tx: Tx,
	d: DraftRow,
	/** The sent email, and its attachments' file names when known (null: not checked, or gone). */
	sent: { gmailId: string | null; date: number; attachments?: string[] | null },
	o: { leftover?: DraftLeftover | null; own?: boolean },
	run: SentRun,
): void {
	const leftover = o.leftover ?? null;
	tx.update(draft)
		.set({
			state: 'sent',
			sentMessageId: sent.gmailId,
			sentAt: sent.date,
			leftover,
			ownEmail: o.own === true,
			gmailDraftId: leftover ? d.gmailDraftId : null,
			gmailMessageId: leftover ? d.gmailMessageId : null,
			updatedAt: run.now,
		})
		.where(eq(draft.id, d.id))
		.run();
	if (o.own) return;
	run.counts.drafts_sent++;
	const date = day(sent.date, run.tz);
	// Only a resume the sent email really carried: a draft's attachment can be removed before
	// sending, and an email the app can't read says nothing either way.
	const resume = sentResume(tx, d, sent.attachments);
	if (!resume) return;
	logResumeSent(tx, d, resume, date, run.now);
	// Unless that message already ticked a task when it was read.
	if (!(sent.gmailId && run.ticked.has(sent.gmailId)))
		if (tickResumeTask(tx, d.jobId, date, run.now)) run.counts.tasks_ticked++;
}

/**
 * Before reading mail: each of the app's drafts in Gmail is looked up. One gone is marked gone
 * (its sent message may come in this run or a later one); one whose message changed was edited
 * in Gmail, which counts as opened. Returns their sent mail to the people of the newly gone ones,
 * since the draft was made, and how many drafts changed.
 */
export async function scanDrafts(
	db: Db,
	gmail: Gmail,
	run: Pick<SentRun, 'tz' | 'now'>,
	list: (q: string) => Promise<string[]>,
): Promise<{ sentIds: string[]; changed: number }> {
	const open = db
		.select()
		.from(draft)
		.where(and(eq(draft.state, 'in_gmail'), isNotNull(draft.gmailDraftId)))
		.all();
	const sentIds: string[] = [];
	let changed = 0;
	for (const d of open) {
		// Being changed by the app right now: its message id is about to change.
		if (busy.has(d.id) || !d.gmailDraftId) continue;
		const current = await gmail.draftMessageId(d.gmailDraftId);
		if (current === d.gmailMessageId) continue;
		changed++;
		if (current !== null) {
			db.update(draft)
				.set({ openedAt: d.openedAt ?? run.now, gmailMessageId: current })
				.where(and(eq(draft.id, d.id), eq(draft.state, 'in_gmail')))
				.run();
			continue;
		}
		db.update(draft)
			.set({ goneAt: run.now, gmailDraftId: null, gmailMessageId: null, updatedAt: run.now })
			.where(and(eq(draft.id, d.id), eq(draft.state, 'in_gmail')))
			.run();
		const email = emailsOf(db, d.contactId)[0];
		if (email) {
			const since = addDays(day(d.createdAt, run.tz), -1).replaceAll('-', '/');
			sentIds.push(...(await list(`in:sent to:${email} after:${since}`)));
		}
	}
	return { sentIds, changed };
}

/**
 * After the run: each draft in Gmail (or gone from it) that a stored sent message looks like is
 * sent; one still in Gmail keeps its Gmail draft for them to decide on. One gone with no match
 * waits a day for its sent message, then counts as deleted.
 */
export function settleDrafts(db: Db, run: SentRun): void {
	const open = db.select().from(draft).where(eq(draft.state, 'in_gmail')).all();
	for (const d of open) {
		const emails = emailsOf(db, d.contactId);
		const sentAs = db
			.select()
			.from(mailMessage)
			.where(and(eq(mailMessage.kind, 'sent'), gte(mailMessage.date, d.createdAt)))
			.orderBy(asc(mailMessage.date))
			.all()
			.find((m) => looksLikeDraft(m, d, emails));
		if (sentAs) {
			db.transaction((tx) =>
				markDraftSent(
					tx,
					d,
					{ gmailId: sentAs.gmailId, date: sentAs.date, attachments: sentAs.attachments },
					{ leftover: d.gmailDraftId ? 'sent_draft' : null },
					run,
				),
			);
		} else if (
			d.goneAt !== null &&
			d.leftover !== 'own_confirm' &&
			run.now - d.goneAt >= GONE_WAIT_MS
		) {
			db.update(draft)
				.set({ state: 'dismissed', updatedAt: run.now })
				.where(eq(draft.id, d.id))
				.run();
			run.counts.drafts_dismissed++;
		}
	}
}

/**
 * A draft closed with its job (Ruling 33) whose Gmail draft was gone before the app could delete
 * it: they sent it around the time the job closed, or deleted it. Sent mail on a closed job is
 * never read (the prefilter skips it), so its sent copy is looked up here, as for a draft gone from
 * Gmail; the first that looks like the draft marks it sent. True when one did.
 */
export async function settleClosedDraft(
	db: Db,
	gmailDraftId: string,
	run: SentRun,
	list: (q: string) => Promise<string[]>,
	get: (id: string) => Promise<MailParts | null>,
): Promise<boolean> {
	const d = db
		.select()
		.from(draft)
		.where(and(eq(draft.gmailDraftId, gmailDraftId), eq(draft.state, 'dismissed')))
		.get();
	const emails = d ? emailsOf(db, d.contactId) : [];
	if (!d || !emails[0]) return false;
	const since = addDays(day(d.createdAt, run.tz), -1).replaceAll('-', '/');
	const found: MailParts[] = [];
	for (const id of await list(`in:sent to:${emails[0]} after:${since}`)) {
		const m = await get(id);
		if (m && looksLikeDraft(m, d, emails)) found.push(m);
	}
	const m = found.sort((a, b) => a.date - b.date)[0];
	if (!m) return false;
	db.transaction((tx) =>
		markDraftSent(
			tx,
			d,
			{ gmailId: m.id, date: m.date, attachments: m.attachments ?? null },
			{ leftover: null },
			run,
		),
	);
	return true;
}

/**
 * Their own email to someone on the job, mainly thanking them, within 3 days after a round ended,
 * may be that round's thank-you (rule 4): they are asked (`own_confirm`), nothing is closed on its
 * own. With no thank-you yet, one is recorded as sent by their email, pending their answer (no new one
 * is drafted meanwhile); an open app draft keeps waiting to be sent, with the email remembered.
 */
function ownThankYou(
	tx: Tx,
	m: MailParts,
	jobId: number,
	contactId: number | null,
	run: SentRun,
): void {
	if (!mainlyThanks(m.subject, m.text)) return;
	const round = tx
		.select({
			id: interview.id,
			startsAt: interview.startsAt,
			durationMin: interview.durationMin,
		})
		.from(interview)
		.where(
			and(
				eq(interview.jobId, jobId),
				isNotNull(interview.startsAt),
				ne(interview.outcome, 'cancelled'),
			),
		)
		.all()
		.map((r) => ({ id: r.id, end: Date.parse(r.startsAt ?? '') + (r.durationMin ?? 60) * 60_000 }))
		.filter((r) => r.end <= m.date && m.date - r.end <= OWN_THANKS_MS)
		.sort((a, b) => b.end - a.end)[0];
	if (!round) return;
	const ty = tx
		.select()
		.from(draft)
		.where(
			and(
				eq(draft.interviewId, round.id),
				eq(draft.kind, 'thank_you'),
				ne(draft.state, 'dismissed'),
			),
		)
		.orderBy(desc(draft.id))
		.get();
	if (!ty) {
		tx.insert(draft)
			.values({
				kind: 'thank_you',
				jobId,
				interviewId: round.id,
				contactId,
				state: 'sent',
				subject: m.subject.trim() || '(no subject)',
				body: '',
				ownEmail: true,
				leftover: 'own_confirm',
				sentMessageId: m.id,
				sentAt: m.date,
				createdAt: run.now,
				updatedAt: run.now,
			})
			.run();
		run.counts.thank_yous_own++;
		return;
	}
	if (!(OPEN_DRAFT_STATES as readonly string[]).includes(ty.state) || ty.leftover !== null) return;
	// This draft going out: settleDrafts marks it sent.
	if (ty.state === 'in_gmail' && looksLikeDraft(m, ty, emailsOf(tx, ty.contactId))) return;
	// Never closed on a guess: the draft stays to send until they say the email was it.
	tx.update(draft)
		.set({ leftover: 'own_confirm', sentMessageId: m.id, sentAt: m.date, updatedAt: run.now })
		.where(eq(draft.id, ty.id))
		.run();
	run.counts.thank_yous_own++;
}

/**
 * One sent message: prefilter, then the job, the interaction, the DOL suggestion. A resume file
 * on it ticks the job's "send the resume" task; thanks after a round is that round's thank-you.
 * Which draft it sent is settled after the run (settleDrafts), from the stored message.
 */
export function handleSent(
	db: Db,
	m: MailParts,
	ctx: PrefilterCtx,
	run: SentRun,
): 'skipped' | 'done' {
	const { counts, tz, now } = run;
	const kept = prefilter(m, ctx, 'sent');
	if (!kept.keep) {
		counts.skipped++;
		counts[`skipped_${kept.reason}`] = (counts[`skipped_${kept.reason}`] ?? 0) + 1;
		return 'skipped';
	}
	if (storedByCheck(db, m.id)) return 'done';

	const openIds = new Set(openJobs(db).map((j) => j.id));
	const recipients = m.to.map((t) => t.toLowerCase()).filter((t) => !ctx.own.has(t));
	// The job among `ids`: the thread's (their draft or a stored reply), else the one job the
	// recipients are contacts on.
	const jobAmong = (ids: Set<number>): number | null => {
		const threadJob =
			draftThreadJob(db, m.threadId, ids) ??
			db
				.select({ jobId: mailMessage.jobId })
				.from(mailMessage)
				.where(and(eq(mailMessage.threadId, m.threadId), isNotNull(mailMessage.jobId)))
				.all()
				.map((r) => r.jobId)
				.find((id): id is number => id !== null && ids.has(id));
		const byContact = [
			...new Set(
				recipients.flatMap((r) =>
					linkedWith(db, r)
						.filter((l) => ids.has(l.jobId))
						.map((l) => l.jobId),
				),
			),
		];
		return threadJob ?? (byContact.length === 1 ? (byContact[0] ?? null) : null);
	};
	// An open job first; with none, a closed one, so mail sent after a job closed (a thank-you
	// after a rejection) still shows on its activity.
	const openJobId = jobAmong(openIds);
	const closedIds = new Set(
		db
			.select({ id: job.id })
			.from(job)
			.all()
			.map((j) => j.id)
			.filter((id) => !openIds.has(id)),
	);
	const jobId = openJobId ?? jobAmong(closedIds);
	const closed = openJobId === null && jobId !== null;

	const onJob =
		jobId === null
			? []
			: recipients.flatMap((r) =>
					linkedWith(db, r)
						.filter((l) => l.jobId === jobId)
						.map((l) => ({ contactId: l.contactId, email: r })),
				);
	const to = onJob[0] ?? null;
	const threadDraft =
		jobId === null
			? undefined
			: db
					.select({ contactId: draft.contactId })
					.from(draft)
					.where(and(eq(draft.gmailThreadId, m.threadId), eq(draft.jobId, jobId)))
					.get();
	const contactId = to?.contactId ?? threadDraft?.contactId ?? null;

	db.transaction((tx) => {
		if (jobId === null) return;
		const sent: typeof mailMessage.$inferInsert = {
			gmailId: m.id,
			threadId: m.threadId,
			kind: 'sent',
			fromEmail: m.from.email,
			fromName: m.from.name,
			to: m.to,
			subject: m.subject,
			date: m.date,
			// Only what matching needs; the text of their sent mail is not kept.
			text: '',
			attachments: m.attachments ?? null,
			jobId,
			contactId,
			state: 'done',
			createdAt: now,
		};
		tx.insert(mailMessage).values(sent).onConflictDoUpdate(overAudit(sent)).run();
		const added = tx
			.insert(interaction)
			.values({
				jobId,
				contactId,
				kind: 'email',
				channel: 'email',
				direction: 'outbound',
				date: day(m.date, tz),
				summary: m.subject.trim() || '(no subject)',
				gmailMessageId: m.id,
				createdAt: now,
			})
			.onConflictDoNothing({ target: interaction.gmailMessageId })
			.returning({ id: interaction.id })
			.get();
		if (!added) return;
		tx.update(job).set({ lastActivityAt: now }).where(eq(job.id, jobId)).run();
		counts.sent++;
		// A closed job only records the email: no task to tick, no thank-you to close, and no DOL
		// suggestion (rule 4).
		if (closed) return;
		// Their resume went with it: an application to the employer (WS 5's "Submitted a job
		// application and/or resume"), not just an email.
		const resumeSent = m.files?.some((f) => /r[eé]sum[eé]/i.test(f)) ?? false;
		if (to !== null) {
			// Rule 6: their resume went to someone on the job.
			if (resumeSent && tickResumeTask(tx, jobId, day(m.date, tz), now)) {
				counts.tasks_ticked++;
				run.ticked.add(m.id);
			}
			ownThankYou(tx, m, jobId, contactId, run);
		}
		// A DOL employer contact needs someone at the employer: a recipient who is a contact on
		// this job. Mail in the job's thread to anyone else is logged on the job only.
		if (to === null) return;
		const j = tx
			.select({ title: job.title, company: company.name })
			.from(job)
			.innerJoin(company, eq(company.id, job.companyId))
			.where(eq(job.id, jobId))
			.get();
		const person =
			contactId === null
				? undefined
				: tx
						.select({ name: contact.name, title: contact.title })
						.from(contact)
						.where(eq(contact.id, contactId))
						.get();
		// Folded into that day's entry for the employer, or the week's email suggestion (rules 1-2).
		const date = day(m.date, tz);
		suggestEmail(
			tx,
			{
				type: 'employer_contact',
				state: 'suggested',
				date,
				position: j?.title ?? '',
				employer: j?.company ?? '',
				personNameTitle: person ? person.name + (person.title ? `, ${person.title}` : '') : '',
				method: 'Email',
				contactInfo: to.email,
				...(resumeSent ? { section: 'application', result: 'Waiting for response' } : {}),
				origin: 'email',
				originId: added.id,
				jobId,
				sourceMessageId: m.id,
			},
			{
				note: resumeSent
					? 'resume sent'
					: mainlyThanks(m.subject, m.text)
						? 'thank-you sent'
						: 'follow-up email',
				week: weekOf(date),
			},
			now,
		);
	});
	return 'done';
}
