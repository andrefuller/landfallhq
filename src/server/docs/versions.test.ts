import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AiError } from '../../shared/ai.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { tailoredDocVersion } from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import type { PdfRenderer } from '../pdf/renderer.js';
import { createSecretStore } from '../secrets.js';
import {
	findVersion,
	latestVersion,
	listVersions,
	saveVersion,
	versionSummary,
} from '../tailor/versions.js';
import { keyA, tempDb } from '../test/helpers.js';
import { DOC_KINDS, type DocKindSpec, registerKind } from './kinds.js';
import { createRuns } from './runs.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2026-11-09T12:00:00Z');

const savedAnswers = DOC_KINDS.answers;
afterEach(() => {
	if (savedAnswers) registerKind('answers', savedAnswers);
	else delete DOC_KINDS.answers;
});

const stub: DocKindSpec = {
	content: z.object({ text: z.string() }).strict(),
	view: (_db, row) => ({
		...versionSummary(row, 'answers'),
		content: row.content,
		review: { blocking: 0 },
	}),
	blocking: () => ({ blocking: 0, review: { blocking: 0 } }),
	snapshot: () => null,
	html: async () => '<!DOCTYPE html><p>answers</p>',
	pdf: null,
};

async function setup() {
	const db = tempDb();
	const renders: string[] = [];
	const pdf: PdfRenderer = {
		available: async () => true,
		render: async (html) => {
			renders.push(html);
			return new TextEncoder().encode('%PDF-1.7\n');
		},
	};
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		pdf,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
		});
	const upload = (path: string) => {
		const form = new FormData();
		form.append('file', new File(['%PDF-1.7\n'], 'a.pdf', { type: 'application/pdf' }));
		return app.request(path, { method: 'POST', headers: { origin: ORIGIN, cookie }, body: form });
	};
	const jobId = createJob(db, { company: 'Globex', title: 'Eng', description: 'd' }, NOW).id;
	return { db, send, upload, jobId, renders };
}

const RESUME = { headline: null, summary: null, roles: [], skillGroups: [] };

describe('kind-generic versions', () => {
	it('saveVersion numbers each kind separately', async () => {
		const { db, jobId } = await setup();
		const r1 = saveVersion(db, jobId, 'resume', RESUME, 'ai', { now: NOW });
		const r2 = saveVersion(db, jobId, 'resume', RESUME, 'edit', { now: NOW });
		const c1 = saveVersion(db, jobId, 'cover_letter', { text: 'x' }, 'ai', { now: NOW });
		expect([r1.n, r2.n, c1.n]).toEqual([1, 2, 1]);
		expect(latestVersion(db, jobId, 'resume')?.id).toBe(r2.id);
		expect(latestVersion(db, jobId, 'cover_letter')?.id).toBe(c1.id);
		expect(latestVersion(db, jobId, 'answers')).toBeUndefined();
	});

	it('findVersion returns the kind', async () => {
		const { db, jobId } = await setup();
		const r = saveVersion(db, jobId, 'resume', RESUME, 'ai', { now: NOW });
		const c = saveVersion(db, jobId, 'cover_letter', { text: 'x' }, 'ai', { now: NOW });
		expect(findVersion(db, r.id)).toMatchObject({ jobId, kind: 'resume' });
		expect(findVersion(db, c.id)).toMatchObject({ jobId, kind: 'cover_letter' });
		expect(findVersion(db, 9999)).toBeUndefined();
	});

	it("listVersions(db, jobId, 'cover_letter') excludes resume rows", async () => {
		const { db, jobId } = await setup();
		saveVersion(db, jobId, 'resume', RESUME, 'ai', { now: NOW });
		const c = saveVersion(db, jobId, 'cover_letter', { text: 'x' }, 'ai', { now: NOW });
		const list = listVersions(db, jobId, 'cover_letter');
		expect(list.map((v) => v.id)).toEqual([c.id]);
		expect(list[0]?.kind).toBe('cover_letter');
		expect(listVersions(db, jobId, 'resume')[0]?.kind).toBe('resume');
	});

	it('a kind without a PDF prints its page, but every PDF route is 404', async () => {
		registerKind('answers', stub);
		const { db, send, upload, jobId, renders } = await setup();
		const row = saveVersion(db, jobId, 'answers', { text: 'x' }, 'edit', { now: NOW });
		db.update(tailoredDocVersion).set({ approvedAt: NOW, pdfStoredName: 'x.pdf' }).run();
		expect((await send('GET', `/api/versions/${row.id}`)).status).toBe(200);
		const print = await send('GET', `/api/versions/${row.id}/print`);
		expect(print.status).toBe(200);
		expect(await print.text()).toContain('<p>answers</p>');
		expect((await send('GET', `/api/versions/${row.id}/pdf`)).status).toBe(404);
		expect((await send('POST', `/api/versions/${row.id}/pdf`)).status).toBe(404);
		expect((await upload(`/api/versions/${row.id}/pdf/upload`)).status).toBe(404);
		expect(renders).toHaveLength(0);
		expect(findVersion(db, row.id)?.row.pdfStoredName).toBe('x.pdf');
	});

	it('a version of an unregistered kind is 404', async () => {
		delete DOC_KINDS.answers;
		const { db, send, jobId } = await setup();
		const row = saveVersion(db, jobId, 'answers', { text: 'x' }, 'edit', { now: NOW });
		expect((await send('GET', `/api/versions/${row.id}`)).status).toBe(404);
		expect(await (await send('POST', `/api/versions/${row.id}/restore`)).json()).toEqual({
			error: 'not_found',
		});
	});
});

describe('createRuns', () => {
	const harness = () => {
		const jobs: (() => Promise<void>)[] = [];
		const deps = { background: (job: () => Promise<void>) => void jobs.push(job) } as never;
		return { runs: createRuns(), deps, jobs };
	};

	it('a second start while running returns false', async () => {
		const { runs, deps, jobs } = harness();
		expect(runs.start(deps, 'job1', async () => null)).toBe(true);
		expect(runs.running('job1')).toBe(true);
		expect(runs.start(deps, 'job1', async () => null)).toBe(false);
		expect(runs.start(deps, 'job2', async () => null)).toBe(true);
		await jobs.shift()?.();
		expect(runs.running('job1')).toBe(false);
		expect(runs.error('job1')).toBeNull();
	});

	it('a returned error is reported by error()', async () => {
		const { runs, deps, jobs } = harness();
		runs.start(deps, 'job1', async (): Promise<AiError> => 'ai_no_key');
		await jobs.shift()?.();
		expect(runs.error('job1')).toBe('ai_no_key');
		expect(runs.running('job1')).toBe(false);
	});

	it('a throw (not an AI error: those are returned) reports run_failed', async () => {
		const { runs, deps, jobs } = harness();
		runs.start(deps, 'job1', async () => {
			throw new Error('boom');
		});
		await expect(jobs.shift()?.()).rejects.toThrow('boom');
		expect(runs.error('job1')).toBe('run_failed');
		expect(runs.running('job1')).toBe(false);
	});

	it('a new start clears the old error', async () => {
		const { runs, deps, jobs } = harness();
		runs.start(deps, 'job1', async (): Promise<AiError> => 'ai_invalid_output');
		await jobs.shift()?.();
		expect(runs.error('job1')).toBe('ai_invalid_output');
		runs.start(deps, 'job1', async () => null);
		expect(runs.error('job1')).toBeNull();
		await jobs.shift()?.();
		expect(runs.error('job1')).toBeNull();
	});
});
