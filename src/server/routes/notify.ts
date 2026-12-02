import { Hono } from 'hono';
import type { AppEnv, Deps } from '../http/context.js';
import { sendPush } from '../notify/ntfy.js';

/** /api/notify: the Send test button in Settings → Notifications. */
export function notifyRoutes(deps: Deps) {
	const app = new Hono<AppEnv>();

	app.post('/test', async (c) => {
		const r = await sendPush(deps, { body: 'Test from Landfall' });
		if (r.ok) return c.json({ ok: true });
		return c.json({ error: r.error }, r.error === 'not_configured' ? 409 : 502);
	});

	return app;
}
