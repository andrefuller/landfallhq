import { describe, expect, it } from 'vitest';
import { tempDb } from '../test/helpers.js';
import { verifyPassword } from './password.js';
import {
	createUser,
	findUser,
	resetPassword,
	UserExistsError,
	userCount,
	WeakPasswordError,
} from './users.js';

describe('users', () => {
	it('createUser works once, second throws UserExistsError', async () => {
		const db = tempDb();
		await createUser(db, 'casey', 'correct-horse-battery');
		expect(userCount(db)).toBe(1);
		await expect(createUser(db, 'other', 'correct-horse-battery')).rejects.toThrow(UserExistsError);
	});

	it('two concurrent creates make exactly one user', async () => {
		const db = tempDb();
		const results = await Promise.allSettled([
			createUser(db, 'one', 'correct-horse-battery'),
			createUser(db, 'two', 'correct-horse-battery'),
		]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		const rejected = results.filter((r) => r.status === 'rejected');
		expect(rejected).toHaveLength(1);
		expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(UserExistsError);
		expect(userCount(db)).toBe(1);
	});

	it('rejects 11-char password', async () => {
		await expect(createUser(tempDb(), 'casey', '12345678901')).rejects.toThrow(WeakPasswordError);
	});

	it("rejects username 'A B'", async () => {
		await expect(createUser(tempDb(), 'A B', 'correct-horse-battery')).rejects.toThrow(/username/i);
	});

	it('resetPassword changes hash', async () => {
		const db = tempDb();
		await createUser(db, 'casey', 'correct-horse-battery');
		await resetPassword(db, 'casey', 'another-long-password');
		const u = findUser(db, 'casey');
		expect(u && (await verifyPassword(u.passwordHash, 'another-long-password'))).toBe(true);
	});
});
