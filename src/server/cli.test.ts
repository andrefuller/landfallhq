import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findUser, userCount } from './auth/users.js';
import { type CliIo, runCli } from './cli.js';
import { openDb } from './db/client.js';
import { keyA } from './test/helpers.js';

function harness(passwords: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const io: CliIo = {
		readPassword: async () => passwords.shift() ?? '',
		out: (s) => out.push(s),
		err: (s) => err.push(s),
	};
	const env = {
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		DATABASE_PATH: join(tmpdir(), `lfq-${randomUUID()}`, 'cli.db'),
	};
	return { io, env, out, err, db: () => openDb(env.DATABASE_PATH) };
}

const pw = 'correct-horse-battery';

describe('cli', () => {
	it('user:create creates the single user', async () => {
		const h = harness([pw, pw]);
		expect(await runCli(['user:create', '--username', 'casey'], h.io, h.env)).toBe(0);
		expect(h.out.join('\n')).toContain('created user casey');
		expect(userCount(h.db())).toBe(1);
	});

	it('second user:create → exit 1, already exists', async () => {
		const h = harness([pw, pw, pw, pw]);
		await runCli(['user:create', '--username', 'casey'], h.io, h.env);
		expect(await runCli(['user:create', '--username', 'sam'], h.io, h.env)).toBe(1);
		expect(h.err.join('\n')).toMatch(/already exists/);
	});

	it('mismatched confirmation → exit 1, no user', async () => {
		const h = harness([pw, `${pw}x`]);
		expect(await runCli(['user:create', '--username', 'casey'], h.io, h.env)).toBe(1);
		expect(userCount(h.db())).toBe(0);
	});

	it('weak password → exit 1 mentioning 12 characters', async () => {
		const h = harness(['short', 'short']);
		expect(await runCli(['user:create', '--username', 'casey'], h.io, h.env)).toBe(1);
		expect(h.err.join('\n')).toMatch(/12 characters/);
	});

	it('reset-password works for the user and fails for a missing one', async () => {
		const h = harness([pw, pw, 'another-long-password', 'another-long-password', pw, pw]);
		await runCli(['user:create', '--username', 'casey'], h.io, h.env);
		expect(await runCli(['user:reset-password', '--username', 'casey'], h.io, h.env)).toBe(0);
		expect(findUser(h.db(), 'casey')).not.toBeNull();
		expect(await runCli(['user:reset-password', '--username', 'ghost'], h.io, h.env)).toBe(1);
	});

	it('user:status prints the count', async () => {
		const h = harness([]);
		expect(await runCli(['user:status'], h.io, h.env)).toBe(0);
		expect(h.out).toContain('users: 0');
	});

	it('unknown command → exit 2 with usage', async () => {
		const h = harness([]);
		expect(await runCli(['nope'], h.io, h.env)).toBe(2);
		expect(h.err.join('\n')).toMatch(/usage/i);
	});

	it('backup [label] writes landfallhq-DATE-pre-LABEL.tgz; a bad label exits 2', async () => {
		const h = harness([]);
		const dir = join(tmpdir(), `lfq-clibk-${randomUUID()}`);
		mkdirSync(dir, { recursive: true });
		const env = { ...h.env, BACKUP_DIR: dir };
		expect(await runCli(['backup'], h.io, env)).toBe(0);
		expect(h.out.at(-1)).toMatch(/^landfallhq-\d{4}-\d{2}-\d{2}-pre-manual\.tgz$/);
		expect(await runCli(['backup', 'm4b'], h.io, env)).toBe(0);
		expect(h.out.at(-1)).toMatch(/^landfallhq-\d{4}-\d{2}-\d{2}-pre-m4b\.tgz$/);
		// A real archive of the database, not just a file with the right name.
		const listed = execFileSync('tar', ['-tzf', join(dir, h.out.at(-1) ?? '')], {
			encoding: 'utf8',
		});
		expect(listed.split('\n')).toContain('landfall.db');
		expect(await runCli(['backup', 'Bad Label'], h.io, env)).toBe(2);
		expect(readdirSync(dir)).toHaveLength(2);
		// No BACKUP_DIR: a clear error.
		expect(await runCli(['backup'], h.io, h.env)).toBe(1);
		expect(h.err.join('\n')).toMatch(/BACKUP_DIR/);
	});
});
