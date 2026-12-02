import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import {
	company,
	dolActivity,
	interview,
	job,
	pushSent,
	scheduleState,
	setting,
	status,
} from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { JOB, registerJobs } from '../schedule/jobs.js';
import { createScheduler, RetrySoon } from '../schedule/scheduler.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA } from '../test/helpers.js';
import { dueInterviewPushes, runDolShortfall, runReminders } from './reminders.js';

// Interview Wed 2026-11-11 10:00 EST = 15:00Z. Evening time 19:00 EST Tue = 2026-11-11T00:00Z.
const STARTS = '2026-11-11T10:00:00-05:00';
const START_MS = Date.parse(STARTS);
const EVENING = Date.parse('2026-11-11T00:00:00Z');
const MIN = 60_000;
const TZ = 'America/New_York';

function setup(opts: { url?: string; token?: boolean; topic?: string; fetch?: typeof fetch } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-rem-'));
	const path = join(dir, 'test.db');
	const db = openDb(path);
	const env: NodeJS.ProcessEnv = {
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		DATABASE_PATH: path,
	};
	if (opts.url !== undefined) env.NTFY_URL = opts.url;
	const secrets = createSecretStore(db, keyA);
	if (opts.token) secrets.set('ntfy_token', 'tok');
	if (opts.topic)
		db.insert(setting)
			.values({ key: 'notify', value: JSON.stringify({ topic: opts.topic }), updatedAt: 0 })
			.run();
	const deps: Deps = {
		db,
		config: loadConfig(env),
		secrets,
		limiter: createLoginLimiter(),
		ntfyFetch: opts.fetch,
	};
	const st = db.select().from(status).get();
	const co = db.insert(company).values({ name: 'Acme' }).returning().get();
	const j = db
		.insert(job)
		.values({
			companyId: co.id,
			title: 'Dev',
			statusId: st?.id ?? 1,
			createdAt: 1,
			updatedAt: 1,
			lastActivityAt: 1,
		})
		.returning()
		.get();
	const add = (v: Partial<typeof interview.$inferInsert> = {}) =>
		db
			.insert(interview)
			.values({ jobId: j.id, kind: 'onsite', startsAt: STARTS, createdAt: 1, ...v })
			.returning()
			.get();
	return { deps, db, add };
}

const bodies = (r: { body: string }[]) => r.map((x) => x.body);

describe('dueInterviewPushes', () => {
	it('evening push is due from 19:00 the day before until midnight', () => {
		const { db, add } = setup();
		add({ remindMinutes: 0 });
		expect(dueInterviewPushes(db, EVENING - 1)).toEqual([]);
		const due = dueInterviewPushes(db, EVENING);
		expect(bodies(due)).toEqual(['Interview tomorrow 10:00 AM · Acme']);
		expect(due[0]?.key).toMatch(/^interview:\d+:evening:/);
		expect(due[0]?.key.endsWith(`:${START_MS}`)).toBe(true);
		// 23:59 local the day before
		expect(dueInterviewPushes(db, Date.parse('2026-11-11T04:59:00Z'))).toHaveLength(1);
	});

	it('drops the evening push on the interview day, even if never sent; the lead push stays', () => {
		const { db, add } = setup();
		const iv = add();
		// 00:00 local on the day (05:00Z), lead window not yet open
		expect(dueInterviewPushes(db, Date.parse('2026-11-11T05:00:00Z'))).toEqual([]);
		// created and first seen 08:30 local: only the lead push (9:00 opens at 14:00Z)
		expect(dueInterviewPushes(db, START_MS - 30 * MIN).map((d) => d.key)).toEqual([
			`interview:${iv.id}:lead:60:${START_MS}`,
		]);
	});

	it('lead push is due from 60 minutes before until the start', () => {
		const { db, add } = setup();
		add({ remindEvening: false });
		expect(dueInterviewPushes(db, START_MS - 61 * MIN)).toEqual([]);
		const due = dueInterviewPushes(db, START_MS - 60 * MIN);
		expect(bodies(due)).toEqual(['Interview at 10:00 AM · Acme']);
		expect(due[0]?.key).toMatch(/:lead:60:/);
		expect(dueInterviewPushes(db, START_MS)).toEqual([]);
		expect(dueInterviewPushes(db, START_MS + MIN)).toEqual([]);
	});

	it('per-interview overrides: evening off, lead 0 off, lead 15 moves it', () => {
		const { db, add } = setup();
		const a = add({ remindEvening: false, remindMinutes: 0 });
		expect(dueInterviewPushes(db, EVENING)).toEqual([]);
		expect(dueInterviewPushes(db, START_MS - 30 * MIN)).toEqual([]);
		db.update(interview).set({ remindMinutes: 15 }).run();
		expect(dueInterviewPushes(db, START_MS - 30 * MIN)).toEqual([]);
		expect(dueInterviewPushes(db, START_MS - 15 * MIN).map((d) => d.key)).toEqual([
			`interview:${a.id}:lead:15:${START_MS}`,
		]);
	});

	it('honours the notify settings and notify.interviews off', () => {
		const { db, add } = setup();
		add();
		db.insert(setting)
			.values({
				key: 'notify',
				value: JSON.stringify({ leadMinutes: 30, eveningTime: '20:00' }),
				updatedAt: 0,
			})
			.run();
		expect(dueInterviewPushes(db, EVENING)).toEqual([]);
		expect(dueInterviewPushes(db, EVENING + 60 * MIN)).toHaveLength(1);
		expect(dueInterviewPushes(db, START_MS - 31 * MIN)).toEqual([]);
		expect(dueInterviewPushes(db, START_MS - 30 * MIN)).toHaveLength(1);
	});

	it('never for a cancelled interview, no startsAt, or a sent key', () => {
		const { db, add } = setup();
		add({ outcome: 'cancelled' });
		add({ startsAt: null });
		expect(dueInterviewPushes(db, EVENING)).toEqual([]);
		expect(dueInterviewPushes(db, START_MS - 10 * MIN)).toEqual([]);
		const ok = add();
		const [k] = dueInterviewPushes(db, EVENING);
		expect(k?.key).toContain(`interview:${ok.id}:`);
		db.insert(pushSent)
			.values({ key: k?.key ?? '', sentAt: 1 })
			.run();
		expect(dueInterviewPushes(db, EVENING)).toEqual([]);
	});

	it('keys on the instant: the same start written another way sends nothing new', () => {
		const { db, add } = setup();
		const iv = add();
		const at = START_MS - 10 * MIN; // the evening push is gone; the lead push is due
		const sendAll = (now: number) => {
			for (const d of dueInterviewPushes(db, now))
				db.insert(pushSent).values({ key: d.key, sentAt: 1 }).run();
		};
		const first = dueInterviewPushes(db, at).map((d) => d.key);
		expect(first).toEqual([`interview:${iv.id}:lead:60:${START_MS}`]);
		sendAll(at);
		db.update(interview).set({ startsAt: '2026-11-11T15:00:00.000Z' }).run();
		expect(dueInterviewPushes(db, at)).toEqual([]);
		// And the evening key, the night before.
		db.update(interview).set({ startsAt: STARTS }).run();
		const [ev] = dueInterviewPushes(db, EVENING);
		expect(ev?.key).toBe(`interview:${iv.id}:evening:${START_MS}`);
		sendAll(EVENING);
		db.update(interview).set({ startsAt: '2026-11-11T15:00:00.000Z' }).run();
		expect(dueInterviewPushes(db, EVENING)).toEqual([]);
	});

	it('moving the interview arms new keys; the old sent key does not block them', () => {
		const { db, add } = setup();
		const iv = add();
		const [old] = dueInterviewPushes(db, EVENING);
		db.insert(pushSent)
			.values({ key: old?.key ?? '', sentAt: 1 })
			.run();
		const moved = '2026-11-11T14:00:00-05:00';
		db.update(interview).set({ startsAt: moved }).run();
		const due = dueInterviewPushes(db, EVENING);
		expect(due.map((d) => d.key)).toEqual([`interview:${iv.id}:evening:${Date.parse(moved)}`]);
		expect(due[0]?.body).toBe('Interview tomorrow 2:00 PM · Acme');
	});
	it('never sends the evening push on the interview day itself, even at the evening time', () => {
		const { db, add } = setup();
		// Wed 2026-11-11 21:00 EST: the evening time that day (19:00) is the same day, not the day before.
		add({ startsAt: '2026-11-11T21:00:00-05:00' });
		const tueEvening = Date.parse('2026-11-11T00:00:00Z'); // Tue 19:00 EST
		const wedEvening = Date.parse('2026-11-12T00:00:00Z'); // Wed 19:00 EST
		expect(bodies(dueInterviewPushes(db, tueEvening))).toEqual([
			'Interview tomorrow 9:00 PM · Acme',
		]);
		// Never sent Tuesday: by Wednesday evening it is dropped, and the lead push isn't due until 20:00.
		expect(dueInterviewPushes(db, wedEvening)).toEqual([]);
		expect(bodies(dueInterviewPushes(db, wedEvening + 60 * MIN))).toEqual([
			'Interview at 9:00 PM · Acme',
		]);
	});

	it('the evening push uses the day before’s own offset across daylight saving', () => {
		const { db, add } = setup();
		// Fall back: Sun 2026-11-01 10:00 EST; the evening before is Sat 19:00 EDT (UTC-4) = 23:00Z.
		add({ startsAt: '2026-11-01T10:00:00-05:00', remindMinutes: 0 });
		const sat = Date.parse('2026-10-31T23:00:00Z');
		expect(dueInterviewPushes(db, sat - MIN)).toEqual([]);
		expect(bodies(dueInterviewPushes(db, sat))).toEqual(['Interview tomorrow 10:00 AM · Acme']);
		const spring = setup();
		// Spring forward: Sun 2026-03-08 10:00 EDT; the evening before is Sat 19:00 EST (UTC-5) = 00:00Z.
		spring.add({ startsAt: '2026-03-08T10:00:00-04:00', remindMinutes: 0 });
		const sat2 = Date.parse('2026-03-08T00:00:00Z');
		expect(dueInterviewPushes(spring.db, sat2 - MIN)).toEqual([]);
		expect(bodies(dueInterviewPushes(spring.db, sat2))).toEqual([
			'Interview tomorrow 10:00 AM · Acme',
		]);
	});
});

describe('runReminders', () => {
	const okFetch = () => {
		const calls: string[] = [];
		const f = (async (_u: string, init?: RequestInit) => {
			calls.push(String(init?.body));
			return new Response('{}');
		}) as unknown as typeof fetch;
		return { calls, f };
	};
	const clock = (t: number) => (deps: Deps) => ({ ...deps, now: () => t });

	it('sends due pushes, records keys, and does not repeat them', async () => {
		const { calls, f } = okFetch();
		const { deps, db, add } = setup({ url: 'http://ntfy', token: true, topic: 'x', fetch: f });
		add();
		const d = clock(EVENING)(deps);
		expect(await runReminders(d)).toEqual({ sent: 1 });
		expect(calls).toEqual(['Interview tomorrow 10:00 AM · Acme']);
		expect(db.select().from(pushSent).all()).toHaveLength(1);
		expect(await runReminders(d)).toEqual({ sent: 0 });
		expect(calls).toHaveLength(1);
	});

	it('throws on a failed send and records only the pushes that succeeded', async () => {
		let n = 0;
		const f = (async () => {
			n += 1;
			return new Response('{}', { status: n === 1 ? 200 : 500 });
		}) as unknown as typeof fetch;
		const { deps, db, add } = setup({ url: 'http://ntfy', token: true, topic: 'x', fetch: f });
		add();
		add();
		await expect(runReminders(clock(EVENING)(deps))).rejects.toThrow('ntfy unreachable');
		expect(db.select().from(pushSent).all()).toHaveLength(1);
		const r = setup({
			url: 'http://ntfy',
			token: true,
			topic: 'x',
			fetch: (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch,
		});
		r.add();
		await expect(runReminders(clock(EVENING)(r.deps))).rejects.toThrow('ntfy rejected');
		expect(r.db.select().from(pushSent).all()).toEqual([]);
	});

	it('sends the evening and lead pushes together when both fall due in one tick', async () => {
		const { calls, f } = okFetch();
		const { deps, db, add } = setup({ url: 'http://ntfy', token: true, topic: 'x', fetch: f });
		// Thu 2026-11-12 00:30 EST: at Wed 23:30 the evening push (from 19:00) and the 1-hour lead are both due.
		const iv = add({ startsAt: '2026-11-12T00:30:00-05:00' });
		const start = Date.parse('2026-11-12T05:30:00Z');
		const d = clock(start - 60 * MIN)(deps);
		expect(await runReminders(d)).toEqual({ sent: 2 });
		expect(calls).toEqual(['Interview tomorrow 12:30 AM · Acme', 'Interview at 12:30 AM · Acme']);
		expect(
			db
				.select()
				.from(pushSent)
				.all()
				.map((r) => r.key)
				.sort(),
		).toEqual(
			[`interview:${iv.id}:evening:${start}`, `interview:${iv.id}:lead:60:${start}`].sort(),
		);
		expect(await runReminders(d)).toEqual({ sent: 0 });
		expect(calls).toHaveLength(2);
	});

	it('is skipped with nothing configured, recording nothing', async () => {
		const { deps, db, add } = setup();
		add();
		expect(await runReminders(clock(EVENING)(deps))).toEqual({ skipped: 1 });
		expect(db.select().from(pushSent).all()).toEqual([]);
	});

	it('is skipped when notify.interviews is off, and sends nothing when nothing is due', async () => {
		const { calls, f } = okFetch();
		const { deps, db, add } = setup({ url: 'http://ntfy', token: true, topic: 'x', fetch: f });
		add();
		expect(await runReminders(clock(EVENING - MIN)(deps))).toEqual({ sent: 0 });
		db.update(setting)
			.set({ value: JSON.stringify({ topic: 'x', interviews: false }) })
			.run();
		expect(await runReminders(clock(EVENING)(deps))).toEqual({ skipped: 1 });
		expect(calls).toEqual([]);
	});
});

describe('runDolShortfall', () => {
	// Thu 2026-11-12 18:00 EST; the week is Mon 2026-11-09 to Sun 2026-11-15.
	const THU = Date.parse('2026-11-12T23:00:00Z');
	const okFetch = () => {
		const calls: string[] = [];
		const f = (async (_u: string, init?: RequestInit) => {
			calls.push(String(init?.body));
			return new Response('{}');
		}) as unknown as typeof fetch;
		return { calls, f };
	};
	const log = (db: ReturnType<typeof setup>['db'], n: number, date = '2026-11-10') => {
		for (let i = 0; i < n; i++)
			db.insert(dolActivity)
				.values({
					type: 'employer_contact',
					state: 'logged',
					date,
					employer: `Co ${i}`,
					position: 'Dev',
					method: 'Online',
					origin: 'manual',
					loggedAt: 1,
					createdAt: 1,
					updatedAt: 1,
				})
				.run();
	};
	const go = (n: number) => {
		const { calls, f } = okFetch();
		const s = setup({ url: 'http://ntfy', token: true, topic: 'x', fetch: f });
		enableDol(s.db);
		log(s.db, n);
		return { ...s, calls, d: { ...s.deps, now: () => THU } };
	};

	it('sends the plural when 1 of 3 is logged, keyed by week', async () => {
		const { d, calls, db } = go(1);
		expect(await runDolShortfall(d)).toEqual({ sent: 1 });
		expect(calls).toEqual(['DOL: 2 more activities needed this week']);
		expect(
			db
				.select()
				.from(pushSent)
				.all()
				.map((r) => r.key),
		).toEqual(['dol:2026-11-09']);
	});

	it('Ruling 8: a suggested entry is not counted, as on the Today ring', async () => {
		const { d, calls, db } = go(1);
		for (let i = 0; i < 2; i++)
			db.insert(dolActivity)
				.values({
					type: 'employer_contact',
					state: 'suggested',
					date: '2026-11-10',
					employer: `Suggested ${i}`,
					position: 'Dev',
					method: 'Online',
					origin: 'manual',
					createdAt: 1,
					updatedAt: 1,
				})
				.run();
		expect(await runDolShortfall(d)).toEqual({ sent: 1 });
		expect(calls).toEqual(['DOL: 2 more activities needed this week']);
	});

	it('sends the singular when 2 of 3 is logged', async () => {
		const { d, calls } = go(2);
		expect(await runDolShortfall(d)).toEqual({ sent: 1 });
		expect(calls).toEqual(['DOL: 1 more activity needed this week']);
	});

	it('sends nothing when the week is met', async () => {
		const { d, calls } = go(3);
		expect(await runDolShortfall(d)).toEqual({ sent: 0 });
		expect(calls).toEqual([]);
	});

	it('does not send twice in the same week', async () => {
		const { d, calls } = go(1);
		await runDolShortfall(d);
		expect(await runDolShortfall(d)).toEqual({ sent: 0 });
		expect(calls).toHaveLength(1);
	});

	it('is skipped while DOL is off, sending and recording nothing', async () => {
		const { d, calls, db } = go(1);
		enableDol(db, false);
		expect(await runDolShortfall(d)).toEqual({ skipped: 1 });
		expect(calls).toEqual([]);
		expect(db.select().from(pushSent).all()).toEqual([]);
	});

	it('skips when the switch is off or ntfy is not configured, recording nothing', async () => {
		const off = go(1);
		off.db
			.insert(setting)
			.values({
				key: 'notify',
				value: JSON.stringify({ topic: 'x', dolShortfall: false }),
				updatedAt: 0,
			})
			.onConflictDoUpdate({
				target: setting.key,
				set: { value: JSON.stringify({ topic: 'x', dolShortfall: false }) },
			})
			.run();
		expect(await runDolShortfall(off.d)).toEqual({ skipped: 1 });
		const bare = setup();
		enableDol(bare.db);
		log(bare.db, 1);
		expect(await runDolShortfall({ ...bare.deps, now: () => THU })).toEqual({ skipped: 1 });
		expect(bare.db.select().from(pushSent).all()).toEqual([]);
	});

	it('Ruling 15: an unreachable send retries next minute; once sent, not again that week', async () => {
		let up = false;
		const calls: string[] = [];
		const f = (async (_u: string, init?: RequestInit) => {
			if (!up) throw new TypeError('fetch failed');
			calls.push(String(init?.body));
			return new Response('{}');
		}) as unknown as typeof fetch;
		const s = setup({ url: 'http://ntfy', token: true, topic: 'x', fetch: f });
		enableDol(s.db);
		log(s.db, 1);
		let t = THU;
		const d = { ...s.deps, now: () => t };
		await expect(runDolShortfall(d)).rejects.toBeInstanceOf(RetrySoon);
		const shortfall = registerJobs(d).find((j) => j.name === JOB.dolShortfall);
		if (!shortfall) throw new Error('no job');
		const sched = createScheduler({ db: s.db, jobs: [shortfall], now: () => t, tz: () => TZ });
		const row = () => s.db.select().from(scheduleState).get();
		await sched.tick();
		expect(row()).toMatchObject({
			lastOutcome: 'error',
			lastError: 'ntfy unreachable',
			lastRunAt: null,
		});
		t = THU + MIN;
		expect(shortfall.due(row()?.lastRunAt ?? null, t, TZ)).toBe(true);
		up = true;
		await sched.tick();
		expect(row()).toMatchObject({ lastOutcome: 'ok', lastRunAt: THU + MIN });
		expect(calls).toEqual(['DOL: 2 more activities needed this week']);
		expect(
			s.db
				.select()
				.from(pushSent)
				.all()
				.map((r) => r.key),
		).toEqual(['dol:2026-11-09']);
		t = THU + 2 * 24 * 60 * MIN;
		expect(shortfall.due(row()?.lastRunAt ?? null, t, TZ)).toBe(false);
	});

	it('throws on a failed send and records nothing', async () => {
		const s = setup({
			url: 'http://ntfy',
			token: true,
			topic: 'x',
			fetch: (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch,
		});
		enableDol(s.db);
		await expect(runDolShortfall({ ...s.deps, now: () => THU })).rejects.toThrow('ntfy rejected');
		expect(s.db.select().from(pushSent).all()).toEqual([]);
	});
});
