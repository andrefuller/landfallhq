import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Db, openDb } from '../db/client.js';
import { setting } from '../db/schema.js';
import { readSettings, writeSettingKey } from '../settings.js';

const newDbPath = () => join(tmpdir(), `lfq-${randomUUID()}`, 'test.db');

let template: string | null = null;
/** A migrated, seeded database, made once per test file: migrating takes ~40 ms, a copy ~1 ms. */
function templateDb() {
	if (template) return template;
	const path = newDbPath();
	const db = openDb(path);
	// Everything into the main file, so copying it alone copies the whole database.
	db.$client.pragma('wal_checkpoint(TRUNCATE)');
	db.$client.close();
	template = path;
	return path;
}

/**
 * A fresh database of its own: a copy of the template, opened as the app opens one (finding
 * nothing to migrate, ~5 ms in all). Making each one from scratch took a test that made several
 * past the 5 s timeout under a full run's load.
 */
export const tempDb = () => {
	const path = newDbPath();
	mkdirSync(dirname(path), { recursive: true });
	copyFileSync(templateDb(), path);
	return openDb(path);
};
export const keyA = Buffer.alloc(32, 1);
export const keyB = Buffer.alloc(32, 2);

/** Mail reading defaults to Claude; tests that exercise the Ollama path ask for it explicitly. */
export function mailOnOllama(db: ReturnType<typeof tempDb>) {
	const value = JSON.stringify({
		tasks: { mail_triage: { provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0 } },
	});
	db.insert(setting)
		.values({ key: 'ai', value, updatedAt: 0 })
		.onConflictDoUpdate({ target: setting.key, set: { value } })
		.run();
}

/** DOL tracking starts off; tests that exercise it switch it on first. */
export function enableDol(db: Pick<Db, 'insert' | 'select'>, on = true) {
	writeSettingKey(db, 'dol', { ...readSettings(db).dol, enabled: on }, 0);
}
