import { and, eq, gte, isNotNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isoDate } from '../../shared/api.js';
import type { AuditKind, AuditScanState, AuditScanStatus } from '../../shared/audit.js';
import { dateIn, todayIn, weekOf } from '../../shared/dates.js';
import { ollamaReady } from '../ai/ollama.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { runAi } from '../ai/run.js';
import { serial } from '../ai/serial.js';
import { auditCandidate, company, mailMessage, syncState } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import type { Gmail, MailParts } from '../google/gmail.js';
import { stripQuoted } from '../google/mime.js';
import { GoogleHttpError } from '../google/request.js';
import type { Deps } from '../http/context.js';
import { HIRING_DOMAINS, type PrefilterCtx, prefilter, prefilterCtx } from '../mail/prefilter.js';
import {
	currentOf,
	finishProgress,
	readProgress,
	startProgress,
	updateProgress,
} from '../mail/progress.js';
import { quotedIn } from '../mail/quote.js';
import { MAX_READ_FAILS, OPENING } from '../mail/triage.js';
import { readSettings } from '../settings.js';
import { companyNamed, duplicateOf, jobAt, recheckLost } from './match.js';

/**
 * The DOL audit's Gmail back-scan (spec §9, the wide scan): all your sent mail since the start
 * date, plus mail from hiring systems. Each message passes the code prefilter ('audit' mode)
 * before any AI reads it; what's left is classified by `audit_scan` (its own AI task, on Ollama by
 * default, since this is your own sent mail) with the audit schema, one at a time. The scan runs in slices of at most 20 messages (the scheduler's `audit` job) and keeps
 * its place in sync_state, so it resumes after a restart. It never writes a DOL row.
 */

export const AUDIT_KEY = 'audit_scan';
export const MAX_PER_RUN = 20;
const MAX_TEXT = 20_000;

type Db = Deps['db'];

export const auditOutput = z.object({
	isJobSearch: z.boolean(),
	kind: z.enum(['sent', 'confirmation', 'interview', 'none']),
	employer: z.string().max(200),
	position: z.string().max(200),
	evidence: z.string().max(200),
	/** The interview's own date (YYYY-MM-DD) when the email gives it. */
	interviewDate: z.string().max(20).optional(),
});
export type AuditOutput = z.infer<typeof auditOutput>;

const SYSTEM = [
	"You read one email from a job seeker's mailbox, to find their job-search activities for an unemployment work-search log.",
	'isJobSearch: true only when the email is about a job they applied for or are pursuing.',
	'kind:',
	'- sent: they wrote to an employer or recruiter about a job (applying, following up, thanking them);',
	'- confirmation: a hiring system confirms it received their application;',
	'- interview: an interview invitation or confirmation;',
	'- none: anything else.',
	'employer: the company hiring (not the hiring system, such as Greenhouse or Lever). Empty when the email does not say.',
	'position: the job title, when the email says it, else empty.',
	'evidence: copy the exact words from the subject or the email that show the kind (at most 200 characters). Empty when the kind is none.',
	'interviewDate: for an interview, the date it takes place as YYYY-MM-DD when the email gives it, else omit.',
	UNTRUSTED_RULE,
].join('\n');

/** The two queries (spec §9): your sent mail, and mail from hiring systems. */
export function auditQueries(start: string): string[] {
	const after = start.replaceAll('-', '/');
	return [`in:sent after:${after}`, `from:(${HIRING_DOMAINS.join(' OR ')}) after:${after}`];
}

export function readScan(db: Pick<Db, 'select'>): AuditScanState | null {
	const raw = db.select().from(syncState).where(eq(syncState.key, AUDIT_KEY)).get()?.value;
	if (!raw) return null;
	try {
		return JSON.parse(raw) as AuditScanState;
	} catch {
		return null;
	}
}

function writeScan(db: Db, s: AuditScanState, now: number): void {
	const value = JSON.stringify(s);
	db.insert(syncState)
		.values({ key: AUDIT_KEY, value, updatedAt: now })
		.onConflictDoUpdate({ target: syncState.key, set: { value, updatedAt: now } })
		.run();
}

/** Starts (or restarts) the scan from `google.auditStart`. Mail already read is skipped unread. */
export function startScan(db: Db, now: number): AuditScanState {
	const start = readSettings(db).google.auditStart;
	const prior = readScan(db);
	const s: AuditScanState = {
		id: Math.max(now, (prior?.id ?? 0) + 1),
		start,
		queries: auditQueries(start).map((q) => ({
			q,
			pageToken: null,
			done: false,
			estimate: null,
			listed: 0,
			pending: [],
		})),
		total: 0,
		scanned: 0,
		skipped: 0,
		read: 0,
		found: 0,
		running: true,
	};
	writeScan(db, s, now);
	return s;
}

/** The stored counts, with the message being read when a run is going. */
export function scanStatus(db: Db): AuditScanStatus {
	const s = readScan(db);
	const p = readProgress('audit');
	return {
		running: s?.running ?? false,
		start: s?.start ?? null,
		total: s?.total ?? 0,
		scanned: s?.scanned ?? 0,
		skipped: s?.skipped ?? 0,
		read: s?.read ?? 0,
		found: s?.found ?? 0,
		current: p.running && p.kind === 'audit' ? p.current : null,
	};
}

/** Each query's real count once listed to the end, else Gmail's estimate. */
const totalOf = (s: AuditScanState) =>
	s.queries.reduce((n, q) => n + (q.done ? q.listed : Math.max(q.estimate ?? 0, q.listed)), 0);

const day = (ms: number, tz: string) => dateIn(new Date(ms).toISOString(), tz);

export type ScanCounts = {
	scanned: number;
	skipped: number;
	read: number;
	found: number;
	duplicates: number;
	failed: number;
} & Record<string, number>;

class Replaced extends Error {}

/** One slice of the scan: at most `max` messages. `{ skipped: 1 }` when there was nothing to do. */
export async function runAuditScan(
	deps: Deps,
	gmail: Gmail,
	max = MAX_PER_RUN,
): Promise<Record<string, number>> {
	const { db } = deps;
	const now = () => (deps.now ?? Date.now)();
	const state = readScan(db);
	// Switched off: the scan keeps its place and carries on if DOL is switched back on.
	if (!state?.running || !dolOn(db)) return { skipped: 1 };
	// Mail already read is skipped below, so a lost duplicate is checked again here instead.
	recheckLost(db);
	const task = readSettings(db).ai.tasks.audit_scan;
	if (task.provider === 'ollama' && !(await ollamaReady(deps, task.model))) return { skipped: 1 };

	const counts: ScanCounts = {
		scanned: 0,
		skipped: 0,
		read: 0,
		found: 0,
		duplicates: 0,
		failed: 0,
	};
	const save = () => {
		// A rescan meanwhile replaced this scan: stop without touching it.
		if (readScan(db)?.id !== state.id) throw new Replaced();
		state.total = totalOf(state);
		writeScan(db, state, now());
	};
	const show = () =>
		updateProgress('audit', {
			total: state.total,
			done: state.scanned,
			skipped: state.skipped,
			read: state.read,
			found: state.found,
		});
	const ctx = prefilterCtx(deps);
	let finished: ScanCounts | null = null;
	startProgress('audit', state.total);
	try {
		// Every query's first page up front, so the total is known from the start.
		for (const q of state.queries) if (q.estimate === null && !q.done) await listPage(gmail, q);
		save();
		show();
		while (counts.scanned < max) {
			// DOL was switched off during this slice: stop before reading the next message.
			if (!dolOn(db)) break;
			const q = state.queries.find((x) => x.pending.length > 0 || !x.done);
			if (!q) {
				state.running = false;
				save();
				break;
			}
			if (q.pending.length === 0) {
				await listPage(gmail, q);
				save();
				continue;
			}
			const id = q.pending[0] as string;
			const outcome = await scanOne(deps, gmail, id, ctx, counts);
			if (outcome === 'unavailable') {
				// Ollama stopped answering: this message is read on the next run.
				counts.ai_unavailable = 1;
				break;
			}
			q.pending.shift();
			state.scanned++;
			counts.scanned++;
			if (outcome === 'skipped') {
				state.skipped++;
				counts.skipped++;
			}
			if (outcome !== 'skipped') {
				state.read++;
				counts.read++;
			}
			if (outcome === 'found') {
				state.found++;
				counts.found++;
			}
			save();
			show();
		}
		finished = counts;
		return counts;
	} catch (e) {
		if (e instanceof Replaced) {
			finished = counts;
			return counts;
		}
		throw e;
	} finally {
		finishProgress('audit', finished, now());
	}
}

async function listPage(gmail: Gmail, q: AuditScanState['queries'][number]): Promise<void> {
	const r = await gmail.list(q.q, q.pageToken ?? undefined);
	q.estimate ??= r.estimate ?? r.ids.length;
	q.pending.push(...r.ids.map((i) => i.id));
	q.listed += r.ids.length;
	q.pageToken = r.next ?? null;
	q.done = !r.next;
}

type Outcome = 'skipped' | 'read' | 'found' | 'unavailable';

async function scanOne(
	deps: Deps,
	gmail: Gmail,
	id: string,
	ctx: PrefilterCtx,
	counts: ScanCounts,
): Promise<Outcome> {
	const { db } = deps;
	const skip = (reason: string): Outcome => {
		counts[`skipped_${reason}`] = (counts[`skipped_${reason}`] ?? 0) + 1;
		return 'skipped';
	};
	// Read by an earlier scan: never read twice, unless the AI's answer was invalid (read again, up
	// to MAX_READ_FAILS times in all). Mail the mail check stored (a hiring system's confirmation
	// kept as a reply, your sent mail) is still read, unless an earlier scan's AI found it is not an
	// activity; duplicateOf catches rows it logged.
	if (
		db
			.select({ id: mailMessage.id })
			.from(mailMessage)
			.where(
				and(
					eq(mailMessage.gmailId, id),
					or(
						and(
							eq(mailMessage.kind, 'audit'),
							or(ne(mailMessage.state, 'failed'), gte(mailMessage.readFails, MAX_READ_FAILS)),
						),
						isNotNull(mailMessage.auditIgnoredAt),
					),
				),
			)
			.get() ||
		db
			.select({ id: auditCandidate.id })
			.from(auditCandidate)
			.where(eq(auditCandidate.gmailId, id))
			.get()
	)
		return skip('already_read');
	let m: MailParts;
	try {
		m = await gmail.get(id);
	} catch (e) {
		if (e instanceof GoogleHttpError && e.status === 404) return skip('deleted');
		throw e;
	}
	const settings = readSettings(db);
	const tz = settings.dol.timeZone;
	updateProgress('audit', { current: currentOf(m.from.name, m.from.email, day(m.date, tz)) });
	const kept = prefilter(m, ctx, 'audit');
	if (!kept.keep) return skip(kept.reason);

	const text = stripQuoted(m.text);
	const opening = text.slice(0, OPENING);
	const r = await serial(() =>
		runAi(deps, 'audit_scan', {
			system: SYSTEM,
			prompt: `${untrusted('email_subject', m.subject)}\n${untrusted('email_opening', opening)}`,
			schema: auditOutput,
		}),
	);
	const at = (deps.now ?? Date.now)();
	const remember = (
		q: Pick<Db, 'insert' | 'update'>,
		state: 'done' | 'ignored' | 'failed',
		keepText: boolean,
		error?: string,
	) =>
		q
			.insert(mailMessage)
			.values({
				gmailId: m.id,
				threadId: m.threadId,
				kind: 'audit',
				fromEmail: m.from.email,
				fromName: m.from.name,
				to: m.to,
				subject: m.subject,
				date: m.date,
				// Only a candidate's text is kept: it is the proof Add to log stores.
				text: keepText ? text.slice(0, MAX_TEXT) : '',
				attachments: m.attachments ?? null,
				state,
				error: error ?? null,
				readFails: state === 'failed' ? 1 : 0,
				createdAt: at,
			})
			// Read again after a failed read: the row takes this read's result.
			.onConflictDoUpdate({
				target: mailMessage.gmailId,
				setWhere: and(eq(mailMessage.kind, 'audit'), eq(mailMessage.state, 'failed')),
				set: {
					state,
					error: error ?? null,
					text: keepText ? text.slice(0, MAX_TEXT) : '',
					readFails: sql`${mailMessage.readFails} + ${state === 'failed' ? 1 : 0}`,
				},
			})
			.run();
	if (!r.ok) {
		if (r.error !== 'ai_invalid_output') return 'unavailable';
		remember(db, 'failed', false, r.error);
		counts.failed++;
		return 'read';
	}
	const kind = acceptKind(r.data, m, ctx, opening);
	if (kind === null) {
		remember(db, 'ignored', false);
		// Stored by the mail check as another kind: mark it, so a rescan skips it too.
		db.update(mailMessage)
			.set({ auditIgnoredAt: at })
			.where(and(eq(mailMessage.gmailId, m.id), ne(mailMessage.kind, 'audit')))
			.run();
		return 'read';
	}
	const today = todayIn(tz, new Date(at));
	const sentDay = day(m.date, tz);
	let date = sentDay;
	if (kind === 'interview') {
		const given = isoDate.safeParse(r.data.interviewDate);
		if (given.success && given.data >= sentDay) date = given.data;
		// Only interviews that took place before today; a later scan reads it again.
		if (date >= today) {
			counts.future = (counts.future ?? 0) + 1;
			return 'read';
		}
	}
	const employer = r.data.employer.trim();
	const position = r.data.position.trim();
	const recipient = m.to.find((t) => !ctx.own.has(t.toLowerCase())) ?? '';
	const companyId = companyNamed(db, employer);
	const website =
		companyId === null
			? ''
			: (db.select({ w: company.website }).from(company).where(eq(company.id, companyId)).get()
					?.w ?? '');
	const fromHim = ctx.own.has(m.from.email.toLowerCase());
	// Any other kind doesn't say how: left blank for them to pick (Certify asks for it).
	const method = kind === 'sent' ? 'Email' : kind === 'confirmation' ? 'Web site' : '';
	const contactInfo =
		kind === 'sent'
			? recipient
			: kind === 'confirmation'
				? website
				: fromHim
					? recipient
					: m.from.email;
	// Switched off while the AI read it: no candidate; it is read again if DOL comes back on.
	if (!dolOn(db)) return 'unavailable';
	const dup = duplicateOf(db, { gmailId: m.id, employer, date });
	db.transaction((tx) => {
		remember(tx, 'done', true);
		// Stored by the mail check without its text (your sent mail): keep it now, as the proof.
		tx.update(mailMessage)
			.set({ text: text.slice(0, MAX_TEXT) })
			.where(and(eq(mailMessage.gmailId, m.id), eq(mailMessage.text, '')))
			.run();
		tx.insert(auditCandidate)
			.values({
				gmailId: m.id,
				kind,
				date,
				weekStart: weekOf(date).start,
				subject: m.subject,
				fromName: m.from.name,
				fromEmail: m.from.email,
				employer,
				position,
				method,
				contactInfo,
				companyId,
				jobId: companyId === null ? null : jobAt(tx, companyId, position),
				state: dup === null ? 'open' : 'duplicate',
				duplicateOf: dup,
				createdAt: at,
			})
			.onConflictDoNothing({ target: auditCandidate.gmailId })
			.run();
	});
	if (dup !== null) {
		counts.duplicates++;
		return 'read';
	}
	return 'found';
}

/** The accepted kind: quoted evidence, and a kind that fits who sent it. Null when it isn't one. */
function acceptKind(
	out: AuditOutput,
	m: MailParts,
	ctx: PrefilterCtx,
	opening: string,
): AuditKind | null {
	if (!out.isJobSearch || out.kind === 'none') return null;
	if (!quotedIn(out.evidence, m.subject, opening)) return null;
	const fromHim = ctx.own.has(m.from.email.toLowerCase());
	// H2: what you received is never "sent"; a confirmation is never your own mail.
	if (out.kind === 'sent' && !fromHim) return null;
	if (out.kind === 'confirmation' && fromHim) return null;
	return out.kind;
}
