/**
 * Radix's scroll lock injects one <style> tag through `get-nonce`, which reads the
 * `__webpack_nonce__` global. The server puts this page's CSP nonce in a meta tag
 * (src/server/app.ts); copy it there before anything renders.
 */
export function applyCspNonce(): void {
	const nonce = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content;
	if (nonce) (globalThis as { __webpack_nonce__?: string }).__webpack_nonce__ = nonce;
}
