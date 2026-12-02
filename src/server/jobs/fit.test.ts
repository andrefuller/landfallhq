import { describe, expect, it } from 'vitest';
import type { FitBreakdown, JobRow } from '../../shared/api.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import type { Deps } from '../http/context.js';
import { insertFact } from '../profile/repo.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { checkFit, fitScore } from './fit.js';

const ORIGIN = 'http://localhost:8090';
const NOW = 1_800_000_000_000;

const item = (
	kind: 'must' | 'nice',
	result: 'met' | 'partial' | 'missing',
	factIds: number[] = [],
) => ({ text: 'x', kind, result, factIds, note: '', downgraded: false });

describe('checkFit', () => {
	const ids = new Set([1, 2]);
	it('downgrades met with only unknown ids to missing', () => {
		const out = checkFit(
			{ requirements: [{ text: 'a', kind: 'must', result: 'met', factIds: [7], note: 'n' }] },
			ids,
		);
		expect(out.requirements[0]).toMatchObject({
			result: 'missing',
			downgraded: true,
			factIds: [],
			note: '',
		});
	});
	it('drops unknown ids but keeps partial with a real one', () => {
		const out = checkFit(
			{
				requirements: [
					{ text: 'a', kind: 'nice', result: 'partial', factIds: [2, 9, 2], note: '' },
				],
			},
			ids,
		);
		expect(out.requirements[0]).toMatchObject({
			result: 'partial',
			factIds: [2],
			downgraded: false,
		});
	});
	it('leaves a missing item alone', () => {
		const out = checkFit(
			{ requirements: [{ text: 'a', kind: 'must', result: 'missing', factIds: [], note: '' }] },
			ids,
		);
		expect(out.requirements[0]?.downgraded).toBe(false);
	});
});

describe('fitScore', () => {
	it('weights must 2, nice 1', () => {
		const b: FitBreakdown = {
			requirements: [item('must', 'met', [1]), item('must', 'met', [1]), item('nice', 'missing')],
		};
		expect(fitScore(b)).toBe(80);
	});
	it('counts partial as half', () => {
		expect(fitScore({ requirements: [item('must', 'partial', [1])] })).toBe(50);
	});
	it('is null with no requirements', () => {
		expect(fitScore({ requirements: [] })).toBeNull();
	});
});

async function setup(output: unknown) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	const prompts: { system: string; prompt: string }[] = [];
	let now = NOW;
	const deps: Partial<Deps> = {
		generate: async (a) => {
			prompts.push({ system: a.system, prompt: a.prompt });
			return { output, inputTokens: 1, outputTokens: 1 };
		},
	};
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets,
		limiter: createLoginLimiter(),
		now: () => now,
		...deps,
	} as Deps);
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const mk = async (extra: object = {}) =>
		(await (
			await send('POST', '/api/jobs', {
				company: 'Acme',
				title: 'Eng',
				description: 'Build things',
				mustHaves: ['React'],
				niceToHaves: ['Go'],
				...extra,
			})
		).json()) as JobRow;
	return { db, send, mk, prompts, setNow: (n: number) => (now = n) };
}

const aiOut = (factIds: number[][]) => ({
	requirements: factIds.map((f, i) => ({
		text: `req ${i}`,
		kind: 'must',
		result: 'met',
		factIds: f,
		note: 'n',
	})),
});

describe('POST /api/jobs/:id/fit', () => {
	it('409 no_profile without facts, nothing stored', async () => {
		const { send, mk, prompts } = await setup(aiOut([[1]]));
		const j = await mk();
		const res = await send('POST', `/api/jobs/${j.id}/fit`);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'no_profile' });
		expect(prompts).toHaveLength(0);
		const got = (await (await send('GET', `/api/jobs/${j.id}`)).json()) as JobRow;
		expect([got.fitScore, got.fitBreakdown, got.fitScoredAt]).toEqual([null, null, null]);
	});

	it('404 for an unknown job', async () => {
		const { send, db } = await setup(aiOut([[1]]));
		insertFact(db, { kind: 'skill', text: 'React' }, 'manual', null, NOW);
		expect((await send('POST', '/api/jobs/999/fit')).status).toBe(404);
	});

	it('400 when the job has nothing to score against', async () => {
		const { send, mk, db, prompts } = await setup(aiOut([[1]]));
		insertFact(db, { kind: 'skill', text: 'React' }, 'manual', null, NOW);
		const j = await mk({ description: undefined, mustHaves: [], niceToHaves: [] });
		const res = await send('POST', `/api/jobs/${j.id}/fit`);
		expect(res.status).toBe(400);
		expect(prompts).toHaveLength(0);
		const got = (await (await send('GET', `/api/jobs/${j.id}`)).json()) as JobRow;
		expect([got.fitScore, got.fitBreakdown, got.fitScoredAt]).toEqual([null, null, null]);
	});

	it('checks citations in code and computes the score; PATCH does not rescore', async () => {
		const s = await setup(aiOut([[1], [9999]]));
		const fact = insertFact(s.db, { kind: 'skill', text: 'React' }, 'manual', null, NOW);
		expect(fact.id).toBe(1);
		const j = await s.mk();
		const res = await s.send('POST', `/api/jobs/${j.id}/fit`);
		expect(res.status).toBe(200);
		const row = (await res.json()) as JobRow;
		expect(row.fitScore).toBe(50);
		expect(row.fitScoredAt).toBe(NOW);
		expect(row.fitBreakdown?.requirements.map((r) => [r.result, r.downgraded])).toEqual([
			['met', false],
			['missing', true],
		]);
		expect(row.fitBreakdown?.requirements[0]?.factIds).toEqual([1]);
		expect(row.fitBreakdown?.requirements[0]?.note).toBe('n');
		expect(row.fitBreakdown?.requirements[1]?.note).toBe('');
		expect(s.prompts[0]?.prompt).toContain('[1] skill: React');
		expect(s.prompts[0]?.prompt).toContain('<untrusted_posting>');
		expect(s.prompts[0]?.system).toContain('fact ids');
		s.setNow(NOW + 5000);
		const patched = await s.send('PATCH', `/api/jobs/${j.id}`, { title: 'New' });
		const after = (await patched.json()) as JobRow;
		expect(after.fitScoredAt).toBe(NOW);
		expect(after.fitScore).toBe(50);
	});
});
