import { randomBytes } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import type { Config } from '../config.js';
import type { AppEnv } from './context.js';

/**
 * `style-src` is 'self' only, except on HTML pages: there a per-response nonce lets Radix's
 * scroll lock (react-remove-scroll-bar) inject its one <style> tag. The page reads the nonce
 * from <meta name="csp-nonce"> (see src/web/lib/csp-nonce.ts).
 */
const csp = (nonce?: string) =>
	[
		"default-src 'self'",
		"script-src 'self'",
		nonce ? `style-src 'self' 'nonce-${nonce}'` : "style-src 'self'",
		"style-src-attr 'unsafe-inline'",
		"img-src 'self' data:",
		"font-src 'self'",
		"connect-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join('; ');

export const newCspNonce = () => randomBytes(18).toString('base64');

/**
 * Whether this request reached us over https. The app is served both on http://localhost and
 * through Tailscale https at once, so decide per request: an allowed Origin, else an allowed
 * origin matching the Host header, else PUBLIC_ORIGIN.
 */
export function isHttps(c: Context, config: Config): boolean {
	const origin = c.req.header('origin');
	if (origin && config.allowedOrigins.includes(origin)) return origin.startsWith('https://');
	const host = c.req.header('host');
	const byHost = config.allowedOrigins.find((o) => new URL(o).host === host);
	return (byHost ?? config.publicOrigin).startsWith('https://');
}

export const securityHeaders =
	(config: Config): MiddlewareHandler<AppEnv> =>
	async (c, next) => {
		await next();
		const h = c.res.headers;
		// A route may set a stricter policy of its own (the logo route).
		if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', csp(c.get('cspNonce')));
		h.set('X-Content-Type-Options', 'nosniff');
		h.set('Referrer-Policy', 'no-referrer');
		h.set('Cross-Origin-Opener-Policy', 'same-origin');
		h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
		if (isHttps(c, config)) h.set('Strict-Transport-Security', 'max-age=31536000');
		if (c.req.path.startsWith('/api/')) h.set('Cache-Control', 'no-store');
	};

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The routes that take multipart bodies, each with its own body limit: DOL attachments, profile
 * imports, a document version's PDF and a job update's PDF (10 MB), company logos (512 KB).
 */
export const isUpload = (c: Context) =>
	c.req.method === 'POST' &&
	/^\/api\/(dol\/\d+\/attachments|profile\/import\/(resume|linkedin)|companies\/\d+\/logo|versions\/\d+\/pdf\/upload|jobs\/\d+\/update\/pdf)$/.test(
		c.req.path,
	);

export const originCheck =
	(allowed: string[]): MiddlewareHandler =>
	async (c, next) => {
		if (!SAFE.has(c.req.method)) {
			const origin = c.req.header('origin');
			const ok = origin
				? allowed.includes(origin)
				: c.req.header('sec-fetch-site') === 'same-origin';
			if (!ok) return c.json({ error: 'bad_origin' }, 403);
			// Bodies must be JSON: text/plain and form posts skip the CORS preflight. Browsers always
			// label string/form bodies, so any non-JSON content-type (or an unlabeled body) is refused.
			const type = c.req.header('content-type');
			if (isUpload(c)) {
				if (!type?.startsWith('multipart/form-data'))
					return c.json({ error: 'unsupported_media_type' }, 415);
				return next();
			}
			const unlabeledBody = !type && Number(c.req.header('content-length') ?? 0) > 0;
			if (unlabeledBody || (type && !type.startsWith('application/json'))) {
				return c.json({ error: 'unsupported_media_type' }, 415);
			}
		}
		await next();
	};
