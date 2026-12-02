import { asc, eq, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { taskInput, taskPatch } from '../../shared/api.js';
import { contact, job, task } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';

export function tasksRoutes({ db, now }: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/', (c) => {
		const open = c.req.query('open') === '1';
		const rows = db
			.select()
			.from(task)
			.where(open ? isNull(task.doneAt) : undefined)
			.orderBy(sql`${task.dueDate} is null`, asc(task.dueDate), asc(task.createdAt), asc(task.id))
			.all();
		return c.json({ tasks: rows });
	});

	app.post('/', async (c) => {
		const body = taskInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { jobId, contactId, dueDate, title } = body.data;
		if (jobId !== undefined && !db.select().from(job).where(eq(job.id, jobId)).get())
			return c.json(badRequest, 400);
		if (
			contactId !== undefined &&
			!db.select().from(contact).where(eq(contact.id, contactId)).get()
		)
			return c.json(badRequest, 400);
		const created = db
			.insert(task)
			.values({
				title,
				dueDate: dueDate ?? null,
				jobId: jobId ?? null,
				contactId: contactId ?? null,
				createdAt: clock(),
			})
			.returning()
			.get();
		return c.json(created, 201);
	});

	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = taskPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const current = id === null ? undefined : db.select().from(task).where(eq(task.id, id)).get();
		if (id === null || !current) return c.json(notFound, 404);
		const { done, ...fields } = body.data;
		if (fields.jobId != null && !db.select().from(job).where(eq(job.id, fields.jobId)).get())
			return c.json(badRequest, 400);
		if (
			fields.contactId != null &&
			!db.select().from(contact).where(eq(contact.id, fields.contactId)).get()
		)
			return c.json(badRequest, 400);
		const set: Partial<typeof task.$inferInsert> = { ...fields };
		// Any link change is a move: the link not named is cleared, so one place holds the task.
		if (fields.jobId !== undefined || fields.contactId !== undefined) {
			set.jobId = fields.jobId ?? null;
			set.contactId = fields.contactId ?? null;
		}
		if (done === true) set.doneAt = current.doneAt ?? clock();
		if (done === false) set.doneAt = null;
		if (Object.keys(set).length === 0) return c.json(current);
		return c.json(db.update(task).set(set).where(eq(task.id, id)).returning().get());
	});

	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !db.select().from(task).where(eq(task.id, id)).get())
			return c.json(notFound, 404);
		db.delete(task).where(eq(task.id, id)).run();
		return c.body(null, 204);
	});

	return app;
}
