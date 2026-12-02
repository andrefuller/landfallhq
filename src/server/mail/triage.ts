import { and, eq, inArray, sql } from 'drizzle-orm';
import { ollamaReady } from '../ai/ollama.js';
import { serial } from '../ai/serial.js';
import { mailMessage, proposal } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { JOB } from '../schedule/names.js';
import { readSettings } from '../settings.js';
import { planReply } from './plan.js';
import { ownAddresses } from './prefilter.js';
import { keepQuoted, readReply } from './read.js';

/** `mail_triage` (spec §7): what a matched company reply says, checked word for word. */

/** How much of a message outreach and the audit read (a reply is read whole). */
export const OPENING = 2_000;

/** Failed reads of one reply (an unusable AI answer, or a plan that threw) before it is `failed`. */
export const MAX_READ_FAILS = 3;

/**
 * Failures that count toward MAX_READ_FAILS. An outage or a missing or bad key says nothing about
 * the email, so those stay `pending` and are retried at every check, however long they last.
 */
const COUNTED = new Set(['ai_invalid_output', 'plan_failed']);

export type TriageResult = 'done' | 'pending' | 'failed' | 'skipped';

/**
 * Triage one stored reply that is `pending` on a job: summary, accepted signal, proposals, then
 * `done`. Waiting on Ollama leaves it `pending`. An AI error, or a plan that threw (rolled back),
 * leaves it `pending` with the error for the next check. An unusable answer or a plan that threw
 * counts as a failed read; the MAX_READ_FAILS-th sets it to `failed`: never read again, and shown
 * on Today as an email it couldn't read. An outage or a key error never counts.
 * `read` is true when the AI was called.
 */
export function triageReply(
	deps: Deps,
	id: number,
): Promise<{ result: TriageResult; read: boolean }> {
	return serial(async () => {
		const { db } = deps;
		const row = db.select().from(mailMessage).where(eq(mailMessage.id, id)).get();
		if (row?.state !== 'pending') return { result: 'skipped' as const, read: false };
		// Its job was deleted meanwhile: it goes to Unmatched for them to attach, not retried forever.
		if (row.jobId === null) {
			db.update(mailMessage)
				.set({ state: 'unmatched' })
				.where(and(eq(mailMessage.id, id), eq(mailMessage.state, 'pending')))
				.run();
			return { result: 'skipped' as const, read: false };
		}
		const task = readSettings(db).ai.tasks.mail_triage;
		if (task.provider === 'ollama' && !(await ollamaReady(deps, task.model)))
			return { result: 'pending' as const, read: false };

		const failed = (error: string) => {
			const counts = COUNTED.has(error);
			const fails = row.readFails + (counts ? 1 : 0);
			const out = fails >= MAX_READ_FAILS ? ('failed' as const) : ('pending' as const);
			db.update(mailMessage)
				.set({
					error,
					...(counts ? { readFails: sql`${mailMessage.readFails} + 1` } : {}),
					state: out,
				})
				.where(and(eq(mailMessage.id, id), eq(mailMessage.state, 'pending')))
				.run();
			return { result: out, read: true };
		};
		const r = await readReply(deps, row);
		if (!r.ok) return failed(r.error);
		const read = keepQuoted(r.read, row.subject, row.text);
		const settings = readSettings(db);
		const own = ownAddresses(deps);
		let done: boolean;
		try {
			done = db.transaction((tx) => {
				const updated = tx
					.update(mailMessage)
					.set({
						summary: read.summary,
						signal: read.signal,
						state: 'done',
						error: null,
					})
					.where(and(eq(mailMessage.id, id), eq(mailMessage.state, 'pending')))
					.returning()
					.get();
				if (updated)
					planReply(
						tx,
						{ now: deps.now, own },
						updated,
						read,
						settings.google.whenEmailArrives,
						settings.dol.timeZone,
					);
				return updated !== undefined;
			});
		} catch (e) {
			// Rolled back: counted as a failed read. Never the email's contents in the log.
			console.error(`mail: planning reply ${id} failed:`, e instanceof Error ? e.message : e);
			return failed('plan_failed');
		}
		// A round it added or changed goes into Google Calendar now, not at the next sync.
		if (
			done &&
			db
				.select({ id: proposal.id })
				.from(proposal)
				.where(
					and(
						eq(proposal.mailMessageId, id),
						eq(proposal.state, 'applied'),
						inArray(proposal.kind, ['interview', 'person_round']),
					),
				)
				.get()
		)
			deps.scheduler?.kick(JOB.calendar);
		return { result: done ? ('done' as const) : ('skipped' as const), read: true };
	});
}
