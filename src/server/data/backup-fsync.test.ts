import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { keyA } from '../test/helpers.js';
import { runBackup } from './backup.js';

vi.mock('node:fs', async (original) => {
	const real = await original<typeof import('node:fs')>();
	return { ...real, fsyncSync: vi.fn(real.fsyncSync), renameSync: vi.fn(real.renameSync) };
});

describe('runBackup durability', () => {
	it('flushes the finished archive to disk before renaming it into place', async () => {
		const root = mkdtempSync(join(tmpdir(), 'lfq-bkf-'));
		const dataDir = join(root, 'data');
		mkdirSync(dataDir);
		writeFileSync(join(dataDir, 'placeholder'), '');
		const databasePath = join(dataDir, 'landfall.db');
		const db = openDb(databasePath);
		const backupDir = join(root, 'backups');
		mkdirSync(backupDir);
		const config = {
			...loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
			databasePath,
			backupDir,
		};
		const fsync = vi.mocked(fs.fsyncSync);
		const rename = vi.mocked(fs.renameSync);
		fsync.mockClear();
		rename.mockClear();
		await runBackup({ db, config, now: () => Date.UTC(2026, 10, 10, 12) });
		expect(fsync).toHaveBeenCalled();
		expect(rename).toHaveBeenCalledOnce();
		expect(fsync.mock.invocationCallOrder[0]).toBeLessThan(rename.mock.invocationCallOrder[0] ?? 0);
	});
});
