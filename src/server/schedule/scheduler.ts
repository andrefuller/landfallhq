import { eq } from 'drizzle-orm';
import { addDays, todayIn, weekOf, zonedIso } from '../../shared/dates.js';
import { foundSomething } from '../../shared/google.js';
import type { Db } from '../db/client.js';
import { scheduleState } from '../db/schema.js';

/** `run` returns counts only. `{ skipped: 1 }` alone means it did nothing (e.g. Google not connected). */
export type Job = {
	name: string;
	/** `last` is when the last run started; `finished` when it ended (null for older rows). */
	due(last: number | null, now: number, tz: string, finished?: number | null): boolean;
	run(): Promise<Record<string, number>>;
};

export type Scheduler = {
	start(): void;
	/**
	 * Stops the timer, then waits up to `graceMs` for jobs in flight so they can finish and record
	 * before the database closes. A job still running after that records nothing.
	 */
	stop(graceMs?: number): Promise<void>;
	tick(): Promise<void>;
	runNow(name: string): Promise<void>;
	/**
	 * Runs a job soon, without waiting. While it is running, one more run starts when it ends
	 * (several kicks meanwhile make one run). After stop, nothing.
	 */
	kick(name: string): void;
	/** Whether a job with this name is registered. */
	has(name: string): boolean;
	/** Whether that job is running right now. */
	running(name: string): boolean;
};

export class UnknownJobError extends Error {
	constructor() {
		super('unknown job');
		this.name = 'UnknownJobError';
	}
}

/**
 * Thrown by a job that should try again on the next tick (a failed push, a busy backup): the error
 * is recorded, but `lastRunAt` stays put, so the job's due rule still fires next minute.
 */
export class RetrySoon extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'RetrySoon';
	}
}

const INTERVAL_MS = 60_000;
/** Under Docker's 10 s stop timeout, so the database still closes cleanly. */
const STOP_GRACE_MS = 8_000;
const ERROR_MAX = 300;

/**
 * Due when it never ran or `ms` has passed since it finished (since it started, for a row from
 * before finish times were kept). A run longer than `ms` is not due again the moment it ends.
 */
export const every =
	(ms: number): Job['due'] =>
	(last, now, _tz, finished) => {
		const from = finished ?? last;
		return from === null || now - from >= ms;
	};

/**
 * Due when the last run was before today's `hhmm` in `tz` and it's now at or after it. Missed days
 * catch up once: the run sets `last` to now, past today's time. A time repeated by daylight saving
 * counts once (zonedIso takes the first); a skipped one moves forward.
 */
export const dailyAt =
	(hhmm: () => string): Job['due'] =>
	(last, now, tz) => {
		const at = Date.parse(zonedIso(todayIn(tz, new Date(now)), hhmm(), tz));
		return now >= at && (last === null || last < at);
	};

/**
 * `dailyAt`, but only once a run of another job that started at or after today's `hhmm` has
 * finished (`otherLast` is its recorded start, written when it ends). Follow-ups use it so the
 * morning's mail check has seen any reply before a follow-up is drafted.
 */
export const dailyAfter =
	(hhmm: () => string, otherLast: () => number | null): Job['due'] =>
	(last, now, tz) => {
		if (!dailyAt(hhmm)(last, now, tz)) return false;
		const at = Date.parse(zonedIso(todayIn(tz, new Date(now)), hhmm(), tz));
		const other = otherLast();
		return other !== null && other >= at;
	};

/**
 * Due once a week: at or after this (Monday–Sunday) week's `day` (0 = Sunday) at `hhmm` in `tz`,
 * and the last run before that moment. A missed time catches up later
 * in the same week; a new week starts over, so last week's check never fires on its Monday.
 */
export const weeklyAt =
	(day: () => number, hhmm: () => string): Job['due'] =>
	(last, now, tz) => {
		const w = weekOf(todayIn(tz, new Date(now)));
		const d = day();
		let target = w.start;
		for (let i = 0; i < 7; i++) {
			target = addDays(w.start, i);
			if (new Date(`${target}T12:00:00Z`).getUTCDay() === d) break;
		}
		const at = Date.parse(zonedIso(target, hhmm(), tz));
		return now >= at && (last === null || last < at);
	};

const isSkip = (counts: Record<string, number>) => {
	const keys = Object.keys(counts);
	return keys.length === 1 && keys[0] === 'skipped';
};

export function createScheduler(deps: {
	db: Db;
	jobs: Job[];
	now: () => number;
	tz: () => string;
	setInterval?: typeof setInterval;
}): Scheduler {
	const { db, jobs, now, tz } = deps;
	const running = new Set<string>();
	/** Jobs kicked while running: each runs once more when its run ends. */
	const queued = new Set<string>();
	const inFlight = new Set<Promise<void>>();
	let timer: ReturnType<typeof setInterval> | undefined;
	let stopped = false;
	/** Set once stop has stopped waiting: the database may be closing. */
	let closing = false;

	const lastOf = (name: string) => {
		const r = db.select().from(scheduleState).where(eq(scheduleState.job, name)).get();
		return { started: r?.lastRunAt ?? null, finished: r?.lastFinishedAt ?? null };
	};

	/** `lastRunAt` undefined leaves both run times as they were (a skip, or RetrySoon). */
	const record = (
		job: string,
		row: Omit<typeof scheduleState.$inferInsert, 'job' | 'lastRunAt' | 'lastFinishedAt'>,
		lastRunAt: number | undefined,
	) => {
		if (closing) return;
		const times = lastRunAt === undefined ? {} : { lastRunAt, lastFinishedAt: now() };
		db.insert(scheduleState)
			.values({ job, lastRunAt: null, ...row, ...times })
			.onConflictDoUpdate({ target: scheduleState.job, set: { ...row, ...times } })
			.run();
	};

	const run = (job: Job): Promise<void> => {
		const p = runOnce(job);
		inFlight.add(p);
		void p.finally(() => inFlight.delete(p));
		return p;
	};

	const runOnce = async (job: Job) => {
		if (running.has(job.name)) return;
		running.add(job.name);
		const startedAt = now();
		try {
			const counts = await job.run();
			if (isSkip(counts)) {
				record(
					job.name,
					{ lastOutcome: 'skipped', lastCounts: counts, lastError: null },
					undefined,
				);
			} else {
				record(
					job.name,
					{
						lastOutcome: 'ok',
						lastCounts: counts,
						lastError: null,
						...(foundSomething(counts) ? { lastFoundAt: startedAt, lastFoundCounts: counts } : {}),
					},
					startedAt,
				);
			}
		} catch (e) {
			// The message only: never the error object, which could carry request or mail data.
			const message = (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX);
			// Also in the server log, so a failing nightly backup shows in `docker compose logs`.
			// A RetrySoon tries again next minute; logging each one would flood the log.
			if (!(e instanceof RetrySoon)) console.error(`landfallhq: ${job.name} failed: ${message}`);
			record(
				job.name,
				{ lastOutcome: 'error', lastCounts: {}, lastError: message },
				e instanceof RetrySoon ? undefined : startedAt,
			);
		} finally {
			running.delete(job.name);
			if (queued.delete(job.name) && !stopped) run(job).catch(() => {});
		}
	};

	const find = (name: string) => {
		const job = jobs.find((j) => j.name === name);
		if (!job) throw new UnknownJobError();
		return job;
	};

	/**
	 * Starts every due job that isn't running, without waiting for the one before (ruling 16), then
	 * waits for them all. A slow job never holds up the others, on this tick or the next: `running`
	 * keeps each job to one run at a time.
	 */
	const tick = async () => {
		if (stopped) return;
		const started: Promise<void>[] = [];
		let failed = false;
		for (const job of jobs) {
			if (stopped) break;
			if (running.has(job.name)) continue;
			let last: ReturnType<typeof lastOf>;
			try {
				last = lastOf(job.name);
			} catch {
				// A database failure for one job mustn't stop the others; it is tried next tick.
				failed = true;
				continue;
			}
			let due: boolean;
			try {
				due = job.due(last.started, now(), tz(), last.finished);
			} catch {
				// A bad setting (time or zone) mustn't stop the other jobs.
				due = false;
			}
			if (due) started.push(run(job));
		}
		// Never reject: the interval would make it an unhandled rejection, which ends the
		// process. A fixed message only; the error could carry data.
		if (failed) console.error('landfallhq: scheduler tick failed');
		const settled = await Promise.allSettled(started);
		if (settled.some((r) => r.status === 'rejected'))
			console.error('landfallhq: scheduler tick failed');
	};

	const runNow = async (name: string) => run(find(name));

	return {
		start() {
			if (timer !== undefined) return;
			stopped = false;
			closing = false;
			void tick();
			timer = (deps.setInterval ?? setInterval)(() => void tick(), INTERVAL_MS);
			(timer as { unref?: () => void }).unref?.();
		},
		async stop(graceMs = STOP_GRACE_MS) {
			stopped = true;
			queued.clear();
			if (timer !== undefined) clearInterval(timer);
			timer = undefined;
			if (inFlight.size > 0) {
				let wait: ReturnType<typeof setTimeout> | undefined;
				await Promise.race([
					Promise.allSettled([...inFlight]),
					new Promise((r) => {
						wait = setTimeout(r, graceMs);
					}),
				]);
				clearTimeout(wait);
			}
			closing = true;
		},
		tick,
		runNow,
		has: (name) => jobs.some((j) => j.name === name),
		running: (name) => running.has(name),
		kick(name) {
			queueMicrotask(() => {
				if (stopped) return;
				if (running.has(name)) {
					if (jobs.some((j) => j.name === name)) queued.add(name);
					return;
				}
				runNow(name).catch(() => {});
			});
		},
	};
}
