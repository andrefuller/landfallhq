import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readdirSync,
	readSync,
} from 'node:fs';
import { join } from 'node:path';
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { logosDir } from '../companies/logo.js';
import { uploadsDir } from '../dol/files.js';
import type { Deps } from '../http/context.js';
import { appVersion } from '../version.js';

type ExportDeps = Pick<Deps, 'db' | 'config' | 'now'>;

/** Never exported: credentials and logins. `sqlite_%` and Drizzle's migrations table are internal. */
const LEFT_OUT = new Set(['secret', 'session', '__drizzle_migrations']);
/** Columns never exported, by table. */
const HIDDEN_COLUMNS: Record<string, string[]> = { user: ['password_hash'] };

const quote = (id: string) => `"${id.replaceAll('"', '""')}"`;
/** Rows per batch: a 20,000-character mail is ~20 KB, so a batch stays a few MB at most. */
const BATCH = 200;
const ROWID = '__lfq_rowid';
/** Bytes read from an upload at a time. */
const CHUNK = 64 * 1024;
// No following a symlink, and no blocking on a FIFO swapped in since the listing.
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * Opens `path` for reading only if it is still the regular file that was listed: O_NOFOLLOW refuses
 * a symlink, and the open file must be a regular file with the inode lstat saw. Null otherwise
 * (gone, swapped, or not a file).
 */
function openRegular(path: string): number | null {
	let fd: number;
	try {
		const before = lstatSync(path);
		if (!before.isFile()) return null;
		fd = openSync(path, OPEN_FLAGS);
		const after = fstatSync(fd);
		if (after.isFile() && after.ino === before.ino && after.dev === before.dev) return fd;
	} catch {
		return null;
	}
	closeSync(fd);
	return null;
}

/** The exported tables and the columns to export from each. */
function tablesToExport(sqlite: ExportDeps['db']['$client']): { name: string; cols: string[] }[] {
	return (
		sqlite.prepare("select name from sqlite_master where type = 'table' order by name").all() as {
			name: string;
		}[]
	)
		.map((r) => r.name)
		.filter((n) => !n.startsWith('sqlite_') && !LEFT_OUT.has(n))
		.map((name) => {
			const hidden = HIDDEN_COLUMNS[name] ?? [];
			const cols = (sqlite.prepare(`pragma table_info(${quote(name)})`).all() as { name: string }[])
				.map((c) => c.name)
				.filter((c) => !hidden.includes(c));
			return { name, cols };
		});
}

/**
 * A table's rows (raw SQLite rows, snake_case keys) in batches of `BATCH`, by rowid. Each batch is
 * its own query, so nothing stays open on the shared connection between batches.
 */
function* rowBatches(
	sqlite: ExportDeps['db']['$client'],
	name: string,
	cols: string[],
): Generator<Record<string, unknown>[]> {
	const stmt = sqlite.prepare(
		`select rowid as ${ROWID}, ${cols.map(quote).join(', ')} from ${quote(name)}
		 where rowid > ? order by rowid limit ${BATCH}`,
	);
	let after = -Infinity;
	for (;;) {
		const rows = stmt.all(after) as Record<string, unknown>[];
		if (rows.length === 0) return;
		after = rows[rows.length - 1]?.[ROWID] as number;
		for (const r of rows) delete r[ROWID];
		yield rows;
		if (rows.length < BATCH) return;
	}
}

/** Regular files directly in `dir` (no folders, no symlinks), or none when it can't be read. */
function filesIn(dir: string): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((e) => e.isFile())
			.map((e) => e.name)
			.sort();
	} catch {
		return [];
	}
}

/**
 * One ZIP of everything: `data.json` (every table but secrets, sessions and password hashes),
 * then `uploads/…` and `logos/…`. Streamed: data.json goes into its entry a batch of rows at a
 * time, never as one string, and each file is read in 64 KB pieces only when its turn comes, so memory stays flat
 * however much mail or how many uploads there are (the container has 256 MB, a 96 MB heap). Rows
 * written while an export runs may or may not be in it.
 */
export function exportZip(deps: ExportDeps): ReadableStream<Uint8Array> {
	const { databasePath } = deps.config;
	const sqlite = deps.db.$client;
	// Listed now; a file gone by its turn is left out.
	const dirs = (
		[
			['uploads', uploadsDir(databasePath)],
			['logos', logosDir(databasePath)],
		] as const
	).map(([prefix, dir]) => ({ prefix, dir, files: filesIn(dir) }));

	/** Each `yield` is a step boundary: a pull runs steps until one has sent a chunk. */
	function* steps(zip: Zip): Generator<void> {
		const entry = new ZipDeflate('data.json', { level: 6 });
		zip.add(entry);
		const push = (text: string) => entry.push(strToU8(text));
		const exportedAt = new Date((deps.now ?? Date.now)()).toISOString();
		push(
			`{"exportedAt":${JSON.stringify(exportedAt)},"version":${JSON.stringify(appVersion().version)},"tables":{`,
		);
		let firstTable = true;
		for (const { name, cols } of tablesToExport(sqlite)) {
			push(`${firstTable ? '' : ','}${JSON.stringify(name)}:[`);
			firstTable = false;
			let firstRow = true;
			for (const rows of rowBatches(sqlite, name, cols)) {
				push(`${firstRow ? '' : ','}${rows.map((r) => JSON.stringify(r)).join(',')}`);
				firstRow = false;
				yield;
			}
			push(']');
		}
		entry.push(strToU8('}}'), true);
		yield;
		for (const { prefix, dir, files } of dirs)
			for (const file of files) {
				const fd = openRegular(join(dir, file));
				if (fd === null) continue; // gone, or no longer a regular file, since it was listed
				try {
					const f = new ZipPassThrough(`${prefix}/${file}`);
					zip.add(f);
					// A chunk at a time, read ahead by one so the last push can say it is the last.
					let buf = Buffer.allocUnsafe(CHUNK);
					let n = readSync(fd, buf, 0, CHUNK, null);
					for (;;) {
						const next = Buffer.allocUnsafe(CHUNK);
						const m = n === 0 ? 0 : readSync(fd, next, 0, CHUNK, null);
						f.push(buf.subarray(0, n), m === 0);
						yield;
						if (m === 0) break;
						buf = next;
						n = m;
					}
				} finally {
					closeSync(fd);
				}
			}
		zip.end();
	}

	let work: Generator<void>;
	let sent = 0;
	let finished = false;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			const zip = new Zip((err, chunk, final) => {
				if (err) {
					finished = true;
					return controller.error(err);
				}
				if (chunk.length > 0) {
					controller.enqueue(chunk);
					sent += 1;
				}
				if (final) {
					finished = true;
					controller.close();
				}
			});
			work = steps(zip);
		},
		cancel() {
			// Runs the generator's finally blocks, so an open upload is closed.
			work.return(undefined);
		},
		pull() {
			// Keep going until a chunk is out or the stream is done: a pull that sends nothing would
			// stall the reader (a file gone since it was listed, or a batch still in the deflater).
			const before = sent;
			while (sent === before && !finished) if (work.next().done) return;
		},
	});
}
