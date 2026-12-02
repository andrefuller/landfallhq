import { count, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { session, user } from '../db/schema.js';
import { hashPassword } from './password.js';

export class UserExistsError extends Error {}
export class WeakPasswordError extends Error {}
export class InvalidUsernameError extends Error {}
export type User = typeof user.$inferSelect;

const USERNAME = /^[a-z0-9_.-]{3,32}$/;

export function validate(username: string, password: string) {
	if (!USERNAME.test(username))
		throw new InvalidUsernameError('username must match [a-z0-9_.-], 3–32 chars');
	if (password.length < 12) throw new WeakPasswordError('password must be at least 12 characters');
}

export const userCount = (db: Pick<Db, 'select'>) =>
	db.select({ n: count() }).from(user).get()?.n ?? 0;

export const findUser = (db: Db, username: string): User | null =>
	db.select().from(user).where(eq(user.username, username)).get() ?? null;

export async function createUser(db: Db, username: string, password: string): Promise<User> {
	validate(username, password);
	const passwordHash = await hashPassword(password);
	// Check and insert in one transaction after the slow hash, so two racing creates make one user.
	return db.transaction((tx) => {
		if (userCount(tx) > 0)
			throw new UserExistsError('a user already exists (landfallhq is single-user)');
		return tx
			.insert(user)
			.values({ username, passwordHash, createdAt: Date.now() })
			.returning()
			.get();
	});
}

export async function resetPassword(db: Db, username: string, password: string): Promise<void> {
	validate(username, password);
	const u = findUser(db, username);
	if (!u) throw new Error(`no user named ${username}`);
	const passwordHash = await hashPassword(password);
	// A reset is what you do after a leak, so every existing session goes too.
	db.transaction((tx) => {
		tx.update(user).set({ passwordHash }).where(eq(user.id, u.id)).run();
		tx.delete(session).where(eq(session.userId, u.id)).run();
	});
}
