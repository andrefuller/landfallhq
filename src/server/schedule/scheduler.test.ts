import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { scheduleState } from '../db/schema.js';
import { GoogleAuthError } from '../google/request.js';
import { tempDb } from '../test/helpers.js';
import {
	createScheduler,
	dailyAfter,
	dailyAt,
	every,
	type Job,
	RetrySoon,
	UnknownJobError,
	weeklyAt,
} from './scheduler.js';

const TZ = 'America/New_York';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 2026-11-09 07:00 in New York (EST, UTC-5). */
const SEVEN = Date.UTC(2026, 10, 9, 12);

describe('dailyAfter', () => {
	let mailLast: number | null = null;
	const due = dailyAfter(
		() => '07:00',
		() => mailLast,
	);

	it('waits at the daily time until a mail check that started after it has finished', () => {
		mailLast = SEVEN - 5 * MIN; // the 06:55 check: before the daily time
		expect(due(null, SEVEN, TZ)).toBe(false);
		expect(due(null, SEVEN + 9 * MIN, TZ)).toBe(false);
		mailLast = SEVEN + 2 * MIN; // the 07:02 check finished
		expect(due(null, SEVEN + 10 * MIN, TZ)).toBe(true);
	});

	it('is not due again the same day, nor before the daily time', () => {
		mailLast = SEVEN + 2 * MIN;
		expect(due(SEVEN + 10 * MIN, SEVEN + 3 * HOUR, TZ)).toBe(false);
		mailLast = SEVEN - DAY + 2 * MIN;
		expect(due(null, SEVEN - MIN, TZ)).toBe(false);
	});

	it('never runs while the mail check has never run', () => {
		mailLast = null;
		expect(due(null, SEVEN + HOUR, TZ)).toBe(false);
	});
});

describe('weeklyAt', () => {
	// 2026-11-12 is a Thursday; the week runs Mon 2026-11-09 to Sun 2026-11-15 (EST, UTC-5).
	const THU = Date.UTC(2026, 10, 12, 23); // Thu 18:00
	const due = weeklyAt(
		() => 4,
		() => '18:00',
	);

	it('is due Thursday 18:00, not before, and Saturday when it has not run', () => {
		expect(due(null, THU - MIN, TZ)).toBe(false);
		expect(due(null, THU, TZ)).toBe(true);
		expect(due(THU - 7 * DAY, THU + 2 * DAY, TZ)).toBe(true);
	});

	it('is not due Wednesday', () => {
		expect(due(null, THU - DAY, TZ)).toBe(false);
	});

	it('is not due again after running Thursday', () => {
		expect(due(THU, THU + 2 * DAY, TZ)).toBe(false);
	});

	it('is not due Monday of the next week for last week’s check', () => {
		const mon = Date.UTC(2026, 10, 16, 13);
		expect(due(THU, mon, TZ)).toBe(false);
		// Never run, Monday of the next week: that week's Thursday has not come.
		expect(due(null, mon, TZ)).toBe(false);
	});

	it('Sunday is the last day of a Monday week', () => {
		const sun = weeklyAt(
			() => 0,
			() => '18:00',
		);
		expect(sun(null, THU, TZ)).toBe(false);
		const SUN = Date.UTC(2026, 10, 15, 23);
		expect(sun(null, SUN - MIN, TZ)).toBe(false);
		expect(sun(null, SUN, TZ)).toBe(true);
	});
});

describe('weeklyAt, across the clock change', () => {
	const _THU = Date.UTC(2026, 10, 12, 23); // Thu 2026-11-12 18:00 EST

	it('keeps the local time across daylight saving (week of the 2026-11-01 fall-back)', () => {
		const thu = weeklyAt(
			() => 4,
			() => '18:00',
		);
		const OCT29 = Date.UTC(2026, 9, 29, 22); // Thu 18:00 EDT
		expect(thu(null, OCT29 - MIN, TZ)).toBe(false);
		expect(thu(null, OCT29, TZ)).toBe(true);
		const NOV5 = Date.UTC(2026, 10, 5, 23); // Thu 18:00 EST, the week after
		expect(thu(OCT29, NOV5 - MIN, TZ)).toBe(false);
		expect(thu(OCT29, NOV5, TZ)).toBe(true);
		const sun = weeklyAt(
			() => 0,
			() => '18:00',
		);
		const NOV1 = Date.UTC(2026, 10, 1, 23); // Sun 18:00 EST, the day the clocks went back
		expect(sun(null, NOV1 - MIN, TZ)).toBe(false);
		expect(sun(null, NOV1, TZ)).toBe(true);
	});
});

describe('dailyAt', () => {
	const due = dailyAt(() => '07:00');

	it('is due at, not before, today’s time when it last ran yesterday after it', () => {
		const last = SEVEN - DAY + 5 * MIN;
		expect(due(last, SEVEN - MIN, TZ)).toBe(false);
		expect(due(last, SEVEN, TZ)).toBe(true);
	});

	it('catches up missed days once', () => {
		const now = SEVEN + 2 * HOUR;
		expect(due(SEVEN - 3 * DAY, now, TZ)).toBe(true);
		// After it runs, last = now.
		expect(due(now, now, TZ)).toBe(false);
		expect(due(now, now + 10 * HOUR, TZ)).toBe(false);
	});

	it('is due on the first run once the time has passed', () => {
		expect(due(null, SEVEN - MIN, TZ)).toBe(false);
		expect(due(null, SEVEN, TZ)).toBe(true);
	});

	it('fires once a day across the 2026-11-01 fall-back, never twice or skipped', () => {
		for (const hhmm of ['07:00', '01:30']) {
			const d = dailyAt(() => hhmm);
			let last: number | null = Date.UTC(2026, 9, 30, 12); // Oct 30, before the change
			const fired: string[] = [];
			// Every 15 minutes from Oct 31 00:00Z to Nov 3 00:00Z.
			for (let t = Date.UTC(2026, 9, 31); t < Date.UTC(2026, 10, 3); t += 15 * MIN) {
				if (d(last, t, TZ)) {
					fired.push(new Date(t).toISOString());
					last = t;
				}
			}
			const want =
				hhmm === '07:00'
					? ['2026-10-31T11:00:00.000Z', '2026-11-01T12:00:00.000Z', '2026-11-02T12:00:00.000Z']
					: // 01:30 happens twice on Nov 1: the first (EDT) one counts.
						['2026-10-31T05:30:00.000Z', '2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z'];
			expect(fired).toEqual(want);
		}
	});
});

describe('every', () => {
	it('is due after the interval, or when it never ran', () => {
		const now = SEVEN;
		expect(every(600_000)(now - 599_000, now, TZ)).toBe(false);
		expect(every(600_000)(now - 600_000, now, TZ)).toBe(true);
		expect(every(600_000)(null, now, TZ)).toBe(true);
	});

	it('counts from when the last run finished, when known', () => {
		const now = SEVEN;
		expect(every(600_000)(now - 900_000, now, TZ, now - 300_000)).toBe(false);
		expect(every(600_000)(now - 900_000, now, TZ, now - 600_000)).toBe(true);
	});
});

function setup(jobs: Job[], start = SEVEN) {
	const db = tempDb();
	let t = start;
	const intervals: { fn: () => void; ms: number }[] = [];
	const fakeInterval = ((fn: () => void, ms: number) => {
		intervals.push({ fn, ms });
		return { unref() {} };
	}) as unknown as typeof setInterval;
	const s = createScheduler({ db, jobs, now: () => t, tz: () => TZ, setInterval: fakeInterval });
	const rows = () => db.select().from(scheduleState).all();
	const row = (job: string) => rows().find((r) => r.job === job);
	return { db, s, rows, row, intervals, set: (ms: number) => (t = ms) };
}

const job = (
	name: string,
	run: Job['run'],
	due: Job['due'] = every(10 * MIN),
): Job & {
	calls: number;
} => {
	const j = {
		name,
		calls: 0,
		due,
		run: () => {
			j.calls++;
			return run();
		},
	};
	return j;
};

describe('scheduler', () => {
	it('runs due jobs in order; a throw is recorded and the next still runs', async () => {
		const order: string[] = [];
		const a = job('a', async () => {
			order.push('a');
			throw new Error('boom');
		});
		const b = job('b', async () => {
			order.push('b');
			return { found: 3 };
		});
		const { s, row } = setup([a, b]);
		await s.tick();
		expect(order).toEqual(['a', 'b']);
		expect(row('a')).toMatchObject({
			lastOutcome: 'error',
			lastError: 'boom',
			lastRunAt: SEVEN,
			lastCounts: {},
		});
		expect(row('b')).toMatchObject({
			lastOutcome: 'ok',
			lastError: null,
			lastRunAt: SEVEN,
			lastCounts: { found: 3 },
		});
	});

	it('logs a failed job to the server log, but not a RetrySoon', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const a = job('backup', async () => {
				throw new Error("EACCES: permission denied, open '/backups/x.tgz'");
			});
			const b = job('notify', async () => {
				throw new RetrySoon('ntfy unreachable');
			});
			const { s } = setup([a, b]);
			await s.tick();
			expect(log.mock.calls).toEqual([
				["LandfallHQ: backup failed: EACCES: permission denied, open '/backups/x.tgz'"],
			]);
		} finally {
			log.mockRestore();
		}
	});

	it('runs a job once at a time, across ticks and runNow', async () => {
		let active = 0;
		let most = 0;
		let release = () => {};
		const a = job('a', async () => {
			active++;
			most = Math.max(most, active);
			await new Promise((r) => {
				release = () => r(undefined);
			});
			active--;
			return {};
		});
		const { s, set } = setup([a]);
		const first = s.tick();
		set(SEVEN + 20 * MIN);
		await s.tick();
		await s.runNow('a');
		expect(a.calls).toBe(1);
		expect(most).toBe(1);
		release();
		await first;
	});

	it('Ruling 16: a slow job does not hold up another due job, on this tick or the next', async () => {
		const slow = job('slow', () => new Promise(() => {}));
		const quick = job('quick', async () => ({ sent: 1 }), every(MIN));
		const { s, set, row } = setup([slow, quick]);
		void s.tick();
		await new Promise((r) => setTimeout(r, 0));
		expect(quick.calls).toBe(1);
		expect(row('quick')).toMatchObject({ lastOutcome: 'ok', lastRunAt: SEVEN });
		set(SEVEN + MIN);
		void s.tick();
		await new Promise((r) => setTimeout(r, 0));
		expect(quick.calls).toBe(2);
		expect(row('quick')?.lastRunAt).toBe(SEVEN + MIN);
		expect(slow.calls).toBe(1);
		expect(s.running('slow')).toBe(true);
	});

	it('Ruling 15: RetrySoon records the error but keeps lastRunAt, so the job is due next tick', async () => {
		let fail = true;
		const a = job(
			'a',
			async () => {
				if (fail) throw new RetrySoon('ntfy unreachable');
				return { sent: 1 };
			},
			every(DAY),
		);
		const { s, set, row } = setup([a]);
		await s.tick();
		expect(row('a')).toMatchObject({
			lastOutcome: 'error',
			lastError: 'ntfy unreachable',
			lastRunAt: null,
		});
		fail = false;
		set(SEVEN + MIN);
		await s.tick();
		expect(a.calls).toBe(2);
		expect(row('a')).toMatchObject({ lastOutcome: 'ok', lastError: null, lastRunAt: SEVEN + MIN });
	});

	it('Ruling 15: RetrySoon after a good run keeps the earlier lastRunAt', async () => {
		let fail = false;
		const a = job(
			'a',
			async () => {
				if (fail) throw new RetrySoon('x'.repeat(400));
				return {};
			},
			() => false,
		);
		const { s, set, row } = setup([a]);
		await s.runNow('a');
		fail = true;
		set(SEVEN + MIN);
		await s.runNow('a');
		expect(row('a')).toMatchObject({ lastOutcome: 'error', lastRunAt: SEVEN });
		expect(row('a')?.lastError).toHaveLength(300);
	});

	it('Review Focus 1: GoogleAuthError is recorded once and not retried on the next tick', async () => {
		const g = job('mail', async () => {
			throw new GoogleAuthError();
		});
		const other = job('calendar', async () => ({ events: 1 }));
		const { s, row } = setup([g, other]);
		await s.tick();
		await s.tick();
		expect(g.calls).toBe(1);
		expect(other.calls).toBe(1);
		expect(row('mail')).toMatchObject({ lastOutcome: 'error', lastError: 'google auth' });
		expect(row('calendar')?.lastOutcome).toBe('ok');
	});

	it('caps the stored error at 300 characters', async () => {
		const { s, row } = setup([
			job('a', async () => {
				throw new Error('x'.repeat(1000));
			}),
		]);
		await s.tick();
		expect(row('a')?.lastError).toHaveLength(300);
	});

	it('records { skipped: 1 } as skipped without moving lastRunAt, so it runs once Google is back', async () => {
		let connected = false;
		const g = job('mail', async () => (connected ? { checked: 2 } : { skipped: 1 }));
		const { s, row, set } = setup([g]);
		await s.tick();
		expect(row('mail')).toMatchObject({ lastOutcome: 'skipped', lastRunAt: null });
		connected = true;
		set(SEVEN + MIN);
		await s.tick();
		expect(row('mail')).toMatchObject({
			lastOutcome: 'ok',
			lastRunAt: SEVEN + MIN,
			lastCounts: { checked: 2 },
		});
	});

	it('skips a job that is still running', async () => {
		let release = () => {};
		const g = job(
			'a',
			() =>
				new Promise((r) => {
					release = () => r({});
				}),
		);
		const { s } = setup([g]);
		const first = s.runNow('a');
		await s.runNow('a');
		await s.tick();
		expect(g.calls).toBe(1);
		release();
		await first;
	});

	it('keeps the last run that found something when later runs find nothing or fail', async () => {
		const answers: (Record<string, number> | Error)[] = [
			{ parsed: 5, archived: 5, skipped: 1, skipped_newsletter: 1 },
			{ parsed: 0, archived: 0, skipped: 3, skipped_newsletter: 3 },
			new Error('boom'),
		];
		const a = job(
			'a',
			async () => {
				const next = answers.shift();
				if (next instanceof Error) throw next;
				return next ?? {};
			},
			() => false,
		);
		const { s, row, set } = setup([a]);
		await s.runNow('a');
		const found = {
			lastFoundAt: SEVEN,
			lastFoundCounts: { parsed: 5, archived: 5, skipped: 1, skipped_newsletter: 1 },
		};
		expect(row('a')).toMatchObject(found);
		set(SEVEN + MIN);
		await s.runNow('a');
		expect(row('a')).toMatchObject({ lastRunAt: SEVEN + MIN, ...found });
		set(SEVEN + 2 * MIN);
		await s.runNow('a');
		expect(row('a')).toMatchObject({ lastOutcome: 'error', lastRunAt: SEVEN + 2 * MIN, ...found });
	});

	it('a run that only skipped mail has found nothing', async () => {
		const a = job(
			'a',
			async () => ({ parsed: 0, skipped: 4, skipped_promotions: 4 }),
			() => false,
		);
		const { s, row } = setup([a]);
		await s.runNow('a');
		expect(row('a')).toMatchObject({ lastOutcome: 'ok', lastFoundAt: null, lastFoundCounts: null });
	});

	it('runNow runs a job that is not due; unknown names reject', async () => {
		const g = job(
			'a',
			async () => ({}),
			() => false,
		);
		const { s, row } = setup([g]);
		await s.runNow('a');
		expect(g.calls).toBe(1);
		expect(row('a')?.lastOutcome).toBe('ok');
		await expect(s.runNow('nope')).rejects.toBeInstanceOf(UnknownJobError);
	});

	it('kick runs a job on the next microtask without a tick', async () => {
		const g = job(
			'a',
			async () => ({}),
			() => false,
		);
		const { s } = setup([g]);
		s.kick('a');
		expect(g.calls).toBe(0);
		await Promise.resolve();
		expect(g.calls).toBe(1);
		s.kick('nope'); // never throws
		await Promise.resolve();
	});

	/** A job never due on its own, whose runs each wait for `box.release`. */
	function held(name = 'a') {
		const box = { release: () => {} };
		const g = job(
			name,
			() => new Promise((r) => (box.release = () => r({}))),
			() => false,
		);
		return { g, box };
	}
	const settle = () => new Promise((r) => setTimeout(r, 0));

	it('a kick while the job runs starts exactly one more run after it', async () => {
		const { g, box } = held();
		const { s } = setup([g]);
		s.kick('a');
		await settle();
		expect(g.calls).toBe(1);
		s.kick('a');
		await settle();
		expect(g.calls).toBe(1); // not alongside the run in flight
		box.release();
		await vi.waitFor(() => expect(g.calls).toBe(2));
		expect(s.running('a')).toBe(true);
		box.release();
		await vi.waitFor(() => expect(s.running('a')).toBe(false));
		await settle();
		expect(g.calls).toBe(2);
	});

	it('several kicks during one run coalesce into a single follow-up run', async () => {
		const { g, box } = held();
		const { s } = setup([g]);
		s.kick('a');
		await settle();
		s.kick('a');
		s.kick('a');
		await settle();
		s.kick('a');
		await settle();
		box.release();
		await vi.waitFor(() => expect(g.calls).toBe(2));
		box.release();
		await vi.waitFor(() => expect(s.running('a')).toBe(false));
		await settle();
		expect(g.calls).toBe(2);
	});

	it('a kick during a run started by a tick queues a follow-up too', async () => {
		let release = () => {};
		const g = job('a', () => new Promise((r) => (release = () => r({}))));
		const { s } = setup([g]);
		const ticked = s.tick();
		s.kick('a');
		await settle();
		release();
		await ticked;
		await vi.waitFor(() => expect(g.calls).toBe(2));
		release();
		await vi.waitFor(() => expect(s.running('a')).toBe(false));
	});

	it('stop drops a queued run but still waits for the run in flight; a kick after stop starts nothing', async () => {
		const { g, box } = held();
		const { s, row } = setup([g]);
		s.kick('a');
		await settle();
		s.kick('a'); // queued
		await settle();
		let stopped = false;
		const done = s.stop().then(() => (stopped = true));
		await new Promise((r) => setTimeout(r, 5));
		expect(stopped).toBe(false);
		box.release();
		await done;
		expect(row('a')?.lastOutcome).toBe('ok');
		await settle();
		expect(g.calls).toBe(1);
		expect(s.running('a')).toBe(false);
		s.kick('a');
		await settle();
		expect(g.calls).toBe(1);
	});

	it('start ticks straight away (the catch-up) and then every 60 s; stop ends it', async () => {
		const g = job('a', async () => ({}));
		const { s, intervals, set } = setup([g]);
		s.start();
		await new Promise((r) => setTimeout(r, 0));
		expect(g.calls).toBe(1);
		expect(intervals).toHaveLength(1);
		expect(intervals[0]?.ms).toBe(60_000);
		set(SEVEN + 10 * MIN);
		intervals[0]?.fn();
		await new Promise((r) => setTimeout(r, 0));
		expect(g.calls).toBe(2);
		s.stop();
		set(SEVEN + 20 * MIN);
		intervals[0]?.fn();
		await new Promise((r) => setTimeout(r, 0));
		expect(g.calls).toBe(2);
	});

	it('stop waits for a job in flight, and records its result, before resolving', async () => {
		let release = () => {};
		const g = job('a', () => new Promise((r) => (release = () => r({ done: 1 }))));
		const { s, row } = setup([g]);
		s.start();
		await new Promise((r) => setTimeout(r, 0));
		expect(s.running('a')).toBe(true);
		let stopped = false;
		const done = s.stop().then(() => (stopped = true));
		await new Promise((r) => setTimeout(r, 5));
		expect(stopped).toBe(false);
		release();
		await done;
		expect(row('a')?.lastOutcome).toBe('ok');
		await expect(s.stop()).resolves.toBeUndefined(); // nothing in flight
	});

	it('stop gives up waiting after the grace period, and the late job writes nothing', async () => {
		let release = () => {};
		const g = job('a', () => new Promise((r) => (release = () => r({ done: 1 }))));
		const { s, row } = setup([g]);
		s.start();
		await new Promise((r) => setTimeout(r, 0));
		await s.stop(10);
		release();
		await new Promise((r) => setTimeout(r, 5));
		// The database may be closed by now, so nothing is recorded.
		expect(row('a')).toBeUndefined();
	});

	it('a database failure never rejects from the interval; the next tick still runs', async () => {
		const g = job('a', async () => ({}));
		const { s, db, intervals, set, row } = setup([g]);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const unhandled: unknown[] = [];
		const onUnhandled = (e: unknown) => unhandled.push(e);
		process.on('unhandledRejection', onUnhandled);
		try {
			db.run(sql`alter table schedule_state rename to schedule_state_gone`);
			s.start();
			await new Promise((r) => setTimeout(r, 10));
			expect(g.calls).toBe(0);
			expect(log).toHaveBeenCalledWith('LandfallHQ: scheduler tick failed');
			// Only the fixed message: never the error, which could carry data.
			expect(log.mock.calls.every((c) => c.length === 1)).toBe(true);
			await expect(s.tick()).resolves.toBeUndefined();

			db.run(sql`alter table schedule_state_gone rename to schedule_state`);
			set(SEVEN + MIN);
			intervals[0]?.fn();
			await new Promise((r) => setTimeout(r, 10));
			expect(g.calls).toBe(1);
			expect(row('a')?.lastOutcome).toBe('ok');
			expect(unhandled).toEqual([]);
		} finally {
			s.stop();
			process.off('unhandledRejection', onUnhandled);
			log.mockRestore();
		}
	});

	it('running(name) is true only while that job runs; has(name) knows the jobs', async () => {
		let release = () => {};
		const g = job(
			'a',
			() =>
				new Promise((r) => {
					release = () => r({});
				}),
		);
		const { s } = setup([g]);
		expect(s.has('a')).toBe(true);
		expect(s.has('nope')).toBe(false);
		expect(s.running('a')).toBe(false);
		const p = s.runNow('a');
		expect(s.running('a')).toBe(true);
		release();
		await p;
		expect(s.running('a')).toBe(false);
	});

	it('a run longer than the interval is due again an interval after it finished, not straight away', async () => {
		const box: { set?: (ms: number) => void } = {};
		const slow = job('slow', async () => {
			box.set?.(SEVEN + 15 * MIN);
			return {};
		});
		const { s, set, row } = setup([slow]);
		box.set = set;
		await s.tick();
		expect(row('slow')).toMatchObject({ lastRunAt: SEVEN, lastFinishedAt: SEVEN + 15 * MIN });
		box.set = undefined;
		set(SEVEN + 16 * MIN);
		await s.tick();
		expect(slow.calls).toBe(1);
		set(SEVEN + 25 * MIN);
		await s.tick();
		expect(slow.calls).toBe(2);
	});

	it('a database failure reading one job’s last run still lets the other jobs run that tick', async () => {
		const a = job('a', async () => ({}));
		const b = job('b', async () => ({}));
		const { s, db } = setup([a, b]);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const spy = vi.spyOn(db, 'select').mockImplementationOnce(() => {
			throw new Error('SQLITE_BUSY');
		});
		try {
			await s.tick();
			expect(a.calls).toBe(0);
			expect(b.calls).toBe(1);
			expect(log).toHaveBeenCalledWith('LandfallHQ: scheduler tick failed');
		} finally {
			spy.mockRestore();
			log.mockRestore();
		}
	});

	it('uses the stored last run after a restart', async () => {
		const g = job('a', async () => ({}));
		const { s, db } = setup([g]);
		await s.tick();
		const again = createScheduler({ db, jobs: [g], now: () => SEVEN + 5 * MIN, tz: () => TZ });
		await again.tick();
		expect(g.calls).toBe(1);
	});
});
