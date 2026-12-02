import { describe, expect, it } from 'vitest';
import { secret } from './db/schema.js';
import { createSecretStore, decrypt, encrypt } from './secrets.js';
import { keyA, keyB, tempDb } from './test/helpers.js';

describe('encrypt/decrypt', () => {
	it('round-trips', () => {
		expect(decrypt(keyA, encrypt(keyA, 's3cr3t', 'n'), 'n')).toBe('s3cr3t');
	});

	it('uses a fresh iv', () => {
		const a = encrypt(keyA, 'same', 'n');
		const b = encrypt(keyA, 'same', 'n');
		expect(a.iv.equals(b.iv)).toBe(false);
		expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
	});

	it('detects tampering', () => {
		const box = encrypt(keyA, 'hello world', 'n');
		box.ciphertext[0] = (box.ciphertext[0] ?? 0) ^ 1;
		expect(() => decrypt(keyA, box, 'n')).toThrow();
	});
});

describe('secret store', () => {
	it('set/get/list/remove', () => {
		const s = createSecretStore(tempDb(), keyA);
		s.set('anthropic_api_key', 'sk-test');
		expect(s.get('anthropic_api_key')).toBe('sk-test');
		const list = s.list();
		expect(list).toContainEqual({ name: 'anthropic_api_key', set: true, readable: true });
		expect(list.filter((x) => x.name !== 'anthropic_api_key').every((x) => !x.set)).toBe(true);
		s.remove('anthropic_api_key');
		expect(s.get('anthropic_api_key')).toBeNull();
	});

	it('wrong key → unreadable, not a crash', () => {
		const db = tempDb();
		createSecretStore(db, keyA).set('ntfy_token', 'tok');
		const other = createSecretStore(db, keyB);
		expect(other.get('ntfy_token')).toBeNull();
		expect(other.list()).toContainEqual({ name: 'ntfy_token', set: true, readable: false });
	});

	it('value never appears in the stored row', () => {
		const db = tempDb();
		createSecretStore(db, keyA).set('anthropic_api_key', 'sk-plaintext-marker');
		const row = db.select().from(secret).get();
		expect(row?.ciphertext.includes(Buffer.from('sk-plaintext-marker'))).toBe(false);
	});
});
