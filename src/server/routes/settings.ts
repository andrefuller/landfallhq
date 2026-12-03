import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { AI_PROVIDERS, KEY_SECRET } from '../../shared/ai.js';
import { canStartJobs, secretValue, settingsPatch } from '../../shared/api.js';
import { SECRET_NAMES, type SecretName } from '../../shared/secrets.js';
import { clearModelCache } from '../ai/models.js';
import { rescoreMatches } from '../alerts/matches.js';
import { status } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { readSettings, writeSettingKey } from '../settings.js';

export function settingsRoutes({ db, secrets }: Deps) {
	const app = new Hono<AppEnv>();

	const read = () => readSettings(db);

	app.get('/', (c) => c.json(read()));

	app.put('/', async (c) => {
		const patch = settingsPatch.safeParse(await c.req.json().catch(() => null));
		if (!patch.success) return c.json({ error: 'bad_request' }, 400);
		const startId = patch.data.pipeline?.startStatusId;
		if (startId != null) {
			const start = db.select().from(status).where(eq(status.id, startId)).get();
			if (!start || !canStartJobs(start)) return c.json({ error: 'invalid_start_status' }, 400);
		}
		const updatedAt = Date.now();
		// pipeline, dol and answers merge into what's saved: a PUT with some of their fields keeps the rest.
		const saved = read();
		const data = {
			...patch.data,
			...(patch.data.pipeline && { pipeline: { ...saved.pipeline, ...patch.data.pipeline } }),
			...(patch.data.dol && { dol: { ...saved.dol, ...patch.data.dol } }),
			...(patch.data.answers && { answers: { ...saved.answers, ...patch.data.answers } }),
		};
		for (const [key, v] of Object.entries(data)) writeSettingKey(db, key, v, updatedAt);
		if (patch.data.google) rescoreMatches(db);
		return c.json(read());
	});

	const clearFor = (name: SecretName) => {
		for (const p of AI_PROVIDERS) if (KEY_SECRET[p] === name) clearModelCache(db, p);
	};

	const isName = (n: string): n is SecretName => (SECRET_NAMES as readonly string[]).includes(n);

	app.get('/secrets', (c) => c.json({ secrets: secrets.list() }));

	app.put('/secrets/:name', async (c) => {
		const name = c.req.param('name');
		if (!isName(name)) return c.json({ error: 'not_found' }, 404);
		const body = secretValue.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		secrets.set(name, body.data.value);
		clearFor(name);
		return c.body(null, 204);
	});

	app.delete('/secrets/:name', (c) => {
		const name = c.req.param('name');
		if (!isName(name)) return c.json({ error: 'not_found' }, 404);
		secrets.remove(name);
		clearFor(name);
		return c.body(null, 204);
	});

	return app;
}
