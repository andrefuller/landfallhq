import { describe, expect, it } from 'vitest';
import { chatTitle } from '../../shared/ask.js';
import { company, job, status } from '../db/schema.js';
import { tempDb } from '../test/helpers.js';
import { addMessage, createChat, deleteChat, getChat, history, listChats } from './store.js';

describe('chatTitle', () => {
	it('keeps a short question as it is', () => {
		const q = "which jobs haven't heard back in 2 weeks";
		expect(chatTitle(q)).toBe(q);
	});

	it('cuts a long question at a whole word, without trailing punctuation', () => {
		const q = `${'alpha beta, gamma delta '.repeat(5)}end`;
		const t = chatTitle(q);
		expect(t.length).toBeLessThanOrEqual(60);
		expect(q.startsWith(t)).toBe(true);
		expect(q[t.length]).toMatch(/[ ,]/);
		expect(t).not.toMatch(/[\s,.;:!?-]$/);
	});
});

describe('chat store', () => {
	it('lists the newest chat first with its first question', () => {
		const db = tempDb();
		const a = createChat(db, 'older question', 1000);
		const b = createChat(db, 'newer question', 2000);
		addMessage(db, a, { role: 'assistant', text: 'ok' }, 3000);
		expect(listChats(db).map((c) => c.id)).toEqual([a, b]);
		expect(listChats(db)[0]).toMatchObject({
			title: 'older question',
			firstQuestion: 'older question',
			updatedAt: 3000,
		});
	});

	it('returns the messages in order', () => {
		const db = tempDb();
		const id = createChat(db, 'q1', 1);
		addMessage(db, id, { role: 'assistant', text: 'a1' }, 2);
		addMessage(db, id, { role: 'user', text: 'q2' }, 3);
		expect(getChat(db, id)?.messages.map((m) => m.text)).toEqual(['q1', 'a1', 'q2']);
		expect(getChat(db, 999)).toBeNull();
	});

	it('gives a source href, and null when the thing is gone', () => {
		const db = tempDb();
		const st = db.select().from(status).get();
		const co = db.insert(company).values({ name: 'Acme' }).returning().get();
		const j = db
			.insert(job)
			.values({
				companyId: co.id,
				title: 'Eng',
				statusId: st?.id ?? 1,
				createdAt: 1,
				updatedAt: 1,
				lastActivityAt: 1,
			})
			.returning()
			.get();
		const id = createChat(db, 'q', 1);
		addMessage(
			db,
			id,
			{
				role: 'assistant',
				text: 'a',
				sources: [
					{ kind: 'job', id: j.id, label: 'Eng' },
					{ kind: 'job', id: 999, label: 'Gone' },
					{ kind: 'offer', id: 5, label: 'Offer' },
					{ kind: 'dol_week', id: 0, label: 'Week', week: '2026-11-09' },
				],
			},
			2,
		);
		const sources = getChat(db, id)?.messages[1]?.sources;
		expect(sources?.map((s) => s.href)).toEqual([`/pipeline?job=${j.id}`, null, null, '/dol']);
	});

	it('deletes the messages with the chat', () => {
		const db = tempDb();
		const id = createChat(db, 'q', 1);
		expect(deleteChat(db, id)).toBe(true);
		expect(deleteChat(db, id)).toBe(false);
		expect(db.$client.prepare('select count(*) as n from chat_message').get()).toEqual({ n: 0 });
	});

	it('history drops an errored answer', () => {
		const db = tempDb();
		const id = createChat(db, 'm0', 1);
		for (let i = 1; i <= 5; i++) addMessage(db, id, { role: 'user', text: `m${i}` }, 1 + i);
		addMessage(db, id, { role: 'assistant', text: 'failed', error: 'unchecked' }, 7);
		addMessage(db, id, { role: 'user', text: 'm6' }, 8);
		const texts = history(db, id).map((m) => m.text);
		expect(texts).not.toContain('failed');
		expect(texts).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6']);
	});

	it('history keeps the last 20 messages, oldest first', () => {
		const db = tempDb();
		const id = createChat(db, 'm0', 1);
		for (let i = 1; i <= 25; i++) addMessage(db, id, { role: 'user', text: `m${i}` }, 1 + i);
		const h = history(db, id);
		expect(h).toHaveLength(20);
		expect(h[0]?.text).toBe('m6');
		expect(h[19]?.text).toBe('m25');
		expect(history(db, id, 3).map((m) => m.text)).toEqual(['m23', 'm24', 'm25']);
	});
});
