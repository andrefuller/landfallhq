import { and, eq, isNull, type SQLWrapper } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { z } from 'zod';
import type { InteractionChannel, InteractionKind } from '../../shared/api.js';
import { todayIn, zonedIso } from '../../shared/dates.js';
import type { ThreadApplied, threadApply } from '../../shared/thread.js';
import { runInBackground } from '../ai/run.js';
import { enrichCompany } from '../companies/enrich.js';
import { linkCompanyId, matchContact } from '../contacts/match.js';
import type { Db } from '../db/client.js';
import {
	company,
	contact,
	dolActivity,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	task,
} from '../db/schema.js';
import { recordDol } from '../dol/record.js';
import type { Deps } from '../http/context.js';
import { createInterview } from '../interviews/create.js';
import { findOrCreateCompany, setStatus, startStatusId, statusByRole } from '../jobs/repo.js';
import { JOB } from '../schedule/names.js';
import { readSettings } from '../settings.js';
import { matchJob } from './review.js';

type Body = z.infer<typeof threadApply>;

/** A body that can't be applied as posted; the route answers 400 and nothing is written. */
export class ApplyRefused extends Error {}

const KIND_OF_CHANNEL: Record<InteractionChannel, InteractionKind> = {
	email: 'email',
	linkedin: 'message',
	phone: 'call',
	video: 'call',
	in_person: 'meeting',
	other: 'message',
};

const MESSAGE_KINDS = new Set<InteractionKind>(['email', 'message']);

const NOTES_MAX = 10_000;

/** `col = v`, or `col is null` for a missing link. */
const same = (col: SQLiteColumn, v: number | null): SQLWrapper | undefined =>
	v === null ? isNull(col) : eq(col, v);

/** The incoming values for fields that are empty now: a re-match never overwrites. */
function fillEmpty<T extends Record<string, string | undefined>>(
	current: Record<string, unknown>,
	incoming: T,
): Partial<T> {
	const set: Partial<T> = {};
	for (const k of Object.keys(incoming) as (keyof T & string)[]) {
		const cur = current[k];
		if (incoming[k] && (cur == null || (typeof cur === 'string' && !cur.trim())))
			set[k] = incoming[k];
	}
	return set;
}

const exists = (db: Db, table: typeof company | typeof contact | typeof job, id: number) =>
	!!db.select({ id: table.id }).from(table).where(eq(table.id, id)).get();

/** Everything checkable before writing; throws ApplyRefused. */
function check(db: Db, b: Body, today: string): void {
	const keys = new Set(b.interactions.map((i) => i.key));
	const refuse = (why: string) => {
		throw new ApplyRefused(why);
	};
	if (keys.size !== b.interactions.length) refuse('duplicate interaction key');
	if (b.interactions.some((i) => i.date > today)) refuse('interaction dated in the future');
	if (b.dol.some((d) => !keys.has(d.interactionKey))) refuse('DOL row without its interaction');
	// H2: a message they received is not something they did. A call or meeting they took still counts.
	const inbound = new Set(
		b.interactions
			.filter((i) => i.direction === 'inbound' && MESSAGE_KINDS.has(KIND_OF_CHANNEL[i.channel]))
			.map((i) => i.key),
	);
	if (b.dol.some((d) => inbound.has(d.interactionKey))) refuse('DOL row for an inbound message');
	if (b.dol.some((d) => d.date > today)) refuse('DOL row dated in the future');
	if ((b.interview || b.rejection) && !b.job) refuse('interview or rejection without a job');
	if (b.job?.id === null && !b.employer) refuse('new job without an employer');
	if (b.jobRole && !(b.job && b.contact)) refuse('job link without a job and a contact');
	// An email, call or meeting saved on neither a job nor a contact shows nowhere.
	if (b.interactions.length > 0 && !b.job && !b.contact)
		refuse('activity on no job and no contact');
	for (const p of [b.employer, b.agency])
		if (p?.id != null && !exists(db, company, p.id)) refuse('unknown company');
	if (b.contact?.id != null && !exists(db, contact, b.contact.id)) refuse('unknown contact');
	if (b.job?.id != null) {
		const current = db.select({ notes: job.notes }).from(job).where(eq(job.id, b.job.id)).get();
		if (!current) refuse('unknown job');
		const appended = [current?.notes, b.job.appendNotes].filter(Boolean).join('\n\n');
		if (appended.length > NOTES_MAX) refuse('job notes too long');
	}
}

/** Writes exactly what they ticked, in one transaction; enrichment starts after the commit. */
export function applyThread(deps: Deps, b: Body, now: number): ThreadApplied {
	const { db } = deps;
	const tz = readSettings(db).dol.timeZone;
	check(db, b, todayIn(tz, new Date(now)));
	const changed: number[] = [];

	const applied = db.transaction((tx): ThreadApplied => {
		const companyOf = (p: Body['employer']): number | null => {
			if (!p) return null;
			const name =
				p.id === null
					? p.name
					: (tx.select({ name: company.name }).from(company).where(eq(company.id, p.id)).get()
							?.name ?? p.name);
			return findOrCreateCompany(tx, name, p.website, changed, 'evidence');
		};
		const employerId = companyOf(b.employer);
		const agencyId = companyOf(b.agency);

		let contactId: number | null = null;
		if (b.contact) {
			const c = b.contact;
			// Re-match at write time; without company text the ticked agency or employer stands in.
			const matched =
				c.id ??
				matchContact(tx, {
					...c.create,
					company: c.create.company || b.agency?.name || b.employer?.name,
				});
			const linkTo = agencyId ?? employerId;
			if (matched === null && c.id === null) {
				contactId = tx
					.insert(contact)
					.values({
						...c.create,
						companyId: linkTo ?? linkCompanyId(tx, c.create.company),
						createdAt: now,
					})
					.returning({ id: contact.id })
					.get().id;
			} else if (matched !== null) {
				contactId = matched;
				const current = tx.select().from(contact).where(eq(contact.id, matched)).get();
				const set: Partial<typeof contact.$inferInsert> =
					c.id === null ? fillEmpty(current ?? {}, c.create) : { ...c.set };
				const companyId =
					current?.companyId ?? linkTo ?? linkCompanyId(tx, set.company ?? current?.company);
				if (companyId !== (current?.companyId ?? null)) set.companyId = companyId;
				if (Object.keys(set).length > 0)
					tx.update(contact).set(set).where(eq(contact.id, matched)).run();
			}
		}

		let jobId: number | null = null;
		if (b.job?.id === null && employerId !== null) {
			const { create } = b.job;
			const match = matchJob(tx, employerId, create.title);
			if (match) {
				jobId = match.id;
				const set = fillEmpty(match, create);
				if (Object.keys(set).length > 0)
					tx.update(job)
						.set({ ...set, updatedAt: now })
						.where(eq(job.id, match.id))
						.run();
			} else {
				jobId = tx
					.insert(job)
					.values({
						...create,
						companyId: employerId,
						statusId: startStatusId(tx),
						source: 'thread',
						createdAt: now,
						updatedAt: now,
						lastActivityAt: now,
					})
					.returning({ id: job.id })
					.get().id;
			}
		} else if (b.job && b.job.id !== null) {
			const { id, set, appendNotes } = b.job;
			jobId = id;
			const patch: Partial<typeof job.$inferInsert> = { ...set };
			if (appendNotes) {
				const old = tx.select({ notes: job.notes }).from(job).where(eq(job.id, id)).get()?.notes;
				patch.notes = [old, appendNotes].filter(Boolean).join('\n\n');
			}
			if (Object.keys(patch).length > 0)
				tx.update(job)
					.set({ ...patch, updatedAt: now })
					.where(eq(job.id, id))
					.run();
		}

		if (b.jobRole && jobId !== null && contactId !== null)
			tx.insert(jobContact)
				.values({ jobId, contactId, role: b.jobRole })
				.onConflictDoUpdate({
					target: [jobContact.jobId, jobContact.contactId],
					set: { role: b.jobRole },
				})
				.run();

		// A second Confirm reuses what the first one wrote instead of duplicating it.
		const interactionIds = new Map<string, number>();
		let interactionsCreated = 0;
		for (const i of b.interactions) {
			const existing = tx
				.select({ id: interaction.id })
				.from(interaction)
				.where(
					and(
						same(interaction.contactId, contactId),
						same(interaction.jobId, jobId),
						eq(interaction.date, i.date),
						eq(interaction.channel, i.channel),
						eq(interaction.direction, i.direction),
						eq(interaction.summary, i.summary),
					),
				)
				.get();
			const id =
				existing?.id ??
				tx
					.insert(interaction)
					.values({
						contactId,
						jobId,
						kind: KIND_OF_CHANNEL[i.channel],
						channel: i.channel,
						direction: i.direction,
						date: i.date,
						summary: i.summary,
						createdAt: now,
					})
					.returning({ id: interaction.id })
					.get().id;
			if (!existing) interactionsCreated++;
			interactionIds.set(i.key, id);
		}
		if (jobId !== null && interactionsCreated > 0)
			tx.update(job).set({ lastActivityAt: now }).where(eq(job.id, jobId)).run();

		// The paste was the email waiting in Unmatched: it goes on this job, linked to the received
		// message's activity, and leaves Unmatched. Already read by them, so no AI read follows.
		if (b.unmatchedMailId !== undefined && jobId !== null) {
			const waiting = tx
				.select({ id: mailMessage.id, gmailId: mailMessage.gmailId })
				.from(mailMessage)
				.where(
					and(
						eq(mailMessage.id, b.unmatchedMailId),
						eq(mailMessage.kind, 'reply'),
						eq(mailMessage.state, 'unmatched'),
					),
				)
				.get();
			if (waiting) {
				tx.update(mailMessage)
					.set({ jobId, contactId, state: 'done', handledAt: now })
					.where(eq(mailMessage.id, waiting.id))
					.run();
				const received = b.interactions.find((i) => i.direction === 'inbound');
				const linkTo = received ? interactionIds.get(received.key) : undefined;
				const taken = tx
					.select({ id: interaction.id })
					.from(interaction)
					.where(eq(interaction.gmailMessageId, waiting.gmailId))
					.get();
				if (linkTo !== undefined && !taken)
					tx.update(interaction)
						.set({ gmailMessageId: waiting.gmailId })
						.where(eq(interaction.id, linkTo))
						.run();
			}
		}

		const taskExists =
			b.task &&
			!!tx
				.select({ id: task.id })
				.from(task)
				.where(
					and(
						eq(task.title, b.task.title),
						same(task.contactId, contactId),
						same(task.jobId, jobId),
						isNull(task.doneAt),
					),
				)
				.get();
		if (b.task && !taskExists)
			tx.insert(task)
				.values({ jobId, contactId, title: b.task.title, dueDate: b.task.dueDate, createdAt: now })
				.run();

		// Skipped when this job already has that round: a second Confirm adds no interview or suggestion.
		let interviewCreated = false;
		if (b.interview && jobId !== null) {
			const iv = b.interview;
			const startsAt = zonedIso(iv.date, iv.time, tz);
			const scheduled = tx
				.select({ id: interview.id })
				.from(interview)
				.where(
					and(
						eq(interview.jobId, jobId),
						eq(interview.kind, iv.kind),
						eq(interview.startsAt, startsAt),
					),
				)
				.get();
			if (!scheduled) {
				createInterview(
					tx,
					jobId,
					{
						kind: iv.kind,
						startsAt,
						durationMin: iv.durationMin ?? 60,
						people: iv.people || undefined,
						location: iv.location || undefined,
					},
					now,
					tz,
				);
				interviewCreated = true;
			}
		}

		if (b.rejection && jobId !== null)
			setStatus(tx, jobId, statusByRole(tx, 'rejected').id, 'manual', now);

		// Ticking a DOL row is their statement that it happened: logged, linked to its own interaction
		// and dated by it.
		const dateOf = new Map(b.interactions.map((i) => [i.key, i.date]));
		let dolCreated = 0;
		for (const d of b.dol) {
			const originId = interactionIds.get(d.interactionKey);
			const date = dateOf.get(d.interactionKey);
			if (originId === undefined || date === undefined) continue; // check() refuses this first
			const logged = tx
				.select({ id: dolActivity.id })
				.from(dolActivity)
				.where(and(eq(dolActivity.origin, 'interaction'), eq(dolActivity.originId, originId)))
				.get();
			if (logged) continue;
			const row = recordDol(
				tx,
				{
					type: 'employer_contact',
					state: 'logged',
					date,
					position: d.position,
					employer: d.employer,
					personNameTitle: d.personNameTitle,
					method: d.method,
					contactInfo: d.contactInfo,
					result: d.result,
					origin: 'interaction',
					originId,
					jobId: jobId ?? undefined,
				},
				now,
			);
			if (row) dolCreated++;
		}

		return {
			contactId,
			jobId,
			created: {
				interactions: interactionsCreated,
				dol: dolCreated,
				task: !!b.task && !taskExists,
				interview: interviewCreated,
			},
		};
	});
	for (const id of changed) runInBackground(deps)(() => enrichCompany(deps, id));
	if (applied.created.interview) deps.scheduler?.kick(JOB.calendar);
	return applied;
}
