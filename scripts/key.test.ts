import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(import.meta.dirname, 'key');

// Stand-in for macOS `security`: one value in a file, same exit code (44) when missing.
const FAKE_SECURITY = `#!/bin/sh
store="$FAKE_STORE"
if [ "$1" = "find-generic-password" ]; then
  [ -f "$store" ] || exit 44
  cat "$store"; exit 0
fi
if [ "$1" = "-i" ]; then
  read -r line
  printf '%s' "$line" | sed -E 's/.* -w ([^ ]+).*/\\1/' > "$store"
  printf '%s' "$line" > "$store.cmd"
  exit 0
fi
exit 1
`;

function sandbox() {
	const dir = join(tmpdir(), `lfq-key-${randomUUID()}`);
	mkdirSync(join(dir, 'bin'), { recursive: true });
	writeFileSync(join(dir, 'bin', 'security'), FAKE_SECURITY);
	chmodSync(join(dir, 'bin', 'security'), 0o755);
	const store = join(dir, 'store');
	const run = (args: string[], env: Record<string, string> = {}) =>
		spawnSync(script, args, {
			cwd: dir,
			encoding: 'utf8',
			env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, FAKE_STORE: store, ...env },
		});
	return { dir, store, run };
}

const KEY = Buffer.alloc(32, 7).toString('base64');

// These spawn real processes; slow under a loaded full-suite run.
describe('scripts/key', { timeout: 15_000 }, () => {
	it('run: exports the key from the keychain to the command', () => {
		const s = sandbox();
		writeFileSync(s.store, KEY);
		const r = s.run(['run', 'sh', '-c', 'printf %s "$LANDFALL_SECRET_KEY"']);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(KEY);
	});

	it('run: an already-exported key wins (CI, Linux)', () => {
		const s = sandbox();
		const r = s.run(['run', 'sh', '-c', 'printf %s "$LANDFALL_SECRET_KEY"'], {
			LANDFALL_SECRET_KEY: 'from-env',
		});
		expect(r.stdout).toBe('from-env');
	});

	it('run: falls back to the key in .env when the keychain has none (Linux, WSL)', () => {
		const s = sandbox();
		writeFileSync(join(s.dir, '.env'), `PUBLIC_ORIGIN=x\nLANDFALL_SECRET_KEY=${KEY}\n`);
		const r = s.run(['run', 'sh', '-c', 'printf %s "$LANDFALL_SECRET_KEY"']);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(KEY);
	});

	it('run: the keychain key wins over .env', () => {
		const s = sandbox();
		writeFileSync(s.store, KEY);
		writeFileSync(join(s.dir, '.env'), 'LANDFALL_SECRET_KEY=from-dotenv\n');
		const r = s.run(['run', 'sh', '-c', 'printf %s "$LANDFALL_SECRET_KEY"']);
		expect(r.stdout).toBe(KEY);
	});

	it('run: missing key (empty in .env too) → exit 1 telling you to run init', () => {
		const s = sandbox();
		writeFileSync(join(s.dir, '.env'), 'LANDFALL_SECRET_KEY=\n');
		const r = s.run(['run', 'true']);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/scripts\/key init/);
	});

	it('run: missing key → exit 1 telling you to run init', () => {
		const r = sandbox().run(['run', 'true']);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/scripts\/key init/);
	});

	it('init: moves an existing .env key into the keychain and blanks it in .env', () => {
		const s = sandbox();
		writeFileSync(
			join(s.dir, '.env'),
			`PUBLIC_ORIGIN=http://localhost:8090\nLANDFALL_SECRET_KEY=${KEY}\n`,
		);
		const r = s.run(['init']);
		expect(r.status).toBe(0);
		expect(readFileSync(s.store, 'utf8')).toBe(KEY);
		const env = readFileSync(join(s.dir, '.env'), 'utf8');
		expect(env).not.toContain(KEY);
		expect(env).toContain('PUBLIC_ORIGIN=http://localhost:8090');
		expect(env).toMatch(/^LANDFALL_SECRET_KEY=$/m);
	});

	it('init: generates a 32-byte key when .env has none, passing it via stdin (not argv)', () => {
		const s = sandbox();
		const r = s.run(['init']);
		expect(r.status).toBe(0);
		expect(Buffer.from(readFileSync(s.store, 'utf8'), 'base64')).toHaveLength(32);
		expect(existsSync(`${s.store}.cmd`)).toBe(true);
	});

	it('init: refuses to overwrite a key already in the keychain', () => {
		const s = sandbox();
		writeFileSync(s.store, KEY);
		const r = s.run(['init']);
		expect(r.status).toBe(1);
		expect(readFileSync(s.store, 'utf8')).toBe(KEY);
		expect(r.stderr).toMatch(/already/);
	});
});
