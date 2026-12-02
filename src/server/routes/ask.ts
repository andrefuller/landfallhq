import { eq } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { MAX_QUESTION } from '../../shared/ask.js';
import { answer } from '../ask/answer.js';
import { MAX_PAGE } from '../ask/page.js';
import {
	addMessage,
	createChat,
	deleteChat,
	getChat,
	listChats,
	needsAnswer,
} from '../ask/store.js';
import { chat } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';

/** `page`: where the question was asked, as the app's path and query (see pageLine). */
const page = z.string().max(MAX_PAGE).optional().catch(undefined);
const questionInput = z.object({ question: z.string().trim().min(1).max(MAX_QUESTION), page });
const retryInput = z.object({ page }).catch({ page: undefined });
const busy = { error: 'busy' } as const;

/** Chats with an answer under way. One process serves the app, so a set is enough. */
const answering = new Set<number>();

export function askRoutes(deps: Deps) {
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const exists = (id: number) =>
		!!db.select({ id: chat.id }).from(chat).where(eq(chat.id, id)).get();
	const question = async (c: Context<AppEnv>) =>
		questionInput.safeParse(await c.req.json().catch(() => null));

	/** Runs `start` and the answer under the chat's lock, then returns the chat. */
	const answered = async (
		c: Context<AppEnv>,
		id: number,
		status: 200 | 201,
		at: string | undefined,
		start = () => {},
	) => {
		if (answering.has(id)) return c.json(busy, 409);
		answering.add(id);
		try {
			start();
			await answer(deps, id, clock(), at);
		} finally {
			answering.delete(id);
		}
		const detail = getChat(db, id);
		return detail ? c.json(detail, status) : c.json(notFound, 404);
	};

	app.get('/chats', (c) => c.json({ chats: listChats(db) }));

	app.post('/chats', async (c) => {
		const body = await question(c);
		if (!body.success) return c.json(badRequest, 400);
		return answered(c, createChat(db, body.data.question, clock()), 201, body.data.page);
	});

	app.get('/chats/:id', (c) => {
		const id = idOf(c.req.param('id'));
		const detail = id === null ? null : getChat(db, id);
		return detail
			? c.json({ ...detail, answering: answering.has(detail.id) })
			: c.json(notFound, 404);
	});

	app.post('/chats/:id/messages', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !exists(id)) return c.json(notFound, 404);
		const body = await question(c);
		if (!body.success) return c.json(badRequest, 400);
		return answered(c, id, 200, body.data.page, () =>
			addMessage(db, id, { role: 'user', text: body.data.question }, clock()),
		);
	});

	app.post('/chats/:id/retry', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !exists(id)) return c.json(notFound, 404);
		if (answering.has(id)) return c.json(busy, 409);
		if (!needsAnswer(db, id)) return c.json({ error: 'nothing_to_retry' } as const, 409);
		const body = retryInput.parse(await c.req.json().catch(() => ({})));
		return answered(c, id, 200, body.page);
	});

	app.delete('/chats/:id', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !deleteChat(db, id)) return c.json(notFound, 404);
		return c.body(null, 204);
	});

	return app;
}
