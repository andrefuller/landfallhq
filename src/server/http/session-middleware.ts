import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { SESSION_TTL_MS, validateSession } from '../auth/sessions.js';
import { type AppEnv, type Deps, SESSION_COOKIE } from './context.js';
import { isHttps } from './security.js';

export function writeSessionCookie(
	c: Context,
	token: string,
	secure: boolean,
	maxAgeMs = SESSION_TTL_MS,
) {
	setCookie(c, SESSION_COOKIE, token, {
		httpOnly: true,
		sameSite: 'Strict',
		path: '/',
		secure,
		maxAge: Math.floor(maxAgeMs / 1000),
	});
}

export const loadSession =
	({ db, config, now = Date.now }: Deps): MiddlewareHandler<AppEnv> =>
	async (c, next) => {
		const token = getCookie(c, SESSION_COOKIE);
		const s = token ? validateSession(db, token, now()) : null;
		if (s) {
			c.set('userId', s.userId);
			if (s.refreshed && token) writeSessionCookie(c, token, isHttps(c, config));
		}
		await next();
	};

const PUBLIC = new Set(['/api/health', '/api/auth/login', '/api/auth/setup', '/api/auth/status']);

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
	if (!PUBLIC.has(c.req.path) && c.get('userId') === undefined) {
		return c.json({ error: 'unauthenticated' }, 401);
	}
	await next();
};
