import { isNotNull } from 'drizzle-orm';
import { dateIn } from '../../shared/dates.js';
import { BOARD_KINDS } from '../../shared/matches.js';
import type { Db } from '../db/client.js';
import {
	application,
	interaction,
	interview,
	job,
	jobStatusEvent,
	match,
	offer,
	status,
} from '../db/schema.js';

export type JobFact = {
	id: number;
	/** null: neither an application nor recruiter-started, so the job is left out. */
	kind: 'applied' | 'recruiter' | null;
	/** The application date, or the recruiter's first message. */
	startedOn: string | null;
	/** Applications only. */
	replyOn: string | null;
	/**
	 * False when there's no application row and one status dates both the application and the
	 * reply (e.g. created straight into Interviewing): it replied, but the wait is unknown.
	 */
	waitKnown: boolean;
	/** 0 started, 1 screen, 2 interviews, 3 offer. */
	stage: 0 | 1 | 2 | 3;
	source: 'pasted' | 'boards' | 'linkedin' | 'other';
	fit: 'high' | 'mid' | 'low' | 'none';
};

const APPLIED_OR_LATER = new Set(['applied', 'screen', 'interviewing', 'offer', 'accepted']);
const REPLY = new Set(['screen', 'interviewing', 'offer', 'accepted', 'rejected']);
const OUTREACH = new Set(['LinkedIn InMail', 'Recruiter email']);
const REPLY_KINDS = new Set(['email', 'call', 'message']);

const earliest = (dates: string[]): string | null =>
	dates.reduce<string | null>((min, d) => (min === null || d < min ? d : min), null);

const groupBy = <T extends { jobId: number | null }>(rows: T[]) => {
	const out = new Map<number, T[]>();
	for (const row of rows) {
		if (row.jobId === null) continue;
		const list = out.get(row.jobId);
		if (list) list.push(row);
		else out.set(row.jobId, [row]);
	}
	return out;
};

type Move = { from: number | null; to: number; at: number; reason: string };

/**
 * The moves that stand, oldest first: an Undo (reason `undo`) takes out itself and the move it
 * reversed, the latest earlier one into the status it left. What remains is still one chain.
 */
export function withoutUndone<T extends Move>(moves: T[]): T[] {
	const kept: T[] = [];
	for (const m of moves) {
		if (m.reason !== 'undo') {
			kept.push(m);
			continue;
		}
		let i = kept.length - 1;
		while (i >= 0 && !(kept[i]?.to === m.from && kept[i]?.from === m.to)) i--;
		if (i >= 0) kept.splice(i, 1);
		else kept.push(m);
	}
	return kept;
}

const fitOf = (score: number | null): JobFact['fit'] => {
	if (score === null) return 'none';
	if (score >= 80) return 'high';
	return score >= 60 ? 'mid' : 'low';
};

const sourceOf = (matchSource: string | undefined, jobSource: string | null): JobFact['source'] => {
	if (matchSource !== undefined) {
		if ((BOARD_KINDS as readonly string[]).includes(matchSource)) return 'boards';
		return matchSource === 'linkedin' ? 'linkedin' : 'other';
	}
	return jobSource === 'paste' ? 'pasted' : 'other';
};

/** One fact per job: whether it counts, when it started, when it got a reply and how far it got. */
export function jobFacts(db: Db, timeZone: string): JobFact[] {
	const dayOf = (ms: number) => dateIn(new Date(ms).toISOString(), timeZone);
	const roles = new Map(
		db
			.select({ id: status.id, role: status.role })
			.from(status)
			.all()
			.map((s) => [s.id, s.role]),
	);
	const events = groupBy(
		db
			.select({
				jobId: jobStatusEvent.jobId,
				from: jobStatusEvent.fromStatusId,
				to: jobStatusEvent.toStatusId,
				at: jobStatusEvent.at,
				reason: jobStatusEvent.reason,
			})
			.from(jobStatusEvent)
			.all()
			.sort((a, b) => a.at - b.at),
	);
	const inbound = groupBy(
		db
			.select({
				jobId: interaction.jobId,
				kind: interaction.kind,
				date: interaction.date,
				direction: interaction.direction,
			})
			.from(interaction)
			.all()
			// Only what they sent or said counts, for replies and recruiter-started alike: a note or
			// meeting they logged isn't them writing first.
			.filter((i) => i.direction === 'inbound' && REPLY_KINDS.has(i.kind)),
	);
	const interviews = groupBy(
		db.select({ jobId: interview.jobId, kind: interview.kind }).from(interview).all(),
	);
	const applications = new Map(
		db
			.select({ jobId: application.jobId, date: application.date })
			.from(application)
			.all()
			.map((a) => [a.jobId, a.date]),
	);
	const offered = new Set(
		db
			.select({ jobId: offer.jobId, kind: offer.kind })
			.from(offer)
			.all()
			.filter((o) => o.kind === 'offer')
			.map((o) => o.jobId),
	);
	const matchSources = new Map<number, string>();
	for (const m of db
		.select({ jobId: match.jobId, source: match.source })
		.from(match)
		.where(isNotNull(match.jobId))
		.orderBy(match.id)
		.all())
		if (m.jobId !== null && !matchSources.has(m.jobId)) matchSources.set(m.jobId, m.source);

	return db
		.select({
			id: job.id,
			source: job.source,
			fitScore: job.fitScore,
			statusId: job.statusId,
			createdAt: job.createdAt,
		})
		.from(job)
		.orderBy(job.id)
		.all()
		.map((j) => {
			const history = withoutUndone(events.get(j.id) ?? []);
			// Every status it reached, with the date it got there: the start status dates from
			// creation, the current one from its last move.
			const reached = history.map((e) => ({ role: roles.get(e.to) ?? null, date: dayOf(e.at) }));
			const first = history[0];
			if (first?.from != null)
				reached.unshift({ role: roles.get(first.from) ?? null, date: dayOf(j.createdAt) });
			const last = history[history.length - 1];
			reached.push({
				role: roles.get(j.statusId) ?? null,
				date: dayOf(last ? last.at : j.createdAt),
			});
			const reachedRole = (...rs: string[]) =>
				reached.some((r) => r.role !== null && rs.includes(r.role));

			const messages = inbound.get(j.id) ?? [];
			const firstInbound = earliest(messages.map((m) => m.date));
			const appliedRow = applications.get(j.id) ?? null;
			// The earliest status at Applied or later (first one wins a tie).
			const appliedEntry = reached
				.filter((r) => r.role !== null && APPLIED_OR_LATER.has(r.role))
				.reduce<(typeof reached)[number] | null>(
					(a, r) => (a === null || r.date < a.date ? r : a),
					null,
				);
			const appliedOn = appliedRow ?? appliedEntry?.date ?? null;

			let kind: JobFact['kind'] = null;
			if (j.source !== null && OUTREACH.has(j.source)) kind = 'recruiter';
			else if (appliedOn !== null)
				kind = firstInbound !== null && firstInbound < appliedOn ? 'recruiter' : 'applied';
			else if (firstInbound !== null) kind = 'recruiter';

			let startedOn: string | null = null;
			let replyOn: string | null = null;
			let waitKnown = true;
			if (kind === 'recruiter') startedOn = firstInbound ?? dayOf(j.createdAt);
			if (kind === 'applied' && appliedOn !== null) {
				startedOn = appliedOn;
				replyOn = earliest(
					[
						...messages.map((m) => m.date),
						...reached.filter((r) => r.role !== null && REPLY.has(r.role)).map((r) => r.date),
					].filter((d) => d >= appliedOn),
				);
				// A reply status as the application: that same status is also the earliest reply.
				waitKnown = !(
					appliedRow === null &&
					appliedEntry?.role != null &&
					REPLY.has(appliedEntry.role)
				);
			}

			const kinds = (interviews.get(j.id) ?? []).map((i) => i.kind);
			let stage: JobFact['stage'] = 0;
			if (reachedRole('offer', 'accepted') || offered.has(j.id)) stage = 3;
			else if (reachedRole('interviewing') || kinds.some((k) => k !== 'phone_screen')) stage = 2;
			else if (reachedRole('screen') || kinds.includes('phone_screen')) stage = 1;

			return {
				id: j.id,
				kind,
				startedOn,
				replyOn,
				waitKnown,
				stage,
				source: sourceOf(matchSources.get(j.id), j.source),
				fit: fitOf(j.fitScore),
			};
		});
}
