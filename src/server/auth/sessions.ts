import { createHash, randomBytes } from 'node:crypto';
import { eq, lte } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { session } from '../db/schema.js';

export const SESSION_TTL_MS = 30 * 864e5;
export const TOUCH_INTERVAL_MS = 36e5;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function createSession(db: Db, userId: number, now = Date.now()) {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = now + SESSION_TTL_MS;
	db.delete(session).where(lte(session.expiresAt, now)).run(); // sweep abandoned sessions
	db.insert(session)
		.values({ idHash: hashToken(token), userId, createdAt: now, lastSeenAt: now, expiresAt })
		.run();
	return { token, expiresAt };
}

export function validateSession(db: Db, token: string, now = Date.now()) {
	const idHash = hashToken(token);
	const row = db.select().from(session).where(eq(session.idHash, idHash)).get();
	if (!row) return null;
	if (row.expiresAt <= now) {
		db.delete(session).where(eq(session.idHash, idHash)).run();
		return null;
	}
	const refreshed = now - row.lastSeenAt >= TOUCH_INTERVAL_MS;
	if (refreshed) {
		db.update(session)
			.set({ lastSeenAt: now, expiresAt: now + SESSION_TTL_MS })
			.where(eq(session.idHash, idHash))
			.run();
	}
	return { userId: row.userId, refreshed };
}

export const revokeSession = (db: Db, token: string) =>
	db
		.delete(session)
		.where(eq(session.idHash, hashToken(token)))
		.run();
