import { execFileSync, spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { setting } from '../db/schema.js';
import { keyA } from '../test/helpers.js';
import { BackupBusyError, backupRunning, pruneBackups, runBackup, takeLock } from './backup.js';

const NOON = Date.UTC(2026, 10, 10, 12);
const HOUR = 3_600_000;
/** Sets a file's mtime `ms` in the past (real time: the sweep and lock compare against the clock). */
const age = (path: string, ms: number) => {
	const t = (Date.now() - ms) / 1000;
	utimesSync(path, t, t);
};

function setup(opts: { backupDir?: 'make' | 'file' | 'none' } = {}) {
	const root = mkdtempSync(join(tmpdir(), 'lfq-bk-'));
	const dataDir = join(root, 'data');
	mkdirSync(join(dataDir, 'uploads'), { recursive: true });
	mkdirSync(join(dataDir, 'logos'), { recursive: true });
	writeFileSync(join(dataDir, 'uploads', 'x.pdf'), 'pdf');
	writeFileSync(join(dataDir, 'logos', '1.png'), 'png');
	const databasePath = join(dataDir, 'landfall.db');
	const db = openDb(databasePath);
	const backupDir = join(root, 'backups');
	if (opts.backupDir === 'file') writeFileSync(backupDir, 'not a folder');
	else if (opts.backupDir !== 'none') mkdirSync(backupDir);
	const config = {
		...loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		databasePath,
		backupDir: opts.backupDir === 'none' ? null : backupDir,
	};
	return { root, dataDir, db, backupDir, deps: { db, config, now: () => NOON } };
}

const list = (file: string) => execFileSync('tar', ['-tzf', file], { encoding: 'utf8' });

describe('runBackup', () => {
	it('writes the nightly archive with landfall.db, uploads and logos', async () => {
		const s = setup();
		const r = await runBackup(s.deps);
		expect(r.file).toBe('landfallhq-nightly-2026-11-10.tgz');
		expect(r.bytes).toBeGreaterThan(0);
		const names = list(join(s.backupDir, r.file)).split('\n');
		expect(names).toContain('landfall.db');
		expect(names).toContain('uploads/x.pdf');
		expect(names).toContain('logos/1.png');
		expect(readdirSync(s.backupDir)).toEqual([r.file]);
		expect(backupRunning()).toBe(false);
	});

	it('uses the given name, and leaves out missing uploads and logos', async () => {
		const s = setup();
		rmSync(join(s.dataDir, 'logos'), { recursive: true });
		rmSync(join(s.dataDir, 'uploads'), { recursive: true });
		const r = await runBackup(s.deps, 'landfallhq-2026-11-10-pre-m4b.tgz');
		expect(r.file).toBe('landfallhq-2026-11-10-pre-m4b.tgz');
		expect(list(join(s.backupDir, r.file)).trim()).toBe('landfall.db');
	});

	it('a second manual backup with the same name the same day gets -2, then -3: none replaced', async () => {
		const s = setup();
		const name = 'landfallhq-2026-11-10-pre-manual.tgz';
		const a = await runBackup(s.deps, name);
		const b = await runBackup(s.deps, name);
		const c = await runBackup(s.deps, name);
		expect([a.file, b.file, c.file]).toEqual([
			name,
			'landfallhq-2026-11-10-pre-manual-2.tgz',
			'landfallhq-2026-11-10-pre-manual-3.tgz',
		]);
		expect(readdirSync(s.backupDir).sort()).toEqual([name, b.file, c.file].sort());
		// Pruning never touches them.
		expect(pruneBackups(s.backupDir, '2027-01-01', 0)).toEqual([]);
	});

	it('a nightly backup run twice the same day keeps one file', async () => {
		const s = setup();
		await runBackup(s.deps);
		const r = await runBackup(s.deps);
		expect(r.file).toBe('landfallhq-nightly-2026-11-10.tgz');
		expect(readdirSync(s.backupDir)).toEqual([r.file]);
	});

	it('restores: the extracted landfall.db has the rows', async () => {
		const s = setup();
		s.db.insert(setting).values({ key: 'probe', value: 'hello', updatedAt: NOON }).run();
		const r = await runBackup(s.deps);
		const out = mkdtempSync(join(tmpdir(), 'lfq-restore-'));
		execFileSync('tar', ['-xzf', join(s.backupDir, r.file), '-C', out]);
		const restored = openDb(join(out, 'landfall.db'));
		const row = restored
			.select()
			.from(setting)
			.all()
			.find((x) => x.key === 'probe');
		expect(row?.value).toBe('hello');
		expect(existsSync(join(out, 'uploads', 'x.pdf'))).toBe(true);
	});

	it('the app connection keeps writing while the backup runs', async () => {
		const s = setup();
		const p = runBackup(s.deps);
		s.db.insert(setting).values({ key: 'during', value: '1', updatedAt: NOON }).run();
		await expect(p).resolves.toMatchObject({ file: 'landfallhq-nightly-2026-11-10.tgz' });
		expect(
			s.db
				.select()
				.from(setting)
				.all()
				.some((x) => x.key === 'during'),
		).toBe(true);
	});

	it('rejects a second run while one is in flight', async () => {
		const s = setup();
		const p = runBackup(s.deps);
		expect(backupRunning()).toBe(true);
		await expect(runBackup(s.deps)).rejects.toBeInstanceOf(BackupBusyError);
		await p;
		expect(backupRunning()).toBe(false);
	});

	it('throws a clear error without backupDir', async () => {
		const s = setup({ backupDir: 'none' });
		await expect(runBackup(s.deps)).rejects.toThrow(/BACKUP_DIR/);
	});

	it('a backup folder that is a file fails and leaves nothing', async () => {
		const s = setup({ backupDir: 'file' });
		await expect(runBackup(s.deps)).rejects.toThrow();
		expect(readdirSync(s.root).sort()).toEqual(['backups', 'data']);
		expect(backupRunning()).toBe(false);
	});

	it('a tar failure rejects and leaves no .tgz, .partial or .tmp-*', async () => {
		if (process.getuid?.() === 0) return; // root reads anything
		const s = setup();
		const pdf = join(s.dataDir, 'uploads', 'x.pdf');
		chmodSync(pdf, 0o000);
		try {
			const err = await runBackup(s.deps).then(
				() => null,
				(e: Error) => e,
			);
			expect(err).toBeInstanceOf(Error);
			expect(err?.message).toMatch(/tar/);
			expect(err?.message.length).toBeLessThanOrEqual(400);
			expect(readdirSync(s.backupDir)).toEqual([]);
			expect(backupRunning()).toBe(false);
		} finally {
			chmodSync(pdf, 0o644);
		}
	});
});

describe('runBackup housekeeping', () => {
	it('removes .tmp-* folders and .partial files left by a killed run, keeps archives', async () => {
		const s = setup();
		mkdirSync(join(s.backupDir, '.tmp-1-2'));
		writeFileSync(join(s.backupDir, '.tmp-1-2', 'landfall.db'), 'x');
		writeFileSync(join(s.backupDir, 'landfallhq-nightly-2026-11-09.tgz.partial'), 'x');
		writeFileSync(join(s.backupDir, 'landfallhq-2026-11-01-pre-m3.tgz'), 'x');
		for (const f of ['.tmp-1-2', 'landfallhq-nightly-2026-11-09.tgz.partial'])
			age(join(s.backupDir, f), 2 * HOUR);
		await runBackup(s.deps);
		expect(readdirSync(s.backupDir).sort()).toEqual([
			'landfallhq-2026-11-01-pre-m3.tgz',
			'landfallhq-nightly-2026-11-10.tgz',
		]);
	});

	it('removes young .tmp-* and .partial too: only the lock holder writes them, so they belong to a dead run', async () => {
		const s = setup();
		mkdirSync(join(s.backupDir, '.tmp-9-9'));
		writeFileSync(join(s.backupDir, 'landfallhq-2026-11-10-pre-x.tgz.partial'), 'x');
		age(join(s.backupDir, '.tmp-9-9'), 30 * 60_000);
		await runBackup(s.deps);
		expect(readdirSync(s.backupDir)).toEqual(['landfallhq-nightly-2026-11-10.tgz']);
	});

	it('a young lock held by a live process is busy and touches nothing', async () => {
		const s = setup();
		const lock = join(s.backupDir, '.backup.lock');
		// The test runner's parent: a process that is certainly alive and isn't this one.
		writeFileSync(lock, `${process.ppid}\n`);
		writeFileSync(join(s.backupDir, 'landfallhq-nightly-2026-11-10.tgz.partial'), 'theirs');
		age(lock, 59 * 60_000);
		await expect(runBackup(s.deps)).rejects.toBeInstanceOf(BackupBusyError);
		expect(readdirSync(s.backupDir).sort()).toEqual([
			'.backup.lock',
			'landfallhq-nightly-2026-11-10.tgz.partial',
		]);
		expect(backupRunning()).toBe(false);
	});

	it('a young lock whose process is gone (an interrupted pnpm backup) is stale, and the backup runs', async () => {
		const s = setup();
		const gone = spawnSync('true').pid; // exited before spawnSync returns
		writeFileSync(join(s.backupDir, '.backup.lock'), `${gone}\n`);
		mkdirSync(join(s.backupDir, '.tmp-1-1'));
		await runBackup(s.deps);
		expect(readdirSync(s.backupDir)).toEqual(['landfallhq-nightly-2026-11-10.tgz']);
	});

	it("a young lock with this process's own id is left from before a restart: stale", async () => {
		const s = setup();
		writeFileSync(join(s.backupDir, '.backup.lock'), `${process.pid}\n`);
		await runBackup(s.deps);
		expect(readdirSync(s.backupDir)).toEqual(['landfallhq-nightly-2026-11-10.tgz']);
	});

	it('a lock file older than an hour is stale even if its process lives: removed, and the backup runs', async () => {
		const s = setup();
		const lock = join(s.backupDir, '.backup.lock');
		writeFileSync(lock, `${process.ppid}\n`);
		age(lock, 2 * HOUR);
		await runBackup(s.deps);
		expect(readdirSync(s.backupDir)).toEqual(['landfallhq-nightly-2026-11-10.tgz']);
	});

	it('two takers of the same stale lock: only one wins, and the loser leaves the winner’s lock', () => {
		const s = setup();
		const lock = join(s.backupDir, '.backup.lock');
		writeFileSync(lock, `${process.ppid}\n`);
		age(lock, 2 * HOUR);
		// Both judge the lock stale; the second takes it over in full before the first acts.
		let won = false;
		expect(() =>
			takeLock(s.backupDir, () => {
				takeLock(s.backupDir);
				won = true;
			}),
		).toThrow(BackupBusyError);
		expect(won).toBe(true);
		// The winner's fresh lock is still there, and nothing else is.
		expect(Date.now() - statSync(lock).mtimeMs).toBeLessThan(HOUR);
		expect(readdirSync(s.backupDir)).toEqual(['.backup.lock']);
	});

	it('a newer lock that reused the stale one’s inode is not taken over (as Linux reuses inodes)', () => {
		const s = setup();
		const lock = join(s.backupDir, '.backup.lock');
		writeFileSync(lock, `${process.ppid}\n`);
		age(lock, 2 * HOUR);
		const fresh = `${process.ppid}\nanother-taker\n`;
		// Same file, so same inode, but another taker's contents: what a reused inode looks like.
		expect(() => takeLock(s.backupDir, () => writeFileSync(lock, fresh))).toThrow(BackupBusyError);
		expect(readFileSync(lock, 'utf8')).toBe(fresh);
		expect(readdirSync(s.backupDir)).toEqual(['.backup.lock']);
	});

	it('holds the lock while it runs and removes it after, on success or failure', async () => {
		const s = setup();
		const p = runBackup(s.deps);
		expect(existsSync(join(s.backupDir, '.backup.lock'))).toBe(true);
		await p;
		expect(existsSync(join(s.backupDir, '.backup.lock'))).toBe(false);
		if (process.getuid?.() === 0) return; // root reads anything
		const pdf = join(s.dataDir, 'uploads', 'x.pdf');
		chmodSync(pdf, 0o000);
		try {
			await expect(runBackup(s.deps, 'landfallhq-fails.tgz')).rejects.toThrow(/tar/);
			expect(existsSync(join(s.backupDir, '.backup.lock'))).toBe(false);
		} finally {
			chmodSync(pdf, 0o644);
		}
	});

	it('rejects a name that is not landfallhq-*.tgz', async () => {
		const s = setup();
		for (const bad of [
			'../x.tgz',
			'x.tgz',
			'landfallhq-a/b.tgz',
			'landfallhq-A.tgz',
			'landfallhq-a.tgz.partial',
		]) {
			await expect(runBackup(s.deps, bad)).rejects.toThrow(/invalid backup file name/);
		}
		expect(readdirSync(s.backupDir)).toEqual([]);
		expect(backupRunning()).toBe(false);
	});
});

describe('pruneBackups', () => {
	it('deletes only nightly files older than keepDays', () => {
		const dir = mkdtempSync(join(tmpdir(), 'lfq-prune-'));
		const names = [
			'landfallhq-nightly-2026-11-04.tgz',
			'landfallhq-nightly-2026-11-09.tgz',
			'landfallhq-nightly-2026-11-10.tgz',
			'landfallhq-nightly-2026-11-23.tgz',
			'landfallhq-2026-11-09-pre-m4a.tgz',
			'notes.txt',
		];
		for (const n of names) writeFileSync(join(dir, n), 'x');
		const deleted = pruneBackups(dir, '2026-11-24', 14);
		expect(deleted.sort()).toEqual([
			'landfallhq-nightly-2026-11-04.tgz',
			'landfallhq-nightly-2026-11-09.tgz',
		]);
		expect(readdirSync(dir).sort()).toEqual([
			'landfallhq-2026-11-09-pre-m4a.tgz',
			'landfallhq-nightly-2026-11-10.tgz',
			'landfallhq-nightly-2026-11-23.tgz',
			'notes.txt',
		]);
	});
});
