import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuditScanStatus, AuditWeek } from '../../shared/audit.js';
import { createApp } from '../app.js';
import { AUDIT_KEY } from '../audit/scan.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { auditCandidate, dolActivity, mailMessage, syncState } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 9, 17);

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-audit-route-'));
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	enableDol(db);
	const kicked: string[] = [];
	const deps: Deps = {
		db,
		config: loadConfig({
			LANDFALL_SECRET_KEY: keyA.toString('base64'),
			PUBLIC_ORIGIN: ORIGIN,
			DATABASE_PATH: databasePath,
		}),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		scheduler: {
			start() {},
			stop() {},
			tick: async () => {},
			runNow: async () => {},
			kick: (n) => {
				kicked.push(n);
			},
			has: () => true,
			running: () => false,
		},
	};
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp(deps);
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
	let n = 0;
	const candidate = (date: string, employer: string) => {
		n++;
		db.insert(mailMessage)
			.values({
				gmailId: `g${n}`,
				threadId: `t${n}`,
				kind: 'audit',
				fromEmail: 'no-reply@greenhouse.io',
				subject: `Thank you for applying to ${employer}`,
				date: NOW,
				text: 'Received.',
				state: 'done',
				createdAt: NOW,
			})
			.run();
		return db
			.insert(auditCandidate)
			.values({
				gmailId: `g${n}`,
				kind: 'confirmation',
				date,
				weekStart: date,
				subject: `Thank you for applying to ${employer}`,
				employer,
				position: 'Engineer',
				method: 'Web site',
				state: 'open',
				createdAt: NOW,
			})
			.returning()
			.get().id;
	};
	return { db, send, kicked, candidate };
}

describe('/api/audit', () => {
	it('POST /scan stores the scan in sync_state and kicks the audit job', async () => {
		const s = await setup();
		const res = await s.send('POST', '/api/audit/scan', {});
		expect(res.status).toBe(200);
		const status = (await res.json()) as AuditScanStatus;
		expect(status).toMatchObject({ running: true, start: '2026-09-14', scanned: 0 });
		expect(s.kicked).toEqual(['audit']);
		const stored = s.db
			.select()
			.from(syncState)
			.all()
			.find((r) => r.key === AUDIT_KEY);
		expect(JSON.parse(stored?.value ?? '{}').queries[0]).toMatchObject({
			q: 'in:sent after:2026/09/14',
			pageToken: null,
		});
		expect(await (await s.send('GET', '/api/audit/scan')).json()).toMatchObject({ running: true });
	});

	it('GET /weeks lists the weeks with their candidates', async () => {
		const s = await setup();
		s.candidate('2026-10-12', 'Acme');
		const weeks = (await (await s.send('GET', '/api/audit/weeks')).json()) as AuditWeek[];
		expect(weeks[0]?.start).toBe('2026-09-14');
		expect(weeks.find((w) => w.start === '2026-10-12')?.candidates).toHaveLength(1);
	});

	it('add logs a row; a bad body is refused', async () => {
		const s = await setup();
		const id = s.candidate('2026-10-12', 'Acme');
		expect(
			(await s.send('POST', `/api/audit/candidates/${id}/add`, { date: '2026-13-01' })).status,
		).toBe(400);
		expect(
			(await s.send('POST', `/api/audit/candidates/${id}/add`, { method: 'Pigeon' })).status,
		).toBe(400);
		const res = await s.send('POST', `/api/audit/candidates/${id}/add`, {});
		expect(res.status).toBe(201);
		expect(s.db.select().from(dolActivity).all()).toHaveLength(1);
		expect((await s.send('POST', `/api/audit/candidates/${id}/add`, {})).status).toBe(409);
		expect((await s.send('POST', '/api/audit/candidates/999/add', {})).status).toBe(404);
	});

	it('add-all takes one week: its start day only', async () => {
		const s = await setup();
		createJob(s.db, { company: 'Acme', title: 'Engineer' }, NOW);
		createJob(s.db, { company: 'Globex', title: 'Engineer' }, NOW);
		s.candidate('2026-10-12', 'Acme');
		s.candidate('2026-10-20', 'Globex');
		// A Tuesday is not a week start, so no range across weeks can be named.
		expect((await s.send('POST', '/api/audit/weeks/2026-10-13/add-all')).status).toBe(400);
		const res = await s.send('POST', '/api/audit/weeks/2026-10-12/add-all');
		expect(await res.json()).toEqual({ added: 1, skipped: 0, review: 0 });
		expect(s.db.select().from(dolActivity).all()).toHaveLength(1);
	});

	it('dismiss', async () => {
		const s = await setup();
		const id = s.candidate('2026-10-12', 'Acme');
		expect((await s.send('POST', `/api/audit/candidates/${id}/dismiss`)).status).toBe(204);
		expect((await s.send('POST', `/api/audit/candidates/${id}/dismiss`)).status).toBe(409);
		expect(s.db.select().from(dolActivity).all()).toHaveLength(0);
	});
});
