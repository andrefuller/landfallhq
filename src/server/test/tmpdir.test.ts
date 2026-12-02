import { tmpdir } from 'node:os';
import { basename } from 'node:path';
import { expect, it } from 'vitest';

it('tests write temp files inside the run folder that is deleted afterwards', () => {
	expect(basename(tmpdir())).toMatch(/^lfq-run-/);
});
