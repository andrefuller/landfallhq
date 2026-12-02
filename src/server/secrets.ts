import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { SECRET_NAMES, type SecretName } from '../shared/secrets.js';
import type { Db } from './db/client.js';
import { auditLog, secret } from './db/schema.js';

export type Box = { iv: Buffer; ciphertext: Buffer; tag: Buffer };

/** `aad` binds the ciphertext to its secret name, so a row can't be swapped onto another name. */
export function encrypt(key: Buffer, plaintext: string, aad: string): Box {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	cipher.setAAD(Buffer.from(aad));
	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	return { iv, ciphertext, tag: cipher.getAuthTag() };
}

export function decrypt(key: Buffer, box: Box, aad: string): string {
	const decipher = createDecipheriv('aes-256-gcm', key, box.iv);
	decipher.setAAD(Buffer.from(aad));
	decipher.setAuthTag(box.tag);
	return Buffer.concat([decipher.update(box.ciphertext), decipher.final()]).toString('utf8');
}

export type SecretStore = ReturnType<typeof createSecretStore>;

export function createSecretStore(db: Db, key: Buffer) {
	const audit = (action: string, name: SecretName) =>
		db
			.insert(auditLog)
			.values({ at: Date.now(), actor: 'user', action, detail: JSON.stringify({ name }) })
			.run();

	const read = (name: SecretName): string | null => {
		const row = db.select().from(secret).where(eq(secret.name, name)).get();
		if (!row) return null;
		try {
			return decrypt(key, row, name);
		} catch {
			return null; // wrong or rotated key: report unreadable instead of crashing
		}
	};

	return {
		set(name: SecretName, value: string) {
			const box = encrypt(key, value, name);
			db.insert(secret)
				.values({ name, ...box, updatedAt: Date.now() })
				.onConflictDoUpdate({ target: secret.name, set: { ...box, updatedAt: Date.now() } })
				.run();
			audit('secret.set', name);
		},
		get: read,
		list() {
			const stored = new Set(
				db
					.select({ name: secret.name })
					.from(secret)
					.all()
					.map((r) => r.name),
			);
			return SECRET_NAMES.map((name) => ({
				name,
				set: stored.has(name),
				readable: stored.has(name) && read(name) !== null,
			}));
		},
		remove(name: SecretName) {
			db.delete(secret).where(eq(secret.name, name)).run();
			audit('secret.remove', name);
		},
	};
}
