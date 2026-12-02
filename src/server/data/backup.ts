import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
	closeSync,
	createWriteStream,
	existsSync,
	fsyncSync,
	linkSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { addDays, todayIn } from '../../shared/dates.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';

type BackupDeps = Pick<Deps, 'db' | 'config' | 'now'>;

const NIGHTLY = /^landfallhq-nightly-(\d{4}-\d{2}-\d{2})\.tgz$/;
const NAME = /^landfallhq-[a-z0-9-]+\.tgz$/;
const STDERR_MAX = 300;
const LOCK = '.backup.lock';
/** A lock or leftover older than this belongs to a run that died, not one in flight. */
const STALE_MS = 3_600_000;

const ageOf = (path: string) => Date.now() - statSync(path).mtimeMs;

/**
 * Whether a lock belongs to a run that is gone: older than an hour, or written by a process that no
 * longer exists (an interrupted `pnpm backup`), or by this process's id before a restart reused it
 * (this process isn't backing up: `runBackup` checks `running` first).
 */
function lockIsStale(lock: string): boolean {
	if (ageOf(lock) >= STALE_MS) return true;
	// The first line is the holder's pid; a lock from before 2026-11-14 has only that line.
	const pid = Number(readFileSync(lock, 'utf8').split('\n')[0]?.trim());
	if (!Number.isInteger(pid) || pid <= 0) return false;
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0); // signal 0 only checks that the process exists
		return false;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'ESRCH';
	}
}

/** A lock's contents, or null when it is gone or unreadable. */
function lockText(path: string): string | null {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return null;
	}
}

/**
 * Creates the lock with O_EXCL. It holds the pid and a random token, and the token is what tells
 * this lock from any other: an inode number can't, since Linux hands a freed one straight to the
 * next new file. Returns the lock's contents, so the release removes only this lock.
 */
function createLock(lock: string): string {
	const text = `${process.pid}\n${randomUUID()}\n`;
	const fd = openSync(lock, 'wx');
	try {
		writeSync(fd, text);
		return text;
	} finally {
		closeSync(fd);
	}
}

/**
 * Takes `{dir}/.backup.lock` with O_EXCL, so a backup in another process (`pnpm backup` runs in its
 * own exec, in the same container) is seen too. A live holder is busy. A stale lock is first moved
 * aside under a name of our own: rename is atomic, so of two takers that both judged it stale only
 * one moves that file, and the other, finding it moved a newer lock (other contents), puts it back
 * and is busy. Then O_EXCL decides who creates the new lock. `beforeTakeover` is for tests only:
 * it runs between judging the lock stale and moving it. Returns the new lock's contents.
 */
export function takeLock(dir: string, beforeTakeover?: () => void): string {
	const lock = join(dir, LOCK);
	try {
		return createLock(lock);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
	}
	let judged: string | null;
	try {
		judged = lockText(lock);
		if (judged === null || !lockIsStale(lock)) throw new BackupBusyError();
	} catch {
		throw new BackupBusyError(); // live, or gone or unreadable: another run owns the moment
	}
	beforeTakeover?.();
	// A `.tmp-` name, so the sweep clears it if this process dies before removing it.
	const aside = join(dir, `.tmp-lock-${process.pid}-${randomUUID()}`);
	let moved = true;
	try {
		renameSync(lock, aside);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
		moved = false; // another taker moved it first; O_EXCL below decides
	}
	if (moved) {
		if (lockText(aside) !== judged) {
			// Not the stale lock: a newer taker's. Put it back (link never replaces one) and step aside.
			try {
				linkSync(aside, lock);
			} catch {}
			rmSync(aside, { force: true });
			throw new BackupBusyError();
		}
		rmSync(aside, { force: true });
	}
	try {
		return createLock(lock);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new BackupBusyError();
		throw e;
	}
}

/** Removes the lock only if it is still the one this run created. */
function releaseLock(dir: string, mine: string): void {
	const lock = join(dir, LOCK);
	if (lockText(lock) === mine) rmSync(lock, { force: true });
}

let running = false;

/** Whether a backup is in flight in this process. */
export const backupRunning = () => running;

export class BackupBusyError extends Error {
	constructor() {
		super('a backup is already running');
		this.name = 'BackupBusyError';
	}
}

const today = (deps: BackupDeps) =>
	todayIn(readSettings(deps.db).dol.timeZone, new Date((deps.now ?? Date.now)()));

export const nightlyName = (deps: BackupDeps) => `landfallhq-nightly-${today(deps)}.tgz`;
export const manualName = (deps: BackupDeps, label: string) =>
	`landfallhq-${today(deps)}-pre-${label}.tgz`;

/**
 * Copies the live database (SQLite online backup, the app keeps running), then archives it with
 * uploads/ and logos/ into `{backupDir}/{name}` (a manual name already taken gets -2, -3, …). The
 * archive is written to `.partial` and published only on success; the staging folder and the `.partial` are always removed. `{backupDir}/.backup.lock`
 * keeps it to one backup at a time across processes.
 */
export async function runBackup(
	deps: BackupDeps,
	name = nightlyName(deps),
): Promise<{ file: string; bytes: number }> {
	if (!NAME.test(name)) throw new Error('invalid backup file name');
	if (running) throw new BackupBusyError();
	running = true;
	const dir = deps.config.backupDir;
	const partial = dir ? join(dir, `${name}.partial`) : '';
	const staging = dir ? join(dir, `.tmp-${(deps.now ?? Date.now)()}-${process.pid}`) : '';
	let held: string | null = null;
	try {
		if (!dir) throw new Error('BACKUP_DIR is not set, so there is nowhere to write the backup');
		held = takeLock(dir);
		const dataDir = dirname(deps.config.databasePath);
		// Leftovers of a run that was killed: a plaintext db copy and half-written archives. Only the
		// lock holder writes these, and we hold it, so any that exist belong to a dead run.
		for (const f of readdirSync(dir)) {
			if (!f.startsWith('.tmp-') && !f.endsWith('.partial')) continue;
			try {
				// A lock moved aside belongs to a taker that may still be deciding: only an old one is left over.
				if (f.startsWith('.tmp-lock-') && ageOf(join(dir, f)) < STALE_MS) continue;
				rmSync(join(dir, f), { recursive: true, force: true });
			} catch {}
		}
		mkdirSync(staging);
		await deps.db.$client.backup(join(staging, 'landfall.db'));
		const folders = ['uploads', 'logos'].filter((f) => existsSync(join(dataDir, f)));
		const tar = spawn(
			'tar',
			// GNU tar rejects a trailing `-C dir` with nothing after it, so add it only with folders.
			[
				'-cf',
				'-',
				'-C',
				staging,
				'landfall.db',
				...(folders.length > 0 ? ['-C', dataDir, ...folders] : []),
			],
			{ stdio: ['ignore', 'pipe', 'pipe'] },
		);
		let stderr = '';
		tar.stderr.on('data', (c: Buffer) => {
			if (stderr.length < 2000) stderr += c.toString();
		});
		const exited = new Promise<number | null>((resolve, reject) => {
			tar.once('error', reject);
			tar.once('close', resolve);
		});
		exited.catch(() => {}); // surfaced below; avoids an unhandled rejection if the pipe fails first
		await pipeline(tar.stdout, createGzip(), createWriteStream(partial));
		const code = await exited;
		if (code !== 0) {
			throw new Error(`tar exited with code ${code}: ${stderr.trim().slice(0, STDERR_MAX)}`);
		}
		// On disk before it takes its final name, so a crash can't leave a complete-looking empty file.
		const fd = openSync(partial, 'r');
		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		// A nightly run again the same day replaces that day's file; any other backup never replaces
		// one: a name taken gets -2, -3, … Checked under the backup lock, so no other backup can take
		// the name in between (the lock makes check-then-rename safe).
		let file = name;
		if (!NIGHTLY.test(name))
			for (let n = 2; existsSync(join(dir, file)); n++) file = name.replace(/\.tgz$/, `-${n}.tgz`);
		renameSync(partial, join(dir, file));
		return { file, bytes: statSync(join(dir, file)).size };
	} finally {
		// Cleanup must never mask the real error or leave the flag set (a path under a file throws
		// ENOTDIR). Without the lock nothing here is ours: another process may own the `.partial`.
		if (held !== null && dir) {
			for (const p of [staging, partial]) {
				try {
					rmSync(p, { recursive: true, force: true });
				} catch {}
			}
			releaseLock(dir, held);
		}
		running = false;
	}
}

/** Deletes nightly files dated before `today - keepDays`; nothing else is ever touched. */
export function pruneBackups(dir: string, todayDate: string, keepDays: number): string[] {
	const cutoff = addDays(todayDate, -keepDays);
	const deleted: string[] = [];
	for (const f of readdirSync(dir)) {
		const m = NIGHTLY.exec(f);
		if (m?.[1] && m[1] < cutoff) {
			unlinkSync(join(dir, f));
			deleted.push(f);
		}
	}
	return deleted;
}
