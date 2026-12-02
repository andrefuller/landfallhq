import { and, asc, between, eq, or } from 'drizzle-orm';
import type { DolRow } from '../../shared/api.js';
import type { AuditAddBody, AuditCandidate, AuditKind, AuditWeek } from '../../shared/audit.js';
import { addDays, todayIn, weekOf } from '../../shared/dates.js';
import type { Ws5Section } from '../../shared/ws5.js';
import type { Db } from '../db/client.js';
import { attachment, auditCandidate, dolActivity, job, mailMessage } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import { removeUpload, saveUpload, uploadsDir } from '../dol/files.js';
import { recordDol, writeAudit } from '../dol/record.js';
import { dolWeekRows, summarizeWeek, weekOptionsIn } from '../dol/week.js';
import type { Deps } from '../http/context.js';
import { findOrCreateCompany, statusByRole } from '../jobs/repo.js';
import { readSettings } from '../settings.js';
import {
	companyNamed,
	duplicateOf,
	jobAt,
	lostDuplicate,
	recheck,
	sameEmployerThisWeek,
} from './match.js';

/**
 * The audit's weeks (spec §9): each Monday–Sunday week from the week of `google.auditStart` to
 * this one, its logged rows against the requirement, and the candidates the scan found. A DOL row
 * is written only by Add to log or Add all, their click (H2).
 */

type Row = typeof auditCandidate.$inferSelect;

/** Marks it duplicate when a DOL row now repeats it; true when it still stands. */
const stillNew = (db: Db, c: Row): boolean => recheck(db, c);

export function auditWeeks(db: Db, nowMs: number): AuditWeek[] {
	const { dol, google } = readSettings(db);
	const today = todayIn(dol.timeZone, new Date(nowMs));
	const first = weekOf(google.auditStart);
	const last = weekOf(today);
	if (first.start > last.start) return [];

	const logged = db
		.select()
		.from(dolActivity)
		.where(and(eq(dolActivity.state, 'logged'), between(dolActivity.date, first.start, last.end)))
		.orderBy(asc(dolActivity.date), asc(dolActivity.id))
		.all() as DolRow[];
	const open = db
		.select()
		.from(auditCandidate)
		.where(or(eq(auditCandidate.state, 'open'), lostDuplicate))
		.orderBy(asc(auditCandidate.date), asc(auditCandidate.id))
		.all()
		// A read: a repeat is left out here and marked duplicate when it is added or rescanned.
		.filter((c) => duplicateOf(db, c) === null);
	const yesterday = addDays(today, -1);

	const settings = dolWeekRows(db, first.start, last.start);

	const weeks: AuditWeek[] = [];
	for (let start = first.start; start <= last.start; start = addDays(start, 7)) {
		const week = weekOf(start);
		const rows = logged.filter((r) => r.date >= week.start && r.date <= week.end);
		const { count, met, sameDay } = summarizeWeek(
			rows,
			week,
			dol.required,
			weekOptionsIn(settings, week),
		);
		const candidates = open
			.filter((c) => c.date >= week.start && c.date <= week.end)
			.map((c): AuditCandidate => {
				const knownCompany = companyNamed(db, c.employer) !== null;
				const maxDate = c.kind === 'interview' ? yesterday : today;
				return {
					id: c.id,
					gmailId: c.gmailId,
					kind: c.kind,
					date: c.date,
					weekStart: week.start,
					subject: c.subject,
					fromName: c.fromName,
					fromEmail: c.fromEmail,
					employer: c.employer,
					position: c.position,
					method: c.method,
					contactInfo: c.contactInfo,
					knownCompany,
					addable: knownCompany && c.date <= maxDate && c.date >= first.start,
					maxDate,
					sameEmployerThisWeek: sameEmployerThisWeek(db, c),
				};
			});
		const current = week.start === last.start;
		weeks.push({
			start: week.start,
			end: week.end,
			required: dol.required,
			logged: rows,
			count,
			candidates,
			met,
			sameDay,
			short: !met && week.end < today,
			current,
		});
	}
	return weeks;
}

const AUDIT_SECTION: Record<AuditKind, Ws5Section> = {
	sent: 'other',
	confirmation: 'application',
	interview: 'interview',
};

export type AddResult =
	| { ok: true; dolActivityId: number }
	| { ok: false; error: 'not_found' | 'conflict' | 'bad_request' };

/** The proof file: the email's headers and its stored text, as plain text. */
function proofText(db: Db, c: Row): string {
	const m = db.select().from(mailMessage).where(eq(mailMessage.gmailId, c.gmailId)).get();
	const head = [
		`From: ${c.fromName ? `${c.fromName} <${c.fromEmail}>` : c.fromEmail}`,
		`To: ${(m?.to ?? []).join(', ')}`,
		`Date: ${m ? new Date(m.date).toISOString() : c.date}`,
		`Subject: ${c.subject}`,
		`Gmail message: ${c.gmailId}`,
	];
	return `${head.join('\n')}\n\n${m?.text ?? ''}\n`;
}

/**
 * Add to log: a logged DOL row (origin `email`) citing the email, the email stored as its proof
 * and an audit line. With `createJob` an employer the app doesn't know gets a company and a job
 * (Applied, or Interviewing for an interview), prefilled from the candidate.
 */
export function addCandidate(deps: Deps, id: number, body: AuditAddBody): AddResult {
	const { db, config } = deps;
	const now = (deps.now ?? Date.now)();
	const { dol, google } = readSettings(db);
	const today = todayIn(dol.timeZone, new Date(now));
	const found = db.select().from(auditCandidate).where(eq(auditCandidate.id, id)).get();
	if (!found) return { ok: false, error: 'not_found' };
	if (!dolOn(db)) return { ok: false, error: 'conflict' };
	// A lost duplicate (its DOL row went) is offered again: checked now, it is open or a repeat.
	if (found.state === 'duplicate' && found.duplicateOf === null) recheck(db, found);
	const c = db.select().from(auditCandidate).where(eq(auditCandidate.id, id)).get() ?? found;
	if (c.state !== 'open') return { ok: false, error: 'conflict' };
	const employer = (body.employer ?? c.employer).trim();
	const position = (body.position ?? c.position).trim();
	// They check the date (the AI's interview date included): never in the future, never before
	// the audit's first week, and an interview only once it has taken place.
	const date = body.date ?? c.date;
	if (!employer || date > today || date < weekOf(google.auditStart).start)
		return { ok: false, error: 'bad_request' };
	if (c.kind === 'interview' && date >= today) return { ok: false, error: 'bad_request' };
	if (!stillNew(db, { ...c, employer, date })) return { ok: false, error: 'conflict' };

	const dir = uploadsDir(config.databasePath);
	const bytes = new TextEncoder().encode(proofText(db, c));
	const storedName = saveUpload(dir, bytes);
	try {
		return db.transaction((tx): AddResult => {
			// Re-read inside the transaction: a second click must not log it twice.
			const fresh = tx.select().from(auditCandidate).where(eq(auditCandidate.id, id)).get();
			if (fresh?.state !== 'open') return { ok: false, error: 'conflict' };
			let companyId = companyNamed(tx, employer);
			let jobId = companyId === null ? null : jobAt(tx, companyId, position);
			let jobCreated = false;
			if (companyId === null && body.createJob) {
				if (!position) return { ok: false, error: 'bad_request' };
				companyId = findOrCreateCompany(tx, employer, undefined, []);
				const role = c.kind === 'interview' ? 'interviewing' : 'applied';
				jobId = tx
					.insert(job)
					.values({
						companyId,
						title: position,
						statusId: statusByRole(tx, role).id,
						// No mail text here: notes can reach prompts, and mail is untrusted.
						notes: `Added from the DOL audit, from an email of ${date}.`,
						createdAt: now,
						updatedAt: now,
						lastActivityAt: now,
					})
					.returning({ id: job.id })
					.get().id;
				jobCreated = true;
			}
			const row = recordDol(
				tx,
				{
					type: 'employer_contact',
					state: 'logged',
					date,
					position,
					employer,
					method: body.method ?? c.method,
					contactInfo: body.contactInfo ?? c.contactInfo,
					result:
						c.kind === 'interview'
							? 'Interview'
							: c.kind === 'confirmation'
								? 'Waiting for response'
								: '',
					// An application confirmation is an application, an interview an interview;
					// a sent email is another employer contact.
					section: AUDIT_SECTION[c.kind],
					origin: 'email',
					jobId: jobId ?? undefined,
					sourceMessageId: c.gmailId,
				},
				now,
			);
			if (!row) return { ok: false, error: 'conflict' };
			tx.insert(attachment)
				.values({
					dolActivityId: row.id,
					fileName: `email-${date}.txt`,
					mime: 'text/plain',
					size: bytes.length,
					storedName,
					createdAt: now,
				})
				.run();
			tx.update(auditCandidate)
				.set({
					state: 'added',
					dolActivityId: row.id,
					companyId,
					jobId,
					date,
					weekStart: weekOf(date).start,
				})
				.where(eq(auditCandidate.id, id))
				.run();
			writeAudit(
				tx,
				'audit.add',
				{
					candidateId: id,
					dolActivityId: row.id,
					gmailId: c.gmailId,
					companyId,
					jobId,
					jobCreated,
				},
				now,
			);
			return { ok: true, dolActivityId: row.id };
		});
	} finally {
		// Only a logged row keeps its proof file.
		const kept = db
			.select({ id: attachment.id })
			.from(attachment)
			.where(eq(attachment.storedName, storedName))
			.get();
		if (!kept) removeUpload(dir, storedName);
	}
}

/**
 * Add all: the open candidates of one week, never more (spec §9, H2), and only those whose employer
 * is already a company in the app. An unknown employer stays open for its prefilled form, so no
 * company or job is made from an AI-read name without their review. `review` counts those.
 */
export function addAll(
	deps: Deps,
	start: string,
): { added: number; skipped: number; review: number } {
	const week = weekOf(start);
	const open = deps.db
		.select()
		.from(auditCandidate)
		.where(
			and(
				or(eq(auditCandidate.state, 'open'), lostDuplicate),
				between(auditCandidate.date, week.start, week.end),
			),
		)
		.orderBy(asc(auditCandidate.date), asc(auditCandidate.id))
		.all();
	let added = 0;
	let skipped = 0;
	let review = 0;
	for (const c of open) {
		if (companyNamed(deps.db, c.employer) === null) {
			review++;
			continue;
		}
		const r = addCandidate(deps, c.id, {});
		if (r.ok) added++;
		else skipped++;
	}
	return { added, skipped, review };
}

/** Not an activity: dismissed for good. */
export function dismissCandidate(db: Db, id: number): 'ok' | 'not_found' | 'conflict' {
	const c = db.select().from(auditCandidate).where(eq(auditCandidate.id, id)).get();
	if (!c) return 'not_found';
	const done = db
		.update(auditCandidate)
		.set({ state: 'dismissed' })
		.where(and(eq(auditCandidate.id, id), or(eq(auditCandidate.state, 'open'), lostDuplicate)))
		.run();
	return done.changes > 0 ? 'ok' : 'conflict';
}
