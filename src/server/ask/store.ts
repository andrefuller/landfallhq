import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import {
	type ChatDetail,
	type ChatError,
	type ChatSource,
	type ChatSummary,
	chatTitle,
} from '../../shared/ask.js';
import type { Db } from '../db/client.js';
import { chat, chatMessage, interview, job, offer, task } from '../db/schema.js';

type NewMessage = {
	role: 'user' | 'assistant';
	text: string;
	sources?: ChatSource[];
	error?: ChatError | null;
};

const row = (chatId: number, m: NewMessage, at: number) => ({
	chatId,
	role: m.role,
	text: m.text,
	sources: m.sources ?? [],
	error: m.error ?? null,
	createdAt: at,
});

/** Starts a chat from its first question; returns the chat id. */
export function createChat(db: Db, question: string, at: number): number {
	return db.transaction((tx) => {
		const c = tx
			.insert(chat)
			.values({ title: chatTitle(question), createdAt: at, updatedAt: at })
			.returning({ id: chat.id })
			.get();
		tx.insert(chatMessage)
			.values(row(c.id, { role: 'user', text: question }, at))
			.run();
		return c.id;
	});
}

export function addMessage(db: Db, chatId: number, m: NewMessage, at: number): number {
	return db.transaction((tx) => {
		const r = tx
			.insert(chatMessage)
			.values(row(chatId, m, at))
			.returning({ id: chatMessage.id })
			.get();
		tx.update(chat).set({ updatedAt: at }).where(eq(chat.id, chatId)).run();
		return r.id;
	});
}

/** Retry: overwrites the chat's last message when it is an assistant answer that failed. */
export function replaceLastAnswer(db: Db, chatId: number, m: NewMessage, at: number): void {
	db.transaction((tx) => {
		const last = tx
			.select({ id: chatMessage.id, role: chatMessage.role, error: chatMessage.error })
			.from(chatMessage)
			.where(eq(chatMessage.chatId, chatId))
			.orderBy(desc(chatMessage.id))
			.get();
		if (last?.role !== 'assistant' || last.error === null) return;
		const { chatId: _, ...values } = row(chatId, m, at);
		tx.update(chatMessage).set(values).where(eq(chatMessage.id, last.id)).run();
		tx.update(chat).set({ updatedAt: at }).where(eq(chat.id, chatId)).run();
	});
}

/** True when the chat's last message is an assistant answer that failed: the one a retry replaces. */
export function lastAnswerFailed(db: Db, chatId: number): boolean {
	const last = db
		.select({ role: chatMessage.role, error: chatMessage.error })
		.from(chatMessage)
		.where(eq(chatMessage.chatId, chatId))
		.orderBy(desc(chatMessage.id))
		.get();
	return last?.role === 'assistant' && last.error !== null;
}

/**
 * True when Try again has something to answer: a failed answer, or a question left without one
 * (its answer threw). The caller checks that nothing is answering the chat.
 */
export function needsAnswer(db: Db, chatId: number): boolean {
	const last = db
		.select({ role: chatMessage.role })
		.from(chatMessage)
		.where(eq(chatMessage.chatId, chatId))
		.orderBy(desc(chatMessage.id))
		.get();
	return last?.role === 'user' || lastAnswerFailed(db, chatId);
}

export function listChats(db: Db): ChatSummary[] {
	return db
		.select({
			id: chat.id,
			title: chat.title,
			updatedAt: chat.updatedAt,
			firstQuestion: sql<string>`coalesce((select text from chat_message m
				where m.chat_id = ${chat.id} and m.role = 'user' order by m.id limit 1), '')`,
		})
		.from(chat)
		.orderBy(desc(chat.updatedAt), desc(chat.id))
		.all();
}

export function getChat(db: Db, id: number): ChatDetail | null {
	const c = db.select().from(chat).where(eq(chat.id, id)).get();
	if (!c) return null;
	const rows = db
		.select()
		.from(chatMessage)
		.where(eq(chatMessage.chatId, id))
		.orderBy(asc(chatMessage.id))
		.all();
	const all = rows.flatMap((r) => r.sources);
	const ids = (kind: ChatSource['kind']) => [
		...new Set(all.filter((s) => s.kind === kind).map((s) => s.id)),
	];
	const live = (ids: number[], from: (ids: number[]) => { id: number }[]) =>
		new Set(ids.length ? from(ids).map((r) => r.id) : []);
	const jobs = live(ids('job'), (i) =>
		db.select({ id: job.id }).from(job).where(inArray(job.id, i)).all(),
	);
	const rounds = live(ids('round'), (i) =>
		db.select({ id: interview.id }).from(interview).where(inArray(interview.id, i)).all(),
	);
	const offers = live(ids('offer'), (i) =>
		db.select({ id: offer.id }).from(offer).where(inArray(offer.id, i)).all(),
	);
	const tasks = new Map(
		(ids('task').length
			? db
					.select({ id: task.id, jobId: task.jobId })
					.from(task)
					.where(inArray(task.id, ids('task')))
					.all()
			: []
		).map((t) => [t.id, t.jobId]),
	);
	const href = (s: ChatSource): string | null => {
		switch (s.kind) {
			case 'job':
				return jobs.has(s.id) ? `/pipeline?job=${s.id}` : null;
			case 'round':
				return rounds.has(s.id) && s.jobId !== undefined
					? `/pipeline?job=${s.jobId}&tab=interviews`
					: null;
			case 'offer':
				return offers.has(s.id) ? '/offers' : null;
			case 'task': {
				const jobId = tasks.get(s.id);
				return jobId ? `/pipeline?job=${jobId}&tab=tasks` : null;
			}
			case 'dol_week':
				return '/dol';
		}
	};
	return {
		id: c.id,
		title: c.title,
		messages: rows.map((r) => ({
			id: r.id,
			role: r.role,
			text: r.text,
			sources: r.sources.map((s) => ({ ...s, href: href(s) })),
			error: r.error,
			createdAt: r.createdAt,
		})),
	};
}

/** The last `limit` messages, oldest first, without answers that failed. */
export function history(
	db: Db,
	chatId: number,
	limit = 20,
): { role: 'user' | 'assistant'; text: string }[] {
	return db
		.select({ role: chatMessage.role, text: chatMessage.text })
		.from(chatMessage)
		.where(
			and(
				eq(chatMessage.chatId, chatId),
				or(eq(chatMessage.role, 'user'), sql`${chatMessage.error} is null`),
			),
		)
		.orderBy(desc(chatMessage.id))
		.limit(limit)
		.all()
		.reverse();
}

export function deleteChat(db: Db, id: number): boolean {
	return db.delete(chat).where(eq(chat.id, id)).run().changes > 0;
}
