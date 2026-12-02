import { describe, expect, it } from 'vitest';
import { session } from '../db/schema.js';
import { tempDb } from '../test/helpers.js';
import { createSession, revokeSession, SESSION_TTL_MS, validateSession } from './sessions.js';
import { createUser } from './users.js';

const setup = async () => {
	const db = tempDb();
	const u = await createUser(db, 'casey', 'correct-horse-battery');
	return { db, userId: u.id };
};
const t0 = 1_800_000_000_000;
const min = 60_000;

describe('sessions', () => {
	it('token not stored in plaintext', async () => {
		const { db, userId } = await setup();
		const { token } = createSession(db, userId, t0);
		const rows = db.select().from(session).all();
		expect(rows).toHaveLength(1);
		expect(rows.some((r) => r.idHash === token)).toBe(false);
	});

	it('valid within ttl', async () => {
		const { db, userId } = await setup();
		const { token } = createSession(db, userId, t0);
		expect(validateSession(db, token, t0 + 10 * min)?.userId).toBe(userId);
	});

	it('expired after 30d of inactivity → null and row deleted', async () => {
		const { db, userId } = await setup();
		const { token } = createSession(db, userId, t0);
		expect(validateSession(db, token, t0 + SESSION_TTL_MS + 1)).toBeNull();
		expect(db.select().from(session).all()).toHaveLength(0);
	});

	it('slides only after 1h', async () => {
		const { db, userId } = await setup();
		const { token, expiresAt } = createSession(db, userId, t0);
		expect(validateSession(db, token, t0 + 30 * min)?.refreshed).toBe(false);
		expect(validateSession(db, token, t0 + 61 * min)?.refreshed).toBe(true);
		expect(db.select().from(session).get()?.expiresAt).toBeGreaterThan(expiresAt);
	});

	it('revoke invalidates', async () => {
		const { db, userId } = await setup();
		const { token } = createSession(db, userId, t0);
		revokeSession(db, token);
		expect(validateSession(db, token, t0)).toBeNull();
	});

	it('creating a session sweeps expired ones', async () => {
		const { db, userId } = await setup();
		createSession(db, userId, t0);
		createSession(db, userId, t0 + SESSION_TTL_MS + 1);
		expect(db.select().from(session).all()).toHaveLength(1);
	});
});
