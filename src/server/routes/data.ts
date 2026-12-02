import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { todayIn } from '../../shared/dates.js';
import { BackupBusyError, manualName, runBackup } from '../data/backup.js';
import { exportZip } from '../data/export.js';
import { scheduleState } from '../db/schema.js';
import { contentDisposition } from '../dol/files.js';
import type { AppEnv, Deps } from '../http/context.js';
import { JOB } from '../schedule/names.js';
import { readSettings } from '../settings.js';

/** The newest `landfallhq-*.tgz` by mtime (name and mtime in ms); null when the folder is missing or unreadable. */
function newestBackup(dir: string | null): { name: string; mtime: number } | null {
	if (!dir) return null;
	try {
		let best: { name: string; mtime: number } | null = null;
		for (const name of readdirSync(dir)) {
			if (!/^landfallhq-.*\.tgz$/.test(name)) continue;
			const mtime = statSync(join(dir, name)).mtimeMs;
			if (!best || mtime > best.mtime) best = { name, mtime };
		}
		return best;
	} catch {
		return null;
	}
}

/** /api/data: Export everything, and the backup status and Back up now of Settings → Data. */
export function dataRoutes(deps: Deps) {
	const app = new Hono<AppEnv>();

	app.get('/export', (c) => {
		const day = todayIn(readSettings(deps.db).dol.timeZone, new Date((deps.now ?? Date.now)()));
		return c.body(exportZip(deps), 200, {
			'Content-Type': 'application/zip',
			'Content-Disposition': contentDisposition(`landfallhq-export-${day}.zip`),
			// X-Content-Type-Options comes from securityHeaders, like every response.
		});
	});

	app.get('/backup', (c) => {
		const newest = newestBackup(deps.config.backupDir);
		const run = deps.db.select().from(scheduleState).where(eq(scheduleState.job, JOB.backup)).get();
		return c.json({
			enabled: deps.config.backupDir !== null,
			lastRunAt: run?.lastRunAt ?? null,
			lastOutcome: run?.lastOutcome ?? null,
			lastError: run?.lastError ?? null,
			lastFile: newest?.name ?? null,
			lastFileAt: newest ? Math.round(newest.mtime) : null,
		});
	});

	app.post('/backup', async (c) => {
		if (deps.config.backupDir === null) return c.json({ error: 'not_configured' }, 409);
		try {
			const { file } = await runBackup(deps, manualName(deps, 'manual'));
			return c.json({ file });
		} catch (e) {
			if (e instanceof BackupBusyError) return c.json({ error: 'busy' }, 409);
			// The message can hold paths, so it stays in the server log.
			console.error('manual backup failed', e);
			return c.json({ error: 'backup_failed' }, 500);
		}
	});

	return app;
}
