import { afterEach, describe, expect, it } from 'vitest';
import { applyCspNonce } from './csp-nonce';

const g = globalThis as { __webpack_nonce__?: string };

afterEach(() => {
	document.head.innerHTML = '';
	delete g.__webpack_nonce__;
});

describe('applyCspNonce', () => {
	it('copies the server nonce to where Radix style injection (get-nonce) reads it', () => {
		document.head.innerHTML = '<meta name="csp-nonce" content="abc+/123=">';
		applyCspNonce();
		expect(g.__webpack_nonce__).toBe('abc+/123=');
	});

	it('does nothing without the meta tag (Vite dev server)', () => {
		applyCspNonce();
		expect(g.__webpack_nonce__).toBeUndefined();
	});
});
