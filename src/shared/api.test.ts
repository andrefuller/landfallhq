import { describe, expect, it } from 'vitest';
import { contactInput, contactPatch, jobInput, pasteJob } from './api';

describe('pasteJob', () => {
	it('accepts http(s) urls and rejects other schemes and long urls', () => {
		expect(pasteJob.safeParse({ url: 'https://a.test/j' }).success).toBe(true);
		expect(pasteJob.safeParse({ url: 'javascript:alert(1)' }).success).toBe(false);
		expect(pasteJob.safeParse({ url: 'ftp://a.test/j' }).success).toBe(false);
		expect(pasteJob.safeParse({ url: `https://a.test/${'a'.repeat(2000)}` }).success).toBe(false);
	});
});

describe('jobInput links', () => {
	it('takes only http(s) for the website and source link', () => {
		const ok = (o: object) => jobInput.safeParse({ company: 'A', title: 'B', ...o }).success;
		expect(ok({ website: 'https://a.test', sourceUrl: 'http://a.test/j' })).toBe(true);
		expect(ok({ website: 'javascript:alert(1)' })).toBe(false);
		expect(ok({ sourceUrl: 'javascript:alert(1)' })).toBe(false);
	});
});

describe('contactInput email', () => {
	it('refuses something that is not an email, and still allows none or empty', () => {
		expect(contactInput.safeParse({ name: 'Pat', email: 'pat.acme.com' }).success).toBe(false);
		expect(contactInput.safeParse({ name: 'Pat', email: 'pat@acme.com' }).success).toBe(true);
		expect(contactInput.safeParse({ name: 'Pat' }).success).toBe(true);
		expect(contactPatch.safeParse({ email: '' }).success).toBe(true);
		expect(contactPatch.safeParse({ email: 'pat@' }).success).toBe(false);
	});
});
