import { asc, eq, max } from 'drizzle-orm';
import { Hono } from 'hono';
import { statusInput, statusOrder, statusPatch } from '../../shared/api.js';
import { job, status } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { readSettings } from '../settings.js';

export function statusesRoutes({ db }: Deps) {
	const app = new Hono<AppEnv>();
	const list = () => db.select().from(status).orderBy(asc(status.position), asc(status.id)).all();
	const idOf = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : null);

	app.get('/', (c) => c.json({ statuses: list() }));

	app.post('/', async (c) => {
		const body = statusInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const top =
			db
				.select({ m: max(status.position) })
				.from(status)
				.get()?.m ?? -1;
		const row = db
			.insert(status)
			.values({ label: body.data.label, position: top + 1 })
			.returning()
			.get();
		return c.json(row, 201);
	});

	// Registered before '/:id' so "order" is never read as an id.
	app.put('/order', async (c) => {
		const body = statusOrder.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const existing = list().map((s) => s.id);
		const ids = body.data.ids;
		if (
			ids.length !== existing.length ||
			new Set(ids).size !== ids.length ||
			!ids.every((i) => existing.includes(i))
		)
			return c.json({ error: 'bad_request' }, 400);
		db.transaction((tx) => {
			ids.forEach((id, position) => {
				tx.update(status).set({ position }).where(eq(status.id, id)).run();
			});
		});
		return c.json({ statuses: list() });
	});

	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = statusPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		if (id === null) return c.json({ error: 'not_found' }, 404);
		if (Object.keys(body.data).length === 0) return c.json({ error: 'bad_request' }, 400);
		const row = db.update(status).set(body.data).where(eq(status.id, id)).returning().get();
		return row ? c.json(row) : c.json({ error: 'not_found' }, 404);
	});

	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : db.select().from(status).where(eq(status.id, id)).get();
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (row.role !== null) return c.json({ error: 'status_has_role' }, 409);
		const inUse =
			db.select({ id: job.id }).from(job).where(eq(job.statusId, row.id)).limit(1).get() !==
				undefined || readSettings(db).pipeline.startStatusId === row.id;
		if (inUse) return c.json({ error: 'status_in_use' }, 409);
		db.delete(status).where(eq(status.id, row.id)).run();
		return c.body(null, 204);
	});

	return app;
}
