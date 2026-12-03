import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Settings } from '../../shared/api.js';
import { storePostings } from '../alerts/matches.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { mailMessage, match, status } from '../db/schema.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 9, 12);

describe('PUT /api/settings', () => {
	it('rescores new and later matches when the google settings change', async () => {
		const db = tempDb();
		const secrets = createSecretStore(db, keyA);
		await createUser(db, 'casey', 'correct-horse-battery');
		const app = createApp({
			db,
			config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
			secrets,
			limiter: createLoginLimiter(),
			now: () => NOW,
		});
		const login = await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const mailId = db
			.insert(mailMessage)
			.values({
				gmailId: 'g1',
				threadId: 't',
				kind: 'alert',
				fromEmail: 'a@example.com',
				date: NOW,
				state: 'done',
				createdAt: NOW,
			})
			.returning()
			.get().id;
		storePostings(
			db,
			[
				{
					title: 'Staff Software Engineer',
					company: 'Acme',
					location: 'San Francisco, CA',
					url: 'https://x.example/1',
					boardId: '1',
					source: 'linkedin',
				},
			],
			mailId,
			NOW,
		);
		expect(db.select().from(match).get()?.outside).toBe(true);
		const res = await app.request('/api/settings', {
			method: 'PUT',
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: JSON.stringify({ google: { locations: ['San Francisco'] } }),
		});
		expect(res.status).toBe(200);
		const row = db.select().from(match).get();
		expect(row?.outside).toBe(false);
		expect(row?.breakdown?.location.points).toBe(20);
	});

	it('matches.paused defaults to false and round-trips', async () => {
		const db = tempDb();
		const secrets = createSecretStore(db, keyA);
		await createUser(db, 'casey', 'correct-horse-battery');
		const app = createApp({
			db,
			config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
			secrets,
			limiter: createLoginLimiter(),
			now: () => NOW,
		});
		const login = await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const headers = { 'content-type': 'application/json', origin: ORIGIN, cookie };
		const got = async () =>
			(await (await app.request('/api/settings', { headers })).json()) as Settings;
		expect((await got()).matches).toEqual({ paused: false });
		const put = await app.request('/api/settings', {
			method: 'PUT',
			headers,
			body: JSON.stringify({ matches: { paused: true } }),
		});
		expect(put.status).toBe(200);
		expect((await got()).matches).toEqual({ paused: true });
	});

	it('pipeline.closedQuiet defaults to last contact and survives saving where new jobs start', async () => {
		const db = tempDb();
		const secrets = createSecretStore(db, keyA);
		await createUser(db, 'casey', 'correct-horse-battery');
		const app = createApp({
			db,
			config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
			secrets,
			limiter: createLoginLimiter(),
			now: () => NOW,
		});
		const login = await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const headers = { 'content-type': 'application/json', origin: ORIGIN, cookie };
		const put = (pipeline: unknown) =>
			app.request('/api/settings', { method: 'PUT', headers, body: JSON.stringify({ pipeline }) });
		const got = async () =>
			(await (await app.request('/api/settings', { headers })).json()) as Settings;
		expect((await got()).pipeline.closedQuiet).toBe('last_contact');
		const saved = db.select().from(status).where(eq(status.role, 'saved')).get();
		expect((await put({ closedQuiet: 'off' })).status).toBe(200);
		expect((await put({ startStatusId: saved?.id })).status).toBe(200);
		expect((await got()).pipeline).toEqual({ startStatusId: saved?.id, closedQuiet: 'off' });
		expect((await put({ closedQuiet: 'never' })).status).toBe(400);
		expect((await got()).pipeline.closedQuiet).toBe('off');
	});

	it('standard answers: a partial patch keeps the omitted answers, and unknown keys are refused', async () => {
		const db = tempDb();
		const secrets = createSecretStore(db, keyA);
		await createUser(db, 'casey', 'correct-horse-battery');
		const app = createApp({
			db,
			config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
			secrets,
			limiter: createLoginLimiter(),
			now: () => NOW,
		});
		const login = await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
		});
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
		const headers = { 'content-type': 'application/json', origin: ORIGIN, cookie };
		const put = (answers: unknown) =>
			app.request('/api/settings', { method: 'PUT', headers, body: JSON.stringify({ answers }) });
		const got = async () =>
			(await (await app.request('/api/settings', { headers })).json()) as Settings;
		expect((await put({ workAuthorization: 'US citizen', salary: '200k' })).status).toBe(200);
		expect((await put({ salary: '210k' })).status).toBe(200);
		expect((await got()).answers).toEqual({
			workAuthorization: 'US citizen',
			salary: '210k',
			startDate: '',
			relocation: '',
		});
		expect((await put({ salary: '1', visa: 'yes' })).status).toBe(400);
		expect((await got()).answers.salary).toBe('210k');
	});
});
