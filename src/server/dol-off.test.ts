import { describe, expect, it } from 'vitest';
import type { AnalyticsResponse } from '../shared/analytics.js';
import type { DolWeekResponse, TodayResponse } from '../shared/api.js';
import { createApp } from './app.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import { createSecretStore } from './secrets.js';
import { enableDol, keyA, tempDb } from './test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2027, 0, 15, 17);

async function setup() {
	const db = tempDb();
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
	});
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
	const json = async <T>(method: string, path: string, body?: unknown) =>
		(await (await send(method, path, body)).json()) as T;
	const setDol = async (enabled: boolean) => {
		const { dol } = await json<{ dol: Record<string, unknown> }>('GET', '/api/settings');
		return send('PUT', '/api/settings', { dol: { ...dol, enabled } });
	};
	return { db, send, json, setDol };
}

describe('DOL off', () => {
	it('answers 404 dol_off on the DOL, audit and attachment routes', async () => {
		const { send } = await setup();
		for (const [method, path] of [
			['GET', '/api/dol/weeks/2027-01-15'],
			['POST', '/api/dol'],
			['GET', '/api/audit/weeks'],
			['GET', '/api/attachments/1'],
		] as const) {
			const res = await send(method, path);
			expect(res.status, path).toBe(404);
			expect(await res.json(), path).toEqual({ error: 'dol_off' });
		}
	});

	it('switching on through settings opens the routes', async () => {
		const { send, setDol } = await setup();
		expect((await send('GET', '/api/dol/weeks/2027-01-15')).status).toBe(404);
		expect((await setDol(true)).status).toBe(200);
		expect((await send('GET', '/api/dol/weeks/2027-01-15')).status).toBe(200);
	});

	it('Today has no DOL block', async () => {
		const { json } = await setup();
		expect((await json<TodayResponse>('GET', '/api/today')).dol).toBeNull();
	});

	it('Today greets you by the first name in contact details', async () => {
		const { json, send } = await setup();
		const { contact } = await json<{ contact: Record<string, unknown> }>('GET', '/api/settings');
		await send('PUT', '/api/settings', { contact: { ...contact, firstName: 'Renée' } });
		expect((await json<TodayResponse>('GET', '/api/today')).greetingName).toBe('Renée');
	});

	it('Today has it once on', async () => {
		const { json, db } = await setup();
		enableDol(db);
		expect((await json<TodayResponse>('GET', '/api/today')).dol).not.toBeNull();
	});

	it('analytics says dolOn false and answers layoff as 8w', async () => {
		const { json } = await setup();
		const a = await json<AnalyticsResponse>('GET', '/api/analytics?range=layoff');
		expect(a.dolOn).toBe(false);
		expect(a.range).toBe('8w');
		expect(a.weeks).toHaveLength(8);
	});

	it('analytics keeps layoff while on', async () => {
		const { json, db } = await setup();
		enableDol(db);
		const a = await json<AnalyticsResponse>('GET', '/api/analytics?range=layoff');
		expect(a.dolOn).toBe(true);
		expect(a.range).toBe('layoff');
	});

	it('rows logged earlier show again after off and on', async () => {
		const { json, send, setDol } = await setup();
		await setDol(true);
		for (const employer of ['Acme', 'Globex'])
			await send('POST', '/api/dol', {
				type: 'employer_contact',
				date: '2027-01-12',
				employer,
				method: 'Email',
			});
		const week = () => json<DolWeekResponse>('GET', '/api/dol/weeks/2027-01-15');
		expect((await week()).rows).toHaveLength(2);
		await setDol(false);
		expect((await send('GET', '/api/dol/weeks/2027-01-15')).status).toBe(404);
		await setDol(true);
		expect((await week()).rows).toHaveLength(2);
	});
});
