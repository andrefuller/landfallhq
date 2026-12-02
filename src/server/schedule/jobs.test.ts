import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startScan } from '../audit/scan.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { checkBoards } from '../boards/check.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { scheduleState, watchedBoard } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';
import { googleJob, JOB, registerJobs } from './jobs.js';
import { every, RetrySoon } from './scheduler.js';

const deps = (): Deps => {
	const db = tempDb();
	return {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		googleFetch: (async () => {
			throw new Error('Google must not be called');
		}) as typeof fetch,
	};
};

describe('jobs', () => {
	it('names the M4a jobs', () => {
		expect(Object.values(JOB)).toEqual([
			'mail',
			'daily',
			'calendar',
			'followups',
			'audit',
			'reminders',
			'dol_shortfall',
			'backup',
			'boards',
		]);
	});

	it('a Google job returns { skipped: 1 } without calling Google when not connected', async () => {
		let called = false;
		const j = googleJob(deps(), JOB.mail, every(600_000), async () => {
			called = true;
			return { checked: 1 };
		});
		expect(j.name).toBe('mail');
		expect(await j.run()).toEqual({ skipped: 1 });
		expect(called).toBe(false);
	});

	it('registers the mail check every 10 minutes and the daily clean-up at dailyTime', async () => {
		const d = deps();
		const jobs = registerJobs(d);
		expect(jobs.map((j) => j.name)).toEqual([
			'mail',
			'daily',
			'calendar',
			'followups',
			'audit',
			'reminders',
			'dol_shortfall',
			'backup',
			'boards',
		]);
		const [mail, daily, calendar, followups] = jobs;
		const t = Date.UTC(2026, 10, 9, 12);
		expect(mail?.due(t - 9 * 60_000, t, 'UTC')).toBe(false);
		expect(mail?.due(t - 10 * 60_000, t, 'UTC')).toBe(true);
		// Not connected: skipped without calling Google.
		expect(await mail?.run()).toEqual({ skipped: 1 });
		// 07:00 by default.
		expect(daily?.due(t - 86_400_000, Date.UTC(2026, 10, 9, 6, 59), 'UTC')).toBe(false);
		expect(daily?.due(t - 86_400_000, Date.UTC(2026, 10, 9, 7), 'UTC')).toBe(true);
		expect(await daily?.run()).toEqual({ deleted: 0, rescored: 0 });
		// Calendar sync: every 10 minutes, skipped while Google isn't connected.
		expect(calendar?.due(t - 9 * 60_000, t, 'UTC')).toBe(false);
		expect(calendar?.due(t - 10 * 60_000, t, 'UTC')).toBe(true);
		expect(await calendar?.run()).toEqual({ skipped: 1 });
		// Follow-ups: daily at dailyTime once that morning's mail check has finished,
		// skipped while Google isn't connected.
		expect(followups?.due(t - 86_400_000, Date.UTC(2026, 10, 9, 6, 59), 'UTC')).toBe(false);
		expect(followups?.due(t - 86_400_000, Date.UTC(2026, 10, 9, 7), 'UTC')).toBe(false);
		d.db
			.insert(scheduleState)
			.values({ job: 'mail', lastRunAt: Date.UTC(2026, 10, 9, 7, 1), lastOutcome: 'ok' })
			.run();
		expect(followups?.due(t - 86_400_000, Date.UTC(2026, 10, 9, 7, 2), 'UTC')).toBe(true);
		expect(await followups?.run()).toEqual({ skipped: 1 });
	});

	it('runs the audit scan every minute, only while a scan is requested', async () => {
		const d = deps();
		const audit = registerJobs(d).find((j) => j.name === JOB.audit);
		const t = Date.UTC(2026, 10, 9, 12);
		enableDol(d.db);
		expect(audit?.due(null, t, 'UTC')).toBe(false);
		startScan(d.db, t);
		expect(audit?.due(null, t, 'UTC')).toBe(true);
		expect(audit?.due(t - 59_000, t, 'UTC')).toBe(false);
		expect(audit?.due(t - 60_000, t, 'UTC')).toBe(true);
		// Not connected: skipped without calling Google.
		expect(await audit?.run()).toEqual({ skipped: 1 });
		// A requested scan does not wake the job while DOL is off.
		enableDol(d.db, false);
		expect(audit?.due(null, t, 'UTC')).toBe(false);
	});

	describe('backup job', () => {
		const backupDeps = (withDir: boolean) => {
			const root = mkdtempSync(join(tmpdir(), 'lfq-bkjob-'));
			const d = deps();
			const databasePath = join(root, 'data', 'landfall.db');
			d.db = openDb(databasePath);
			d.config = { ...d.config, databasePath, backupDir: withDir ? join(root, 'backups') : null };
			d.now = () => Date.UTC(2026, 10, 10, 12);
			return { d, root };
		};

		it('is due at 03:00, on start, and after 24 h, but not at 10:00 after a 03:00 run', () => {
			const job = registerJobs(deps()).find((j) => j.name === JOB.backup);
			const at = (h: number, m = 0) => Date.UTC(2026, 10, 10, h, m);
			expect(job?.due(at(3) - 86_400_000, at(3), 'UTC')).toBe(true);
			expect(job?.due(null, at(10), 'UTC')).toBe(true);
			expect(job?.due(at(10) - 25 * 3_600_000, at(10), 'UTC')).toBe(true);
			expect(job?.due(at(3, 1), at(10), 'UTC')).toBe(false);
		});

		it('is skipped without a backup folder', async () => {
			const { d } = backupDeps(false);
			const job = registerJobs(d).find((j) => j.name === JOB.backup);
			expect(await job?.run()).toEqual({ skipped: 1 });
		});

		it('backs up, then prunes old nightly files', async () => {
			const { d, root } = backupDeps(true);
			const dir = join(root, 'backups');
			mkdirSync(dir);
			writeFileSync(join(dir, 'landfallhq-nightly-2026-10-01.tgz'), 'old');
			const job = registerJobs(d).find((j) => j.name === JOB.backup);
			const r = await job?.run();
			expect(r?.pruned).toBe(1);
			expect(r?.bytes).toBeGreaterThan(0);
			expect(readdirSync(dir)).toEqual(['landfallhq-nightly-2026-11-10.tgz']);
		});

		it('a busy backup (a manual one, or another process) retries next minute', async () => {
			const { d, root } = backupDeps(true);
			const dir = join(root, 'backups');
			mkdirSync(dir);
			writeFileSync(join(dir, '.backup.lock'), '1\n'); // another process, just now
			const job = registerJobs(d).find((j) => j.name === JOB.backup);
			const err = await job?.run().then(
				() => null,
				(e: unknown) => e,
			);
			expect(err).toBeInstanceOf(RetrySoon);
			expect((err as Error).message).toBe('a backup is already running');
		});

		it('a failed backup throws and prunes nothing', async () => {
			const { d, root } = backupDeps(true);
			const dir = join(root, 'backups');
			writeFileSync(dir, 'a file, not a folder');
			const job = registerJobs(d).find((j) => j.name === JOB.backup);
			await expect(job?.run()).rejects.toThrow();
		});
	});

	it('a failed backup does not prune old nightly files', async () => {
		if (process.getuid?.() === 0) return; // root reads anything
		const root = mkdtempSync(join(tmpdir(), 'lfq-bkfail-'));
		const d = deps();
		const databasePath = join(root, 'data', 'landfall.db');
		d.db = openDb(databasePath);
		const dir = join(root, 'backups');
		mkdirSync(dir);
		mkdirSync(join(root, 'data', 'uploads'));
		const pdf = join(root, 'data', 'uploads', 'x.pdf');
		writeFileSync(pdf, 'pdf');
		chmodSync(pdf, 0o000);
		d.config = { ...d.config, databasePath, backupDir: dir };
		d.now = () => Date.UTC(2026, 10, 10, 12);
		const old = 'landfallhq-nightly-2026-10-01.tgz';
		writeFileSync(join(dir, old), 'old');
		try {
			const job = registerJobs(d).find((j) => j.name === JOB.backup);
			await expect(job?.run()).rejects.toThrow(/tar/);
			expect(readdirSync(dir)).toEqual([old]);
		} finally {
			chmodSync(pdf, 0o644);
		}
	});

	it('runs the watched-board check at the daily time', async () => {
		const d = deps();
		d.db
			.insert(watchedBoard)
			.values({
				kind: 'lever',
				slug: 'acme',
				company: 'Acme',
				url: 'https://jobs.lever.co/acme',
				addedAt: 0,
			})
			.run();
		d.boardFetch = (async () =>
			new Response('[]', {
				headers: { 'content-type': 'application/json' },
			})) as unknown as typeof fetch;
		const job = registerJobs(d).find((j) => j.name === JOB.boards);
		const t = Date.UTC(2026, 10, 9, 12);
		expect(job?.due(t - 86_400_000, Date.UTC(2026, 10, 9, 6, 59), 'UTC')).toBe(false);
		expect(job?.due(t - 86_400_000, Date.UTC(2026, 10, 9, 7), 'UTC')).toBe(true);
		expect(await job?.run()).toEqual({ boards: 1, failed: 0, added: 0, merged: 0, gone: 0 });
		expect(d.db.select().from(watchedBoard).get()?.lastError).toBeNull();
	});

	it('a board check already running makes the boards job retry next minute', async () => {
		const d = deps();
		d.db
			.insert(watchedBoard)
			.values({
				kind: 'lever',
				slug: 'acme',
				company: 'Acme',
				url: 'https://jobs.lever.co/acme',
				addedAt: 0,
			})
			.run();
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		d.boardFetch = (async () => {
			await gate;
			return new Response('[]', { headers: { 'content-type': 'application/json' } });
		}) as unknown as typeof fetch;
		const first = checkBoards(d);
		const job = registerJobs(d).find((j) => j.name === JOB.boards);
		try {
			const err = await job?.run().then(
				() => null,
				(e: unknown) => e,
			);
			expect(err).toBeInstanceOf(RetrySoon);
			expect((err as Error).message).toBe('a board check is already running');
		} finally {
			release();
			await first;
		}
	});

	it('registers only jobs with a JOB name', () => {
		const names: string[] = Object.values(JOB);
		for (const j of registerJobs(deps())) expect(names).toContain(j.name);
	});
});
