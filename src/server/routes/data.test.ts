import {
	mkdirSync,
	mkdtempSync,
	symlinkSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync, ZipDeflate, ZipPassThrough } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { SECRET_NAMES } from '../../shared/secrets.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { exportZip } from '../data/export.js';
import { openDb } from '../db/client.js';
import { scheduleState } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createSecretStore } from '../secrets.js';
import { keyA } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOON = Date.UTC(2026, 10, 10, 12);

async function setup(opts: { backupDir?: boolean } = {}) {
	const root = mkdtempSync(join(tmpdir(), 'lfq-data-route-'));
	const dataDir = join(root, 'data');
	mkdirSync(join(dataDir, 'uploads'), { recursive: true });
	mkdirSync(join(dataDir, 'uploads', 'sub'));
	mkdirSync(join(dataDir, 'logos'));
	writeFileSync(join(dataDir, 'uploads', 'proof.pdf'), 'pdf-bytes');
	writeFileSync(join(dataDir, 'uploads', 'sub', 'deep.txt'), 'nested');
	writeFileSync(join(dataDir, 'logos', '1.png'), 'png-bytes');
	writeFileSync(join(root, 'outside.txt'), 'outside');
	symlinkSync(join(root, 'outside.txt'), join(dataDir, 'uploads', 'link.txt'));
	const backupDir = join(root, 'backups');
	mkdirSync(backupDir);
	const databasePath = join(dataDir, 'test.db');
	const db = openDb(databasePath);
	const secrets = createSecretStore(db, keyA);
	for (const name of SECRET_NAMES) secrets.set(name, `canary-${name}`);
	const deps: Deps = {
		db,
		config: {
			...loadConfig({
				LANDFALL_SECRET_KEY: keyA.toString('base64'),
				PUBLIC_ORIGIN: ORIGIN,
				DATABASE_PATH: databasePath,
			}),
			backupDir: opts.backupDir === false ? null : backupDir,
		},
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOON,
	};
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp(deps);
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const get = (path: string, withCookie = true) =>
		app.request(path, { headers: withCookie ? { cookie } : {} });
	const post = (path: string) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: '{}',
		});
	return { deps, db, dataDir, backupDir, get, post };
}

const unzip = async (res: Response) => unzipSync(new Uint8Array(await res.arrayBuffer()));

describe('GET /api/data/export', () => {
	it('has every table but the left-out ones, plus the files', async () => {
		const s = await setup();
		const res = await s.get('/api/data/export');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('application/zip');
		expect(res.headers.get('content-disposition')).toContain(
			'filename="landfallhq-export-2026-11-10.zip"',
		);
		const files = await unzip(res);
		expect(Object.keys(files).sort()).toEqual(['data.json', 'logos/1.png', 'uploads/proof.pdf']);
		expect(strFromU8(files['uploads/proof.pdf'] as Uint8Array)).toBe('pdf-bytes');
		const data = JSON.parse(strFromU8(files['data.json'] as Uint8Array));
		expect(Object.keys(data).sort()).toEqual(['exportedAt', 'tables', 'version']);
		expect(new Date(data.exportedAt).toISOString()).toBe(data.exportedAt);
		expect(data.version).toMatch(/^\d+\.\d+\.\d+/);
		const names = Object.keys(data.tables);
		for (const left of ['secret', 'session', '__drizzle_migrations'])
			expect(names).not.toContain(left);
		expect(names.some((n) => n.startsWith('sqlite_'))).toBe(false);
		expect(names).toEqual(
			expect.arrayContaining(['user', 'job', 'setting', 'chat', 'chat_message']),
		);
		expect(data.tables.user).toHaveLength(1);
		expect(data.tables.user[0].username).toBe('casey');
		expect(data.tables.user[0]).not.toHaveProperty('password_hash');
	});

	it('includes rows of other tables', async () => {
		const s = await setup();
		s.db.insert(scheduleState).values({ job: 'backup', lastRunAt: 5, lastOutcome: 'ok' }).run();
		const data = JSON.parse(
			strFromU8((await unzip(await s.get('/api/data/export')))['data.json'] as Uint8Array),
		);
		expect(data.tables.schedule_state[0].job).toBe('backup');
	});

	it('holds no secret, hash or key', async () => {
		const s = await setup();
		const hash = (
			s.db.$client.prepare('select password_hash as h from user').get() as { h: string }
		).h;
		expect(hash.length).toBeGreaterThan(10);
		const files = await unzip(await s.get('/api/data/export'));
		const key = s.deps.config.secretKey;
		const needles = [
			...SECRET_NAMES.map((n) => `canary-${n}`),
			hash,
			key.toString('base64'),
			key.toString('hex'),
		];
		// The secret table's content, not only the values we set.
		const row = s.db.$client.prepare('select * from secret limit 1').get() as Record<
			string,
			unknown
		>;
		const blob = Object.values(row).find((v) => Buffer.isBuffer(v)) as Buffer | undefined;
		expect(blob).toBeDefined();
		needles.push((blob as Buffer).toString('base64'), (blob as Buffer).toString('hex'));
		for (const [name, bytes] of Object.entries(files)) {
			const text = Buffer.from(bytes).toString('latin1');
			for (const needle of needles) expect(text, `${name} has ${needle}`).not.toContain(needle);
		}
	});

	it('streams data.json in pieces: 2,000 mail rows of 20,000 characters', async () => {
		const s = await setup();
		const insert = s.db.$client.prepare(
			`insert into mail_message (gmail_id, thread_id, kind, from_email, text, state, date, created_at)
			 values (?, 't', 'reply', 'a@b.c', ?, 'done', 1, 1)`,
		);
		s.db.$client.transaction(() => {
			for (let i = 0; i < 2000; i++) insert.run(`g${i}`, `${i} `.padEnd(20_000, 'mail text '));
		})();
		const push = vi.spyOn(ZipDeflate.prototype, 'push');
		try {
			const files = unzipSync(new Uint8Array(await new Response(exportZip(s.deps)).arrayBuffer()));
			const data = JSON.parse(strFromU8(files['data.json'] as Uint8Array));
			expect(data.tables.mail_message).toHaveLength(2000);
			expect(data.tables.mail_message[1999].gmail_id).toBe('g1999');
			expect(data.tables.mail_message[0].text).toHaveLength(20_000);
			expect(data.tables.user[0]).not.toHaveProperty('password_hash');
			// Never one big string: many pushes, none more than a batch of rows.
			expect(push.mock.calls.length).toBeGreaterThan(10);
			const biggest = Math.max(...push.mock.calls.map((c) => (c[0] as Uint8Array).length));
			expect(biggest).toBeLessThan(5_000_000);
		} finally {
			push.mockRestore();
		}
	}, 30_000); // Writes and zips 40 MB: seconds on a loaded runner, so not the default 5 s.

	it('finishes without listed uploads that are gone before their turn', async () => {
		const s = await setup();
		writeFileSync(join(s.dataDir, 'uploads', 'q.pdf'), 'gone too');
		writeFileSync(join(s.dataDir, 'uploads', 'zz.pdf'), 'later');
		const stream = exportZip(s.deps);
		unlinkSync(join(s.dataDir, 'uploads', 'proof.pdf'));
		unlinkSync(join(s.dataDir, 'uploads', 'q.pdf'));
		// One read at a time, as a slow client does: each read must get a chunk or the end.
		const reader = stream.getReader();
		const chunks: Uint8Array[] = [];
		const read = async () => {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return 'done';
				chunks.push(value);
				await new Promise((r) => setTimeout(r, 5));
			}
		};
		const timeout = new Promise<'stalled'>((r) => setTimeout(() => r('stalled'), 2000));
		expect(await Promise.race([read(), timeout])).toBe('done');
		const files = unzipSync(new Uint8Array(await new Blob(chunks).arrayBuffer()));
		expect(Object.keys(files).sort()).toEqual(['data.json', 'logos/1.png', 'uploads/zz.pdf']);
	});

	it('streams each upload in pieces, never reading it whole', async () => {
		const s = await setup();
		const big = Buffer.alloc(1024 * 1024 + 7);
		for (let i = 0; i < big.length; i++) big[i] = i % 251;
		writeFileSync(join(s.dataDir, 'uploads', 'big.bin'), big);
		writeFileSync(join(s.dataDir, 'uploads', 'empty.txt'), '');
		const push = vi.spyOn(ZipPassThrough.prototype, 'push');
		try {
			const files = unzipSync(new Uint8Array(await new Response(exportZip(s.deps)).arrayBuffer()));
			expect(Buffer.from(files['uploads/big.bin'] as Uint8Array).equals(big)).toBe(true);
			expect(files['uploads/empty.txt']).toHaveLength(0);
			const sizes = push.mock.calls.map((c) => (c[0] as Uint8Array).length);
			expect(sizes.length).toBeGreaterThan(8);
			expect(Math.max(...sizes)).toBeLessThanOrEqual(128 * 1024);
		} finally {
			push.mockRestore();
		}
	});

	it('skips an upload swapped for a symlink after it was listed', async () => {
		const s = await setup();
		writeFileSync(join(s.dataDir, 'uploads', 'zz.pdf'), 'mine');
		const stream = exportZip(s.deps); // lists zz.pdf as a regular file
		unlinkSync(join(s.dataDir, 'uploads', 'zz.pdf'));
		symlinkSync(join(s.dataDir, '..', 'outside.txt'), join(s.dataDir, 'uploads', 'zz.pdf'));
		const files = unzipSync(new Uint8Array(await new Response(stream).arrayBuffer()));
		expect(Object.keys(files).sort()).toEqual(['data.json', 'logos/1.png', 'uploads/proof.pdf']);
		for (const bytes of Object.values(files))
			expect(Buffer.from(bytes).toString('latin1')).not.toContain('outside');
	});

	it('sends X-Content-Type-Options once', async () => {
		const s = await setup();
		const res = await s.get('/api/data/export');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
	});

	it('needs a session and is no-store', async () => {
		const s = await setup();
		expect((await s.get('/api/data/export', false)).status).toBe(401);
		const ok = await s.get('/api/data/export');
		expect(ok.headers.get('cache-control')).toContain('no-store');
	});
});

describe('/api/data/backup', () => {
	it('reports status with the newest backup file', async () => {
		const s = await setup();
		let r = await s.get('/api/data/backup');
		expect(await r.json()).toEqual({
			enabled: true,
			lastRunAt: null,
			lastOutcome: null,
			lastError: null,
			lastFile: null,
			lastFileAt: null,
		});
		writeFileSync(join(s.backupDir, 'landfallhq-old.tgz'), 'a');
		writeFileSync(join(s.backupDir, 'landfallhq-new.tgz'), 'b');
		writeFileSync(join(s.backupDir, 'other.tgz'), 'c');
		utimesSync(join(s.backupDir, 'landfallhq-old.tgz'), 1000, 1000);
		utimesSync(join(s.backupDir, 'landfallhq-new.tgz'), 2000, 2000);
		utimesSync(join(s.backupDir, 'other.tgz'), 3000, 3000);
		s.db
			.insert(scheduleState)
			.values({ job: 'backup', lastRunAt: 99, lastOutcome: 'error', lastError: 'disk full' })
			.run();
		r = await s.get('/api/data/backup');
		expect(await r.json()).toMatchObject({
			enabled: true,
			lastRunAt: 99,
			lastOutcome: 'error',
			lastError: 'disk full',
			lastFile: 'landfallhq-new.tgz',
		});
	});

	it('reports the newest file and its time with no schedule_state row', async () => {
		const s = await setup();
		writeFileSync(join(s.backupDir, 'landfallhq-2026-11-10-pre-x.tgz'), 'a');
		utimesSync(join(s.backupDir, 'landfallhq-2026-11-10-pre-x.tgz'), 2000, 2000);
		expect(await (await s.get('/api/data/backup')).json()).toMatchObject({
			lastRunAt: null,
			lastFile: 'landfallhq-2026-11-10-pre-x.tgz',
			lastFileAt: 2000000,
		});
	});

	it('is disabled without a folder, and a missing folder is not an error', async () => {
		const s = await setup({ backupDir: false });
		const r = await s.get('/api/data/backup');
		expect(await r.json()).toMatchObject({ enabled: false, lastFile: null });
		expect((await s.post('/api/data/backup')).status).toBe(409);
		expect(await (await s.post('/api/data/backup')).json()).toEqual({ error: 'not_configured' });
	});

	it('Back up now writes a pre-manual file; a second at once is 409 busy', async () => {
		const s = await setup();
		const [a, b] = await Promise.all([s.post('/api/data/backup'), s.post('/api/data/backup')]);
		const results = [a, b].sort((x, y) => x.status - y.status);
		expect(results.map((r) => r.status)).toEqual([200, 409]);
		expect(await results[0]?.json()).toEqual({ file: 'landfallhq-2026-11-10-pre-manual.tgz' });
		expect(await results[1]?.json()).toEqual({ error: 'busy' });
	});

	it('answers 500 backup_failed without the reason', async () => {
		const s = await setup();
		s.deps.config.backupDir = join(s.backupDir, 'missing', 'deeper');
		const r = await s.post('/api/data/backup');
		expect(r.status).toBe(500);
		expect(await r.json()).toEqual({ error: 'backup_failed' });
	});
});
