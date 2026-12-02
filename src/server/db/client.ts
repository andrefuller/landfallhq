import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { type BetterSQLite3Database, drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema.js';
import { seedDefaults } from './seed.js';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

// Same relative path in src/ (dev, tests) and dist/ (build copies migrations next to this file).
const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

export function openDb(path: string): Db {
	if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
	const client = new Database(path);
	client.pragma('journal_mode = WAL');
	client.pragma('busy_timeout = 5000');
	const db = drizzle(client, { schema });
	// The migrator runs in a transaction, where `PRAGMA foreign_keys=OFF` in a migration is
	// ignored. Table rebuilds (DROP TABLE) would then cascade-delete child rows, so keep FKs
	// off for the whole migration, verify afterwards, and always turn them back on.
	client.pragma('foreign_keys = OFF');
	try {
		migrate(db, { migrationsFolder });
		const broken = client.pragma('foreign_key_check') as unknown[];
		if (broken.length > 0) throw new Error('foreign key violations after migration');
	} finally {
		client.pragma('foreign_keys = ON');
	}
	seedDefaults(db);
	return db;
}
