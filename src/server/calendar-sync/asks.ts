import { and, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import type { CalendarAskItem } from '../../shared/calendar.js';
import { logoUrl } from '../companies/logo.js';
import { calendarAsk, company, interview, job, status } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { idOf, notFound } from '../http/params.js';
import { createInterview, editInterview } from '../interviews/create.js';
import { SCREEN } from '../mail/plan.js';
import { JOB } from '../schedule/names.js';
import { readSettings } from '../settings.js';

/**
 * The calendar sync's questions (Today → From your calendar): "Add round on {date}?" for an
 * invite from a company in the pipeline, "Was Round n cancelled?" for an invite you declined.
 * Nothing changes until you answer; one that no longer fits (its time passed, a round now follows
 * the invite, the round was changed) is not shown and can't be confirmed.
 */

type Db = Deps['db'];
type Ask = typeof calendarAsk.$inferSelect;
type Round = { id: number; round: number | null; outcome: string; calendarEventId: string | null };

/** Still a question: upcoming, and nothing has answered it another way. */
function live(a: Ask, round: Round | undefined, linked: Set<string>, at: number): boolean {
	if (a.state !== 'open' || Date.parse(a.startsAt) <= at) return false;
	if (a.kind === 'add_round') return !linked.has(a.eventId);
	return round?.outcome === 'pending' && round.calendarEventId === a.eventId;
}

function roundsFor(db: Pick<Db, 'select'>, asks: Ask[]) {
	const ids = asks.flatMap((a) => (a.interviewId ? [a.interviewId] : []));
	const events = asks.map((a) => a.eventId);
	const rounds = new Map<number, Round>(
		(ids.length
			? db
					.select({
						id: interview.id,
						round: interview.round,
						outcome: interview.outcome,
						calendarEventId: interview.calendarEventId,
					})
					.from(interview)
					.where(inArray(interview.id, ids))
					.all()
			: []
		).map((r) => [r.id, r]),
	);
	const linked = new Set(
		events.length
			? db
					.select({ e: interview.calendarEventId })
					.from(interview)
					.where(inArray(interview.calendarEventId, events))
					.all()
					.flatMap((r) => (r.e ? [r.e] : []))
			: [],
	);
	return { rounds, linked };
}

export function listAsks(db: Db, at: number): CalendarAskItem[] {
	const rows = db
		.select({
			ask: calendarAsk,
			job: { id: job.id, title: job.title, company: company.name },
			logo: {
				companyId: company.id,
				storedName: company.logoStoredName,
				at: company.logoUpdatedAt,
			},
		})
		.from(calendarAsk)
		.innerJoin(job, eq(calendarAsk.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.innerJoin(status, eq(job.statusId, status.id))
		.where(and(eq(calendarAsk.state, 'open'), eq(status.isEnd, false)))
		.all()
		.sort((a, b) => Date.parse(a.ask.startsAt) - Date.parse(b.ask.startsAt));
	const { rounds, linked } = roundsFor(
		db,
		rows.map((r) => r.ask),
	);
	return rows.flatMap(({ ask: a, job: j, logo }) => {
		const round = a.interviewId ? rounds.get(a.interviewId) : undefined;
		if (!live(a, round, linked, at)) return [];
		return [
			{
				id: a.id,
				kind: a.kind,
				job: { ...j, logoUrl: logoUrl(logo.companyId, logo.storedName, logo.at) },
				title: a.title,
				startsAt: a.startsAt,
				durationMin: a.durationMin,
				round: round?.round ?? null,
			},
		];
	});
}

/** Yes: adds the round (linked to the invite, so no second event) or cancels it. */
export function confirmAsk(deps: Deps, id: number): 'ok' | 'not_found' | 'conflict' {
	const { db } = deps;
	const at = (deps.now ?? Date.now)();
	const tz = readSettings(db).dol.timeZone;
	const r = db.transaction((tx) => {
		const a = tx.select().from(calendarAsk).where(eq(calendarAsk.id, id)).get();
		if (!a) return 'not_found' as const;
		const { rounds, linked } = roundsFor(tx, [a]);
		const round = a.interviewId ? rounds.get(a.interviewId) : undefined;
		if (!live(a, round, linked, at)) return 'conflict' as const;
		if (a.kind === 'add_round') {
			const iv = createInterview(
				tx,
				a.jobId,
				{
					kind: SCREEN.test(a.title) ? 'phone_screen' : 'other',
					startsAt: a.startsAt,
					durationMin: a.durationMin,
				},
				at,
				tz,
			);
			// Someone else's invite: followed, never edited (spec §10).
			tx.update(interview)
				.set({
					calendarEventId: a.eventId,
					calendarOwned: false,
					calendarDirty: false,
					calendarSyncedAt: at,
				})
				.where(eq(interview.id, iv.id))
				.run();
		} else if (round) editInterview(tx, round.id, { outcome: 'cancelled' }, tz, at);
		tx.update(calendarAsk)
			.set({ state: 'confirmed', decidedAt: at })
			.where(eq(calendarAsk.id, id))
			.run();
		return 'ok' as const;
	});
	if (r === 'ok') deps.scheduler?.kick(JOB.calendar);
	return r;
}

/** No: nothing changes, and the same invite isn't asked about again. */
export function dismissAsk(db: Db, id: number, at: number): 'ok' | 'not_found' | 'conflict' {
	const a = db.select().from(calendarAsk).where(eq(calendarAsk.id, id)).get();
	if (!a) return 'not_found';
	if (a.state !== 'open') return 'conflict';
	db.update(calendarAsk)
		.set({ state: 'dismissed', decidedAt: at })
		.where(and(eq(calendarAsk.id, id), eq(calendarAsk.state, 'open')))
		.run();
	return 'ok';
}

/** /api/calendar/asks */
export function calendarAsksRoutes(deps: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => (deps.now ?? Date.now)();
	app.get('/', (c) => c.json({ asks: listAsks(deps.db, clock()) }));
	for (const [path, run] of [
		['confirm', (id: number) => confirmAsk(deps, id)],
		['dismiss', (id: number) => dismissAsk(deps.db, id, clock())],
	] as const)
		app.post(`/:id/${path}`, (c) => {
			const id = idOf(c.req.param('id'));
			const r = id === null ? 'not_found' : run(id);
			if (r === 'not_found') return c.json(notFound, 404);
			if (r === 'conflict') return c.json({ error: 'conflict' }, 409);
			return c.json({ ok: true });
		});
	return app;
}
