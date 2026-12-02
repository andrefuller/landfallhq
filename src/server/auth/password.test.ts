import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';

describe('password', () => {
	it('hash verifies and uses argon2id', async () => {
		const h = await hashPassword('correct-horse-battery');
		expect(h.startsWith('$argon2id$')).toBe(true);
		expect(await verifyPassword(h, 'correct-horse-battery')).toBe(true);
	});

	it('wrong password fails', async () => {
		const h = await hashPassword('correct-horse-battery');
		expect(await verifyPassword(h, 'wrong-horse-battery')).toBe(false);
	});
});
