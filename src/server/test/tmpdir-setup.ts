import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Gives each test run one temp folder and deletes it when the run ends. Tests make their temp
 * databases and files under `tmpdir()` and don't clean up, so without this every run left a few
 * hundred `lfq-*` folders behind: 234 GB of them by November 2026.
 */
export default function setup() {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-run-'));
	// Workers start after this runs and inherit it, so their `tmpdir()` points inside `dir`.
	process.env.TMPDIR = dir;
	return () => rmSync(dir, { recursive: true, force: true });
}
