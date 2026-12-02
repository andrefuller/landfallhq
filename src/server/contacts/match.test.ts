import { describe, expect, it } from 'vitest';
import { contact } from '../db/schema.js';
import { tempDb } from '../test/helpers.js';
import { contactByEmail, matchContact } from './match.js';

const NOW = Date.UTC(2026, 10, 9, 12);

describe('contact email matching', () => {
	it('matchContact and contactByEmail find a contact by one of its other addresses', () => {
		const db = tempDb();
		const pat = db
			.insert(contact)
			.values({
				name: 'Pat Doe',
				email: 'pat@gmail.com',
				otherEmails: ['Pat@Acme.com'],
				createdAt: NOW,
			})
			.returning()
			.get().id;
		expect(matchContact(db, { name: 'Someone', email: 'pat@acme.com' })).toBe(pat);
		expect(matchContact(db, { name: 'Someone', email: 'PAT@gmail.com' })).toBe(pat);
		expect(contactByEmail(db, 'pat@acme.com')).toBe(pat);
		expect(contactByEmail(db, 'kim@acme.com')).toBeNull();
		expect(contactByEmail(db, '')).toBeNull();
	});
});
