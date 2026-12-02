import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { pasteJob } from '../../shared/api.js';
import { todayIn } from '../../shared/dates.js';
import { pasteThread, type ThreadReview, threadApply } from '../../shared/thread.js';
import { aiErrorBody, aiErrorStatus, runAi } from '../ai/run.js';
import { contact, job } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { readPosting } from '../jobs/read-posting.js';
import { readSettings } from '../settings.js';
import { ApplyRefused, applyThread } from '../threads/apply.js';
import { THREAD_SYSTEM, threadExtract, threadPrompt } from '../threads/extract.js';
import { buildThreadReview } from '../threads/review.js';
import { findStoredReply, findUnmatchedReply, storedSender } from '../threads/stored.js';

export function pasteRoutes(deps: Deps) {
	const app = new Hono<AppEnv>();

	app.post('/job', async (c) => {
		const body = pasteJob.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const out = await readPosting(deps, body.data);
		if (!out.ok) return c.json(aiErrorBody(out), aiErrorStatus(out.error));
		return c.json(out.res);
	});

	// Reads a thread into proposals; saves nothing (the apply route does, on their confirmation).
	app.post('/thread', async (c) => {
		const body = pasteThread.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const { text, contactId, jobId, force } = body.data;
		const { db } = deps;
		const missing =
			(contactId !== undefined &&
				!db.select({ id: contact.id }).from(contact).where(eq(contact.id, contactId)).get()) ||
			(jobId !== undefined && !db.select({ id: job.id }).from(job).where(eq(job.id, jobId)).get());
		if (missing) return c.json({ error: 'bad_request' }, 400);
		const stored = findStoredReply(db, text);
		if (stored && !force)
			return c.json({
				stored: { mailId: stored.mailId, jobId: stored.jobId, subject: stored.subject },
			});
		const { dol, contact: me } = readSettings(db);
		const pasteDate = todayIn(dol.timeZone, new Date((deps.now ?? Date.now)()));
		const name = `${me.firstName} ${me.lastName}`.trim() || 'the user';
		const out = await runAi(deps, 'thread_paste', {
			system: THREAD_SYSTEM,
			prompt: threadPrompt(text, { pasteDate, timeZone: dol.timeZone, name }),
			schema: threadExtract,
		});
		if (!out.ok) return c.json(aiErrorBody(out), aiErrorStatus(out.error));
		const review: ThreadReview = buildThreadReview(db, out.data, {
			pasteDate,
			contactId,
			jobId,
			...(stored
				? { stored: { ...stored, ...storedSender(db, stored.mailId), timeZone: dol.timeZone } }
				: {}),
		});
		const waiting = findUnmatchedReply(db, text);
		return c.json(waiting ? { ...review, unmatched: waiting } : review);
	});

	// Saves exactly what they ticked in the review, in one transaction.
	app.post('/thread/apply', async (c) => {
		const body = threadApply.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		try {
			return c.json(applyThread(deps, body.data, (deps.now ?? Date.now)()));
		} catch (e) {
			if (e instanceof ApplyRefused) return c.json({ error: 'bad_request' }, 400);
			throw e;
		}
	});
	return app;
}
