import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { loginBody, setupBody } from '../../shared/api.js';
import { burnVerify, verifyPassword } from '../auth/password.js';
import { createSession, revokeSession } from '../auth/sessions.js';
import { sameSetupCode } from '../auth/setup-code.js';
import {
	createUser,
	findUser,
	InvalidUsernameError,
	type User,
	UserExistsError,
	userCount,
	validate,
	WeakPasswordError,
} from '../auth/users.js';
import { user } from '../db/schema.js';
import { type AppEnv, type Deps, SESSION_COOKIE } from '../http/context.js';
import { isHttps } from '../http/security.js';
import { writeSessionCookie } from '../http/session-middleware.js';

export function authRoutes(deps: Deps) {
	const { db, config, limiter, now = Date.now } = deps;
	const app = new Hono<AppEnv>();
	// Spent by the first successful setup; never valid again in this process.
	let setupCode = deps.setupCode;

	app.get('/status', (c) => {
		const userId = c.get('userId');
		const u =
			userId === undefined ? undefined : db.select().from(user).where(eq(user.id, userId)).get();
		return c.json({
			hasUser: userCount(db) > 0,
			authenticated: Boolean(u),
			...(u ? { username: u.username } : {}),
		});
	});

	app.post('/login', async (c) => {
		const body = loginBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		if (userCount(db) === 0) return c.json({ error: 'no_user' }, 401);

		const { username, password } = body.data;
		const key = `user:${username}`;
		const gate = limiter.attempt(key);
		if (!gate.allowed) {
			c.header('Retry-After', String(gate.retryAfterSec));
			return c.json({ error: 'rate_limited' }, 429);
		}

		const u = findUser(db, username);
		const ok = u ? await verifyPassword(u.passwordHash, password) : await burnVerify(password);
		if (!u || !ok) return c.json({ error: 'invalid_credentials' }, 401);
		limiter.succeed(key);
		const prior = getCookie(c, SESSION_COOKIE);
		if (prior) revokeSession(db, prior); // always a fresh token; the old one dies
		const { token } = createSession(db, u.id, now());
		writeSessionCookie(c, token, isHttps(c, config));
		return c.json({ username: u.username });
	});

	app.post('/setup', async (c) => {
		const body = setupBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		if (userCount(db) > 0) return c.json({ error: 'user_exists' }, 409);

		// The account rules first, so a rejected password doesn't spend a rate-limit attempt.
		try {
			validate(body.data.username, body.data.password);
		} catch (e) {
			if (e instanceof InvalidUsernameError || e instanceof WeakPasswordError)
				return c.json({ error: 'bad_request', message: e.message }, 400);
			throw e;
		}

		const gate = limiter.attempt('setup');
		if (!gate.allowed) {
			c.header('Retry-After', String(gate.retryAfterSec));
			return c.json({ error: 'rate_limited' }, 429);
		}
		if (!setupCode || !sameSetupCode(setupCode, body.data.code))
			return c.json({ error: 'bad_setup_code' }, 401);

		let u: User;
		try {
			u = await createUser(db, body.data.username, body.data.password);
		} catch (e) {
			if (e instanceof UserExistsError) return c.json({ error: 'user_exists' }, 409);
			// validate()'s username and password rules, worded as the CLI words them.
			if (e instanceof InvalidUsernameError || e instanceof WeakPasswordError)
				return c.json({ error: 'bad_request', message: e.message }, 400);
			throw e;
		}
		limiter.succeed('setup');
		setupCode = undefined;
		const prior = getCookie(c, SESSION_COOKIE);
		if (prior) revokeSession(db, prior);
		const { token } = createSession(db, u.id, now());
		writeSessionCookie(c, token, isHttps(c, config));
		return c.json({ username: u.username });
	});

	app.post('/logout', (c) => {
		const token = getCookie(c, SESSION_COOKIE);
		if (token) revokeSession(db, token);
		writeSessionCookie(c, '', isHttps(c, config), 0);
		return c.body(null, 204);
	});

	return app;
}
