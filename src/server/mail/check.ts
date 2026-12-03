import { and, asc, eq } from 'drizzle-orm';
import { dateIn } from '../../shared/dates.js';
import type { SkipReason } from '../../shared/mail.js';
import type { Posting } from '../../shared/matches.js';
import { extractAlert } from '../alerts/extract.js';
import { storePostings } from '../alerts/matches.js';
import { parseLinkedIn } from '../alerts/parse-linkedin.js';
import { draft, draftRemoval, mailMessage, syncState } from '../db/schema.js';
import { deleteAppDraft } from '../drafts/delete.js';
import { rethreadDrafts } from '../drafts/followups.js';
import type { Gmail, MailParts } from '../google/gmail.js';
import { stripQuoted } from '../google/mime.js';
import { GoogleAuthError, GoogleHttpError } from '../google/request.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import { writeInteraction } from './interaction.js';
import { matchMessage, matchRun } from './match.js';
import {
	BACKFILL_DAYS,
	BACKFILL_WORDS,
	DISMISSED,
	INMAIL_SENDER,
	linkedInThread,
	OUTREACH_BACKFILL_KEY,
	OUTREACH_DAYS_KEY,
	outreachCandidate,
	outreachVia,
	readOutreach,
	sameConversation,
	storeOutreach,
} from './outreach.js';
import { prefilter, prefilterCtx } from './prefilter.js';
import { currentOf, finishProgress, startProgress, updateProgress } from './progress.js';
import {
	handleSent,
	overAudit,
	type SentCounts,
	type SentRun,
	scanDrafts,
	settleClosedDraft,
	settleDrafts,
	storedByCheck,
} from './sent.js';
import { triageReply } from './triage.js';

/**
 * The mail check (spec §6, §7): one pass over new mail. Alerts go to the alert half; everything
 * else passes the code prefilter, and only a reply matched to an open job is stored and read by
 * the AI. Sent mail (spec §8, `sent.ts`) passes the prefilter in 'sent' mode, marks their drafts
 * sent and suggests DOL rows; a draft gone from Gmail without a sent message waits a day for one,
 * then is dismissed.
 *
 * - No cursor (first check): alerts from the last 7 days. With a cursor: Gmail history since it,
 *   or the last 2 days when Gmail has expired it.
 * - An alert parsed into postings is stored, then archived. One that doesn't parse is `failed`
 *   and stays in the Inbox. One waiting on Ollama is `pending` and retried every check.
 * - While new matches are paused, a new alert is stored `pending` unread: not parsed, archived
 *   or changed in Gmail, and pending ones aren't retried. The first check after Resume reads them.
 * - The cursor moves only after every message was handled, so a failure mid-run rereads them;
 *   an alert already stored is never counted twice.
 */

export const HISTORY_KEY = 'gmail_history_id';
/** When the last mail check finished (ms), for reading replies after an expired cursor. */
export const LAST_CHECK_KEY = 'mail_last_check';
const MAX_TEXT = 20_000;

export type AlertCounts = { parsed: number; archived: number; failed: number; pending: number };
/**
 * Replies: stored on a job, sent to Unmatched, triaged, left pending (Ollama down or an AI error), or failed after repeated failed reads.
 * `skipped` is the prefilter's total and `skipped_<reason>` each reason's (Ruling 11).
 */
export type MailCounts = AlertCounts &
	SentCounts & {
		replies: number;
		unmatched: number;
		triaged: number;
		replies_pending: number;
		/** Replies set to `failed` this run: their MAX_READ_FAILS-th failed read. */
		replies_failed: number;
		skipped: number;
		/** New outreach stored for them to decide on, and read by the AI (Rulings 37–42). */
		outreach: number;
		outreach_pending: number;
		/** Later messages folded into a card they haven't decided on. */
		outreach_followups: number;
	} & Partial<Record<`skipped_${SkipReason}`, number>>;

type Db = Deps['db'];

const quoted = (s: string) => `"${s.replace(/"/g, '')}"`;

async function listAll(gmail: Gmail, q: string): Promise<string[]> {
	const ids: string[] = [];
	let page: string | undefined;
	do {
		const r = await gmail.list(q, page);
		ids.push(...r.ids.map((i) => i.id));
		page = r.next;
	} while (page);
	return ids;
}

function readCursor(db: Db): string | null {
	return db.select().from(syncState).where(eq(syncState.key, HISTORY_KEY)).get()?.value ?? null;
}

function writeState(db: Db, key: string, value: string, now: number) {
	db.insert(syncState)
		.values({ key, value, updatedAt: now })
		.onConflictDoUpdate({ target: syncState.key, set: { value, updatedAt: now } })
		.run();
}
const writeCursor = (db: Db, value: string, now: number) => writeState(db, HISTORY_KEY, value, now);

/** Inbox mail a reply listing considers; categories are skipped by Gmail and again by the prefilter. */
export const REPLY_Q = 'in:inbox -category:promotions -category:social';
const MAX_GAP_DAYS = 30;

/** `newer_than:2d` on a first run, else `after:yyyy/mm/dd` of the last finished check (≤ 30 days back). */
function replyWindow(db: Db, first: boolean, now: number, tz: string): string {
	if (first) return 'newer_than:2d';
	const last = Number(
		db.select().from(syncState).where(eq(syncState.key, LAST_CHECK_KEY)).get()?.value ?? Number.NaN,
	);
	const floor = now - MAX_GAP_DAYS * 86_400_000;
	const since = Number.isFinite(last) ? Math.max(last, floor) : floor;
	// Gmail reads the date in Pacific time, not their zone, so start a day early: messages already
	// stored are skipped by their Gmail id, and a missed day can't be got back.
	return `after:${day(since - 86_400_000, tz).replaceAll('-', '/')}`;
}

/**
 * The message, or null when Gmail no longer has it (deleted since it was added). `meta` reads
 * only its labels and headers (text '').
 */
async function getOrGone(gmail: Gmail, id: string, meta = false): Promise<MailParts | null> {
	try {
		return await (meta ? gmail.getMeta(id) : gmail.get(id));
	} catch (e) {
		if (e instanceof GoogleHttpError && e.status === 404) return null;
		throw e;
	}
}

const isLinkedIn = (email: string) => email.endsWith('@linkedin.com');

/**
 * Deletes the app's own Gmail drafts queued when their job was deleted or closed (Ruling 33).
 * Gone already (404) counts as done; any other failure keeps it queued for the next check. A
 * closed job's draft already gone may have been sent: its sent copy marks it sent.
 */
async function removeDrafts(db: Db, gmail: Gmail, run: SentRun): Promise<void> {
	for (const { gmailDraftId } of db.select().from(draftRemoval).all()) {
		try {
			// Gone already counts as done; one that was sent is kept, and done too.
			const outcome = await deleteAppDraft(db, gmail, gmailDraftId, {
				via: 'job_closed',
				now: Date.now(),
			});
			if (outcome === 'already_gone')
				await settleClosedDraft(
					db,
					gmailDraftId,
					run,
					(q) => listAll(gmail, q),
					(id) => getOrGone(gmail, id),
				);
		} catch (e) {
			if (e instanceof GoogleAuthError) throw e;
			continue;
		}
		db.update(draft)
			.set({ gmailDraftId: null })
			.where(and(eq(draft.gmailDraftId, gmailDraftId), eq(draft.state, 'dismissed')))
			.run();
		db.delete(draftRemoval).where(eq(draftRemoval.gmailDraftId, gmailDraftId)).run();
	}
}

/** The mail check or Check on open, while one runs: the two never run together. */
let held: Promise<unknown> | null = null;
async function exclusive<T>(f: () => Promise<T>): Promise<T> {
	while (held) await held.catch(() => {});
	const p = f();
	held = p;
	try {
		return await p;
	} finally {
		if (held === p) held = null;
	}
}

export async function checkMail(deps: Deps, gmail: Gmail): Promise<MailCounts> {
	const now = () => (deps.now ?? Date.now)();
	return exclusive(async () => {
		let counts: MailCounts | null = null;
		try {
			counts = await check(deps, gmail);
			return counts;
		} finally {
			finishProgress('check', counts, now());
		}
	});
}

/** When Check on open last ran (ms). */
export const SENT_SYNC_KEY = 'sent_sync_at';
const SENT_SYNC_EVERY_MS = 60_000;

/**
 * Check on open (rule 5): only the sent-mail half of the mail check, when Today or a job opens.
 * Their sent mail since the oldest open draft (a day early, as Gmail reads dates in Pacific time) is
 * read, and drafts settled as the mail check would. At most once a minute, and never while the
 * mail check runs. `changed` counts what it changed, so the page knows to reload.
 */
export async function syncSent(
	deps: Deps,
	gmail: Gmail,
): Promise<{ changed: number } | { skipped: 'recent' | 'busy' }> {
	const { db } = deps;
	const at = (deps.now ?? Date.now)();
	if (held) return { skipped: 'busy' };
	const last = Number(
		db.select().from(syncState).where(eq(syncState.key, SENT_SYNC_KEY)).get()?.value,
	);
	if (Number.isFinite(last) && at - last < SENT_SYNC_EVERY_MS) return { skipped: 'recent' };
	writeState(db, SENT_SYNC_KEY, String(at), at);
	return exclusive(async () => {
		const tz = readSettings(db).dol.timeZone;
		const counts: SentCounts = {
			sent: 0,
			drafts_sent: 0,
			drafts_dismissed: 0,
			thank_yous_own: 0,
			tasks_ticked: 0,
			skipped: 0,
		};
		const run: SentRun = { tz, now: at, counts, ticked: new Set() };
		const scan = await scanDrafts(db, gmail, run, (q) => listAll(gmail, q));
		const oldest = db
			.select({ createdAt: draft.createdAt })
			.from(draft)
			.where(eq(draft.state, 'in_gmail'))
			.orderBy(asc(draft.createdAt))
			.get()?.createdAt;
		const since = day(Math.min(oldest ?? at, at) - 86_400_000, tz).replaceAll('-', '/');
		const ctx = prefilterCtx(deps);
		for (const id of new Set([
			...scan.sentIds,
			...(await listAll(gmail, `in:sent after:${since}`)),
		])) {
			if (storedByCheck(db, id)) continue;
			const m = await getOrGone(gmail, id);
			if (m) handleSent(db, m, ctx, run);
		}
		settleDrafts(db, run);
		return {
			changed:
				scan.changed +
				counts.sent +
				counts.drafts_sent +
				counts.drafts_dismissed +
				counts.thank_yous_own +
				counts.tasks_ticked,
		};
	});
}

async function check(deps: Deps, gmail: Gmail): Promise<MailCounts> {
	const { db } = deps;
	const now = () => (deps.now ?? Date.now)();
	const settings = readSettings(db);
	const g = settings.google;
	const tz = settings.dol.timeZone;
	const senders = g.alertSenders.map((s) => s.toLowerCase());
	const label = g.alertLabel.trim();
	const paused = settings.matches.paused;
	const counts: MailCounts = {
		parsed: 0,
		archived: 0,
		failed: 0,
		pending: 0,
		replies: 0,
		unmatched: 0,
		triaged: 0,
		replies_pending: 0,
		replies_failed: 0,
		skipped: 0,
		outreach: 0,
		outreach_pending: 0,
		outreach_followups: 0,
		sent: 0,
		drafts_sent: 0,
		drafts_dismissed: 0,
		thank_yous_own: 0,
		tasks_ticked: 0,
	};
	const run: SentRun = { tz, now: now(), counts, ticked: new Set() };
	startProgress('check', 0);
	await removeDrafts(db, gmail, run);

	// The alert query: from an alert sender, or carrying the alert label.
	const from = senders.length ? `from:(${senders.join(' OR ')})` : '';
	const labelQ = label ? `label:${quoted(label)}` : '';
	const alertQ = from && labelQ ? `{${from} ${labelQ}}` : from || labelQ;
	const recent = async (days: number) =>
		alertQ ? listAll(gmail, `${alertQ} newer_than:${days}d`) : [];

	const ids: string[] = [];
	const labelled = new Set<string>();
	let next: string;
	const cursor = readCursor(db);
	// Before history: a draft gone by now was sent (or deleted) before the history we read.
	const { sentIds } = await scanDrafts(db, gmail, run, (q) => listAll(gmail, q));
	ids.push(...sentIds);
	// Alerts and their sent mail are always read whole; everything else is read as metadata first,
	// and in full only when a decision needs its text (most of it is dropped on headers alone).
	const whole = new Set<string>(sentIds);
	const h = cursor === null ? null : await gmail.history(cursor);
	if (h === null || h === 'expired') {
		// Taken before listing, so nothing that arrives meanwhile is missed.
		next = (await gmail.profile()).historyId;
		const listed = await recent(h === null ? 7 : 2);
		ids.push(...listed);
		for (const id of listed) whole.add(id);
		if (labelQ) for (const id of listed) labelled.add(id);
		// Replies: the last 2 days on a first run; after a gap, everything since the last check
		// (at most 30 days). Each one still goes through the prefilter.
		const window = replyWindow(db, h === null, now(), tz);
		ids.push(...(await listAll(gmail, `${REPLY_Q} ${window}`)));
		// After a gap, what they sent meanwhile too (a first run has no drafts or sent mail to see).
		if (h === 'expired')
			for (const id of await listAll(gmail, `in:sent ${window}`)) {
				whole.add(id);
				ids.push(id);
			}
		// InMails often sit under Social, which the reply listing leaves out (Ruling 38).
		ids.push(...(await listAll(gmail, `from:${INMAIL_SENDER} ${window}`)));
	} else {
		next = h.historyId;
		ids.push(...h.added);
		// History says only that a message was added; the label is a name Gmail lists by query.
		// Ids already stored are skipped: handled alerts stay as they left them, and pending ones are
		// retried below anyway.
		if (labelQ) {
			for (const id of await listAll(gmail, `${labelQ} newer_than:2d`)) {
				if (
					db
						.select({ id: mailMessage.id })
						.from(mailMessage)
						.where(eq(mailMessage.gmailId, id))
						.get()
				)
					continue;
				labelled.add(id);
				whole.add(id);
				ids.push(id);
			}
		}
	}
	// The first look-back for outreach (Ruling 42): these only go down the outreach path.
	const outreachOnly = new Set<string>();
	const backfill =
		db.select().from(syncState).where(eq(syncState.key, OUTREACH_BACKFILL_KEY)).get() === undefined;
	if (backfill) {
		const listed = new Set(ids);
		const days =
			Number(
				db.select().from(syncState).where(eq(syncState.key, OUTREACH_DAYS_KEY)).get()?.value,
			) || BACKFILL_DAYS;
		const since = `newer_than:${days}d`;
		for (const q of [
			`from:${INMAIL_SENDER} ${since}`,
			`in:inbox -category:promotions ${since} ${BACKFILL_WORDS}`,
		])
			for (const id of await listAll(gmail, q))
				if (!listed.has(id)) {
					outreachOnly.add(id);
					ids.push(id);
				}
	}
	// Alerts waiting on Ollama (or on Resume) from earlier checks; left waiting while paused.
	if (!paused)
		for (const r of db
			.select({ gmailId: mailMessage.gmailId })
			.from(mailMessage)
			.where(and(eq(mailMessage.kind, 'alert'), eq(mailMessage.state, 'pending')))
			.all()) {
			whole.add(r.gmailId);
			ids.push(r.gmailId);
		}

	// Replies waiting on Ollama from earlier checks, oldest first. Their text is stored.
	const waiting = db
		.select()
		.from(mailMessage)
		.where(and(eq(mailMessage.kind, 'reply'), eq(mailMessage.state, 'pending')))
		.orderBy(asc(mailMessage.date), asc(mailMessage.id))
		.all();
	const waitingOutreach = db
		.select({
			id: mailMessage.id,
			fromName: mailMessage.fromName,
			fromEmail: mailMessage.fromEmail,
			date: mailMessage.date,
		})
		.from(mailMessage)
		.where(and(eq(mailMessage.kind, 'outreach'), eq(mailMessage.state, 'pending')))
		.orderBy(asc(mailMessage.date), asc(mailMessage.id))
		.all();
	const unique = [...new Set(ids)];
	const progress = { done: 0, skipped: 0, read: 0, found: 0 };
	startProgress('check', waiting.length + waitingOutreach.length + unique.length);
	const step = (patch: Partial<typeof progress> = {}) => {
		Object.assign(progress, patch);
		updateProgress('check', progress);
	};
	const triage = async (rowId: number) => {
		const t = await triageReply(deps, rowId);
		if (t.read) step({ read: progress.read + 1 });
		if (t.result === 'done') counts.triaged++;
		if (t.result === 'pending') counts.replies_pending++;
		if (t.result === 'failed') counts.replies_failed++;
	};

	const readNew = async (rowId: number) => {
		const r = await readOutreach(deps, rowId);
		if (r.read) step({ read: progress.read + 1 });
		if (r.result === 'new') {
			counts.outreach++;
			step({ found: progress.found + 1 });
		}
		if (r.result === 'pending') counts.outreach_pending++;
	};

	// One at a time: AI mail work never runs in parallel on the CPU.
	for (const row of waiting) {
		updateProgress('check', { current: currentOf(row.fromName, row.fromEmail, day(row.date, tz)) });
		await triage(row.id);
		step({ done: progress.done + 1 });
	}
	for (const row of waitingOutreach) {
		updateProgress('check', { current: currentOf(row.fromName, row.fromEmail, day(row.date, tz)) });
		await readNew(row.id);
		step({ done: progress.done + 1 });
	}

	/**
	 * A recruiter's first message. A later one in a thread already on a job is a reply on that job
	 * (Ruling 41); otherwise it waits on Matches for them to decide.
	 */
	const outreach = async (m: MailParts, via: 'linkedin' | 'email') => {
		// Same thread and same sender: every InMail comes from one LinkedIn address, so its sender
		// is the From name (Ruling 41).
		const sameSender = (r: { fromName: string; fromEmail: string }) =>
			via === 'linkedin'
				? r.fromName.trim().toLowerCase() === m.from.name.trim().toLowerCase()
				: r.fromEmail.toLowerCase() === m.from.email.toLowerCase();
		const thread = db
			.select({
				kind: mailMessage.kind,
				state: mailMessage.state,
				signal: mailMessage.signal,
				jobId: mailMessage.jobId,
				contactId: mailMessage.contactId,
				fromName: mailMessage.fromName,
				fromEmail: mailMessage.fromEmail,
			})
			.from(mailMessage)
			.where(sameConversation(m.threadId, via === 'linkedin' ? linkedInThread(m.text) : null))
			.all()
			.filter(sameSender);
		const jobs = [...new Set(thread.flatMap((r) => (r.jobId === null ? [] : [r.jobId])))];
		const onJob = jobs.length === 1 ? thread.find((r) => r.jobId === jobs[0]) : undefined;
		if (onJob?.jobId) {
			const rowId = storeReply(
				db,
				m,
				{ jobId: onJob.jobId, contactId: onJob.contactId },
				tz,
				now(),
				via,
			);
			if (rowId !== null) {
				counts.replies++;
				step({ found: progress.found + 1 });
				await triage(rowId);
			}
			return;
		}
		const mine = thread.filter((r) => r.kind === 'outreach');
		// They dismissed this thread: its later messages stay away (Ruling 44).
		if (mine.some((r) => r.state === 'ignored' && r.signal === DISMISSED)) return;
		// A card they haven't decided on: the follow-up joins it (Ruling 45). A thread the AI turned
		// down is read again with the new message.
		if (mine.some((r) => r.state === 'new' || r.state === 'pending')) {
			if (storeOutreach(db, m, via, now(), true) !== null) counts.outreach_followups++;
			return;
		}
		const rowId = storeOutreach(db, m, via, now());
		if (rowId !== null) await readNew(rowId);
	};

	const ctx = prefilterCtx(deps);
	const mrun = matchRun(db);
	const storedId = (id: string) => storedByCheck(db, id);
	const handle = async (id: string): Promise<void> => {
		const done = () => step({ done: progress.done + 1 });
		const deleted = () => {
			db.update(mailMessage)
				.set({ state: 'ignored', error: 'deleted in Gmail' })
				.where(and(eq(mailMessage.gmailId, id), eq(mailMessage.state, 'pending')))
				.run();
			done();
		};
		// Headers and labels (and the whole message when it is always read whole).
		const head = await getOrGone(gmail, id, !whole.has(id));
		if (!head) return deleted();
		updateProgress('check', {
			current: currentOf(head.from.name, head.from.email, day(head.date, tz)),
		});
		// The whole message, fetched only once a decision reads its text.
		const read = async () => (whole.has(id) ? head : await getOrGone(gmail, id));
		// The look-back takes outreach only: never an alert, sent mail, something already stored, or
		// mail from a contact or company they already track (Ruling 42).
		if (outreachOnly.has(id)) {
			if (storedId(id) || outreachCandidate(head, ctx) === null) return done();
			const m = await read();
			if (!m) return deleted();
			const known = prefilter(m, ctx, 'reply').keep && matchMessage(db, m, mrun) !== 'skip';
			const via = known ? null : outreachVia(m, ctx);
			if (via) await outreach(m, via);
			return done();
		}
		// A stored alert row counts too: a label-only alert whose run crashed comes back via history.
		const alert =
			labelled.has(id) ||
			senders.includes(head.from.email) ||
			db
				.select({ id: mailMessage.id })
				.from(mailMessage)
				.where(and(eq(mailMessage.gmailId, id), eq(mailMessage.kind, 'alert')))
				.get() !== undefined;
		if (alert) {
			const m = await read();
			if (!m) return deleted();
			const wasRead = paused
				? holdAlert(db, m, counts, now())
				: await handleAlert(deps, gmail, m, counts, now());
			step({ done: progress.done + 1, read: progress.read + (wasRead ? 1 : 0) });
			return;
		}
		if (head.labels.includes('SENT')) {
			const m = await read();
			if (!m) return deleted();
			const r = handleSent(db, m, ctx, { ...run, now: now() });
			step({
				done: progress.done + 1,
				skipped: progress.skipped + (r === 'skipped' ? 1 : 0),
			});
			return;
		}
		// Already stored (overlapping history): handled, or retried above while pending.
		if (storedId(id)) return done();
		// The reply prefilter reads headers and labels only, so the metadata decides it. Mail it
		// skips that can't be outreach either is dropped without fetching its body.
		const kept = prefilter(head, ctx, 'reply');
		const skip = (reason: SkipReason) => {
			counts.skipped++;
			counts[`skipped_${reason}`] = (counts[`skipped_${reason}`] ?? 0) + 1;
			step({ done: progress.done + 1, skipped: progress.skipped + 1 });
		};
		if (!kept.keep && outreachCandidate(head, ctx) === null) return skip(kept.reason);
		const m = await read();
		if (!m) return deleted();
		const matched = kept.keep ? matchMessage(db, m, mrun) : 'skip';
		const via = matched === 'skip' ? outreachVia(m, ctx) : null;
		if (via) {
			await outreach(m, via);
			return done();
		}
		if (matched === 'skip') return skip(kept.keep ? 'unknown_sender' : kept.reason);
		const rowId = storeReply(db, m, matched, tz, now());
		if (rowId !== null) {
			if (matched === 'unmatched') counts.unmatched++;
			else {
				counts.replies++;
				step({ found: progress.found + 1 });
				await triage(rowId);
			}
		}
		done();
	};
	for (const id of unique) {
		try {
			await handle(id);
		} catch (e) {
			// A 4xx other than 429 on one message won't clear by retrying: skip it, so it can't hold
			// back every message after it. Anything else (auth, outage, 429) stops the run and the
			// cursor stays put, so the next check retries.
			if (!(e instanceof GoogleHttpError && e.status >= 400 && e.status < 500 && e.status !== 429))
				throw e;
			console.error(`mail: skipped message ${id}: ${e.message}`);
			step({ done: progress.done + 1 });
		}
	}
	settleDrafts(db, { ...run, now: now() });
	writeCursor(db, next, now());
	if (backfill) writeState(db, OUTREACH_BACKFILL_KEY, String(now()), now());
	writeState(db, LAST_CHECK_KEY, String(now()), now());
	// A reply that came in after one of the app's drafts to that person: the draft answers it now.
	await rethreadDrafts(db, gmail, now());
	return counts;
}

const day = (ms: number, tz: string) => dateIn(new Date(ms).toISOString(), tz);

/**
 * Stores a matched or unmatched reply once (insert-or-ignore on the Gmail id). A matched one gets
 * its interaction straight away, without AI, and bumps the job's last activity. Null when it was
 * already stored.
 */
function storeReply(
	db: Db,
	m: MailParts,
	matched: { jobId: number; contactId: number | null } | 'unmatched',
	tz: string,
	now: number,
	via: 'linkedin' | 'email' = 'email',
): number | null {
	const onJob = matched === 'unmatched' ? null : matched;
	return db.transaction((tx) => {
		const reply: typeof mailMessage.$inferInsert = {
			gmailId: m.id,
			threadId: m.threadId,
			kind: 'reply',
			fromEmail: m.from.email,
			fromName: m.from.name,
			to: m.to,
			subject: m.subject,
			date: m.date,
			text: stripQuoted(m.text).slice(0, MAX_TEXT),
			attachments: m.attachments ?? null,
			jobId: onJob?.jobId ?? null,
			contactId: onJob?.contactId ?? null,
			state: onJob ? 'pending' : 'unmatched',
			createdAt: now,
		};
		const row = tx
			.insert(mailMessage)
			.values(reply)
			.onConflictDoUpdate(overAudit(reply))
			.returning({ id: mailMessage.id })
			.get();
		if (!row) return null;
		if (onJob)
			writeInteraction(
				tx,
				{ ...onJob, gmailId: m.id, subject: m.subject, date: m.date, via, fromEmail: m.from.email },
				tz,
				now,
			);
		return row.id;
	});
}

/**
 * New matches are paused: a new alert is stored `pending` without being read, archived or
 * changed in Gmail, so the first check after Resume picks it up. A stored `failed` one seen
 * again goes back to `pending` too, so it still gets the re-parse it would have had; any other
 * stored one is left as it is.
 */
function holdAlert(db: Db, m: MailParts, counts: AlertCounts, now: number): false {
	const row = db
		.insert(mailMessage)
		.values({
			gmailId: m.id,
			threadId: m.threadId,
			kind: 'alert',
			fromEmail: m.from.email,
			fromName: m.from.name,
			to: m.to,
			subject: m.subject,
			date: m.date,
			text: m.text.slice(0, MAX_TEXT),
			state: 'pending',
			createdAt: now,
		})
		.onConflictDoNothing({ target: mailMessage.gmailId })
		.returning({ id: mailMessage.id })
		.get();
	if (row) counts.pending++;
	// A failed alert seen again would have had one more parse: keep that for after Resume.
	else if (
		db
			.update(mailMessage)
			.set({ state: 'pending', error: null })
			.where(
				and(
					eq(mailMessage.gmailId, m.id),
					eq(mailMessage.kind, 'alert'),
					eq(mailMessage.state, 'failed'),
				),
			)
			.run().changes > 0
	)
		counts.pending++;
	return false;
}

async function handleAlert(
	deps: Deps,
	gmail: Gmail,
	m: MailParts,
	counts: AlertCounts,
	now: number,
): Promise<boolean> {
	const { db } = deps;
	const row = db.select().from(mailMessage).where(eq(mailMessage.gmailId, m.id)).get();
	if (row && row.kind !== 'alert') return false;
	if (row?.state === 'done') {
		// Stored on an earlier run whose archive call failed.
		if (m.labels.includes('INBOX')) {
			await gmail.archive(m.id);
			counts.archived++;
		}
		return false;
	}

	let postings: Posting[] | null;
	let state: 'done' | 'failed' | 'pending';
	if (isLinkedIn(m.from.email)) {
		postings = parseLinkedIn(m);
		state = postings ? 'done' : 'failed';
	} else {
		postings = await extractAlert(deps, m);
		state = postings === null ? 'pending' : postings.length ? 'done' : 'failed';
	}
	const error =
		state === 'failed'
			? isLinkedIn(m.from.email)
				? 'unknown alert format'
				: 'no postings found'
			: null;

	const fields = {
		threadId: m.threadId,
		kind: 'alert' as const,
		fromEmail: m.from.email,
		fromName: m.from.name,
		to: m.to,
		subject: m.subject,
		date: m.date,
		text: m.text.slice(0, MAX_TEXT),
		state,
		error,
	};
	db.transaction((tx) => {
		let id: number;
		if (row) {
			tx.update(mailMessage).set(fields).where(eq(mailMessage.id, row.id)).run();
			id = row.id;
		} else {
			id = tx
				.insert(mailMessage)
				.values({ ...fields, gmailId: m.id, createdAt: now })
				.returning({ id: mailMessage.id })
				.get().id;
		}
		if (state === 'done' && postings) storePostings(tx, postings, id, now);
	});

	if (state === 'done') {
		counts.parsed++;
		await gmail.archive(m.id);
		counts.archived++;
	} else counts[state]++;
	// The AI read it when it wasn't LinkedIn's own format and Ollama answered.
	return !isLinkedIn(m.from.email) && postings !== null;
}
