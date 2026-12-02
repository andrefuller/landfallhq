import { describe, expect, it } from 'vitest';
import { checkUpload } from './files.js';

const text = new TextEncoder().encode('From: a@b.c\r\nSubject: Applied\r\n\r\nThanks');
const pdf = new TextEncoder().encode('%PDF-1.7\n');

describe('checkUpload', () => {
	it('accepts .eml claimed as message/rfc822, empty, or application/octet-stream', () => {
		// Browsers report '' or octet-stream for .eml when no mail app is registered (common on Windows).
		for (const claimed of ['message/rfc822', '', 'application/octet-stream'])
			expect(checkUpload('reply.eml', claimed, text), claimed).toBe('message/rfc822');
	});

	it('still refuses a .eml claimed as some other type', () => {
		expect(checkUpload('reply.eml', 'text/html', text)).toBeNull();
	});

	it('keeps the exact-type rule for other extensions', () => {
		expect(checkUpload('a.pdf', 'application/pdf', pdf)).toBe('application/pdf');
		expect(checkUpload('a.pdf', '', pdf)).toBeNull();
		expect(checkUpload('a.pdf', 'application/octet-stream', pdf)).toBeNull();
	});
});
