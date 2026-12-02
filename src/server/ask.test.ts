import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { ChatDetail, ChatSummary } from '../shared/ask.js';
import type { Converse } from './ai/converse.js';
import { createApp } from './app.js';
import { systemPrompt } from './ask/answer.js';
import { createLoginLimiter } from './auth/rate-limit.js';
import { createUser } from './auth/users.js';
import { loadConfig } from './config.js';
import { aiRun, job } from './db/schema.js';
import { createSecretStore } from './secrets.js';
import { keyA, tempDb } from './test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 19, 15, 0); // 10:00 on Thu, Nov 19 in New York
const DAY = 86_400_000;

type Call = Parameters<Converse>[0];
const reply = (text: string, sources: { kind: string; id: number }[] = []) => ({
	output: { text, sources },
	inputTokens: 1,
	outputTokens: 1,
});

async function setup(opts: { key?: boolean } = {}) {
	const db = tempDb();
	const secrets = createSecretStore(db, keyA);
	if (opts.key !== false) secrets.set('anthropic_api_key', 'sk-test');
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const calls: Call[] = [];
	const ai: { converse: Converse } = { converse: async () => reply('No data on that.') };
	const app = createApp({
		db,
		config,
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		converse: async (a) => {
			calls.push(a);
			return ai.converse(a);
		},
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	/** A job last heard from 20 days ago. */
	const mkJob = async (company = 'Northwind Labs') => {
		const res = await send('POST', '/api/jobs', { company, title: 'Engineer' });
		const { id } = (await res.json()) as { id: number };
		db.update(job)
			.set({ createdAt: NOW - 20 * DAY })
			.where(eq(job.id, id))
			.run();
		return id;
	};
	const ask = async (question: string) => {
		const res = await send('POST', '/api/ask/chats', { question });
		return { res, chat: (await res.json()) as ChatDetail };
	};
	const outcomes = () =>
		db
			.select()
			.from(aiRun)
			.all()
			.map((r) => r.outcome);
	return { db, ai, calls, send, mkJob, ask, outcomes };
}

/** A converse that looks up quiet jobs and quotes the first one's days quiet. */
const quietAnswer =
	(extra: { kind: string; id: number }[] = []): Converse =>
	async (a) => {
		const out = a.lookups.list_jobs?.run({ minQuiet: 14 }) as {
			items: { id: number; company: string; daysQuiet: number }[];
		};
		const j = out.items[0];
		if (!j) return reply('Nothing is quiet.');
		return reply(`**${j.company}** has been quiet ${j.daysQuiet} days.`, [
			{ kind: 'job', id: j.id },
			...extra,
		]);
	};
const last = (chat: ChatDetail) => chat.messages[chat.messages.length - 1];

describe('ask routes', () => {
	it('answers from the lookups and keeps only the sources they returned', async () => {
		const { ai, calls, send, mkJob, ask } = await setup();
		const jobId = await mkJob();
		ai.converse = quietAnswer([{ kind: 'job', id: 9999 }]);
		const { res, chat } = await ask('Who has gone quiet?');
		expect(res.status).toBe(201);
		expect(chat.title).toBe('Who has gone quiet?');
		expect(chat.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
		expect(last(chat)).toMatchObject({
			text: '**Northwind Labs** has been quiet 20 days.',
			error: null,
			sources: [
				{ kind: 'job', id: jobId, label: 'Northwind Labs', href: `/pipeline?job=${jobId}` },
			],
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.system).toContain('Thu, Nov 19 (Thursday)');
		expect(calls[0]?.system).toContain('America/New_York');
		expect(calls[0]?.messages).toEqual([{ role: 'user', text: 'Who has gone quiet?' }]);

		const list = (await (await send('GET', '/api/ask/chats')).json()) as {
			chats: ChatSummary[];
		};
		expect(list.chats).toEqual([
			{
				id: chat.id,
				title: 'Who has gone quiet?',
				firstQuestion: 'Who has gone quiet?',
				updatedAt: NOW,
			},
		]);
		const got = await send('GET', `/api/ask/chats/${chat.id}`);
		expect(got.status).toBe(200);
		expect(await got.json()).toEqual({ ...chat, answering: false });
	});

	it('sends the history and answers a follow-up', async () => {
		const { ai, calls, send, mkJob, ask } = await setup();
		await mkJob();
		ai.converse = quietAnswer();
		const { chat } = await ask('Who has gone quiet?');
		const res = await send('POST', `/api/ask/chats/${chat.id}/messages`, {
			question: 'And for 20 days?',
		});
		expect(res.status).toBe(200);
		const detail = (await res.json()) as ChatDetail;
		expect(detail.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
		expect(calls[1]?.messages.map((m) => m.text)).toEqual([
			'Who has gone quiet?',
			'**Northwind Labs** has been quiet 20 days.',
			'And for 20 days?',
		]);
	});

	it('takes a number from the question or the history', async () => {
		const { ai, send, ask } = await setup();
		ai.converse = async () => reply('Nothing has been quiet 30 days.');
		const { chat } = await ask('Anything quiet 30 days?');
		expect(last(chat)?.error).toBeNull();
		ai.converse = async () => reply('Still nothing at 30 days.');
		const res = await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'Sure?' });
		expect(last((await res.json()) as ChatDetail)?.error).toBeNull();
	});

	it('asks once more naming a made-up number, and keeps the second answer', async () => {
		const { ai, calls, mkJob, ask, outcomes } = await setup();
		await mkJob();
		const good = quietAnswer();
		ai.converse = async (a) => (calls.length === 1 ? reply('Quiet 999 days.') : good(a));
		const { chat } = await ask('Who has gone quiet?');
		expect(calls).toHaveLength(2);
		const turns = calls[1]?.messages ?? [];
		expect(turns).toHaveLength(2);
		expect(turns[1]?.role).toBe('user');
		expect(turns[1]?.text).toContain('999');
		expect(last(chat)).toMatchObject({
			text: '**Northwind Labs** has been quiet 20 days.',
			error: null,
		});
		expect(outcomes()).toEqual(['ok', 'invalid_output', 'ok']);
	});

	it('saves unchecked after two made-up answers; retry replaces it', async () => {
		const { ai, calls, send, mkJob, ask, outcomes } = await setup();
		await mkJob();
		ai.converse = async () => reply('You should take it: quiet 999 days.');
		const { res, chat } = await ask('Who has gone quiet?');
		expect(res.status).toBe(201);
		expect(calls).toHaveLength(2);
		expect(calls[1]?.messages[1]?.text).toBe(
			'These numbers aren\'t in what you looked up: 999. Don\'t tell me which job or offer to take (you wrote: "you should take"). Answer again using only numbers and dates the lookups returned.',
		);
		expect(last(chat)).toMatchObject({
			role: 'assistant',
			text: '',
			sources: [],
			error: 'unchecked',
		});
		expect(outcomes()).toEqual(['ok', 'invalid_output', 'ok', 'invalid_output']);

		ai.converse = quietAnswer();
		const retry = await send('POST', `/api/ask/chats/${chat.id}/retry`);
		expect(retry.status).toBe(200);
		const fixed = (await retry.json()) as ChatDetail;
		expect(fixed.messages).toHaveLength(2);
		expect(last(fixed)).toMatchObject({
			text: '**Northwind Labs** has been quiet 20 days.',
			error: null,
		});
		expect(calls[2]?.messages).toEqual([{ role: 'user', text: 'Who has gone quiet?' }]);

		const again = await send('POST', `/api/ask/chats/${chat.id}/retry`);
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'nothing_to_retry' });
	});

	it("tells the AI who it can't pick for, and lets prep tips through", async () => {
		const { ai, calls, ask } = await setup();
		ai.converse = async () =>
			reply('You should prepare the migration story; pick a second story about accessibility.');
		const { chat } = await ask('What should I prep?');
		expect(calls[0]?.system).toContain(
			"- Don't tell the user which job or offer to take; preparation tips from the prep brief are fine.",
		);
		expect(calls[0]?.system).not.toContain("don't recommend what to do");
		expect(calls).toHaveLength(1);
		expect(last(chat)?.error).toBeNull();
	});

	it("takes today's date from the prompt as evidence", async () => {
		const { ai, calls, ask } = await setup();
		ai.converse = async () => reply('As of today (Thu, Nov 19), nothing has gone quiet.');
		const { chat } = await ask('Anything quiet?');
		expect(calls).toHaveLength(1);
		expect(last(chat)).toMatchObject({
			text: 'As of today (Thu, Nov 19), nothing has gone quiet.',
			error: null,
		});
	});

	it('takes the filters list_jobs applied as evidence', async () => {
		const { ai, calls, mkJob, ask } = await setup();
		await mkJob();
		ai.converse = async (a) => {
			a.lookups.list_jobs?.run({ minQuiet: 14 });
			return reply('**Northwind Labs** has been quiet 14 days or more.');
		};
		const { chat } = await ask('Who has gone quiet for two weeks?');
		expect(calls).toHaveLength(1);
		expect(last(chat)?.error).toBeNull();
	});

	it('saves ai_invalid_output for an empty answer, after one more try', async () => {
		const { ai, calls, ask, outcomes } = await setup();
		ai.converse = async () => reply('   ');
		const { chat } = await ask('Hello?');
		expect(calls).toHaveLength(2);
		expect(last(chat)).toMatchObject({ role: 'assistant', text: '', error: 'ai_invalid_output' });
		expect(outcomes()).toEqual(['invalid_output', 'invalid_output']);
	});

	it('answers a question left without an answer on retry', async () => {
		const { ai, calls, send, ask } = await setup();
		const { chat } = await ask('Hello?');
		ai.converse = async () => ({
			output: { text: 'Hi.', sources: [] },
			outputTokens: 1,
			get inputTokens(): number {
				throw new Error('boom');
			},
		});
		expect(
			(await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'One?' })).status,
		).toBe(500);
		ai.converse = async () => reply('Hi again.');
		const retry = await send('POST', `/api/ask/chats/${chat.id}/retry`);
		expect(retry.status).toBe(200);
		const detail = (await retry.json()) as ChatDetail;
		expect(detail.messages.map((m) => [m.role, m.text])).toEqual([
			['user', 'Hello?'],
			['assistant', 'No data on that.'],
			['user', 'One?'],
			['assistant', 'Hi again.'],
		]);
		expect(calls.at(-1)?.messages.at(-1)).toEqual({ role: 'user', text: 'One?' });
	});

	it('refuses a second question while one is being answered', async () => {
		const { ai, send, ask } = await setup();
		const { chat } = await ask('Hello?');
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		ai.converse = async () => {
			await gate;
			return reply('Done.');
		};
		const both = [
			send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'One?' }),
			send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'Two?' }),
		];
		const first = await Promise.race(both);
		expect(first.status).toBe(409);
		const loaded = await send('GET', `/api/ask/chats/${chat.id}`);
		expect((await loaded.json()).answering).toBe(true);
		expect(await first.json()).toEqual({ error: 'busy' });
		release();
		expect((await Promise.all(both)).map((r) => r.status).sort()).toEqual([200, 409]);
		const retry = await send('POST', `/api/ask/chats/${chat.id}/retry`);
		expect(retry.status).toBe(409);
		const done = await send('GET', `/api/ask/chats/${chat.id}`);
		expect((await done.json()).answering).toBe(false);
	});

	it('releases the chat after a failed call', async () => {
		const { ai, send, ask } = await setup();
		ai.converse = async () => {
			throw new Error('boom');
		};
		const { res, chat } = await ask('Hello?');
		expect(res.status).toBe(201);
		expect(last(chat)?.error).toBe('ai_unavailable');
		ai.converse = async () => reply('Hi.');
		const next = await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'Again?' });
		expect(next.status).toBe(200);
		expect(last((await next.json()) as ChatDetail)).toMatchObject({ text: 'Hi.', error: null });
	});

	it('releases the chat when the answer itself throws', async () => {
		const { ai, send, ask } = await setup();
		const { chat } = await ask('Hello?');
		// runChat reads the tokens outside its try, so this escapes answer().
		ai.converse = async () => ({
			output: { text: 'Hi.', sources: [] },
			outputTokens: 1,
			get inputTokens(): number {
				throw new Error('boom');
			},
		});
		const failed = await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'One?' });
		expect(failed.status).toBe(500);
		ai.converse = async () => reply('Hi.');
		const next = await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'Two?' });
		expect(next.status).toBe(200);
	});

	it('drops the answer to a chat deleted while it was answered', async () => {
		const { ai, send, ask } = await setup();
		const { chat } = await ask('Hello?');
		ai.converse = async () => {
			expect((await send('DELETE', `/api/ask/chats/${chat.id}`)).status).toBe(204);
			return reply('Hi.');
		};
		const res = await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'Again?' });
		expect(res.status).toBe(404);
	});

	it('keeps a deleted source, without a link', async () => {
		const { db, ai, send, mkJob, ask } = await setup();
		const jobId = await mkJob();
		ai.converse = quietAnswer();
		const { chat } = await ask('Who has gone quiet?');
		db.delete(job).where(eq(job.id, jobId)).run();
		const got = (await (await send('GET', `/api/ask/chats/${chat.id}`)).json()) as ChatDetail;
		expect(last(got)?.sources).toEqual([
			{ kind: 'job', id: jobId, label: 'Northwind Labs', href: null },
		]);
	});

	it('checks the question and the chat id', async () => {
		const { calls, send, ask } = await setup();
		expect((await send('POST', '/api/ask/chats', { question: 'x'.repeat(2001) })).status).toBe(400);
		expect((await send('POST', '/api/ask/chats', { question: '   ' })).status).toBe(400);
		expect((await send('POST', '/api/ask/chats', {})).status).toBe(400);
		expect(calls).toHaveLength(0);
		expect((await send('GET', '/api/ask/chats/999')).status).toBe(404);
		expect((await send('POST', '/api/ask/chats/999/messages', { question: 'Hi?' })).status).toBe(
			404,
		);
		expect((await send('POST', '/api/ask/chats/999/retry')).status).toBe(404);
		const { chat } = await ask('Hello?');
		expect(
			(await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: '' })).status,
		).toBe(400);
		expect((await send('DELETE', `/api/ask/chats/${chat.id}`)).status).toBe(204);
		expect((await send('GET', `/api/ask/chats/${chat.id}`)).status).toBe(404);
		expect((await send('DELETE', `/api/ask/chats/${chat.id}`)).status).toBe(404);
	});

	it('saves a missing key on the answer and still returns the chat', async () => {
		const { calls, send, ask } = await setup({ key: false });
		const { res, chat } = await ask('Hello?');
		expect(res.status).toBe(201);
		expect(last(chat)).toMatchObject({ role: 'assistant', text: '', error: 'ai_no_key' });
		const next = await send('POST', `/api/ask/chats/${chat.id}/messages`, { question: 'Again?' });
		expect(next.status).toBe(200);
		expect(last((await next.json()) as ChatDetail)?.error).toBe('ai_no_key');
		const retry = await send('POST', `/api/ask/chats/${chat.id}/retry`);
		expect(retry.status).toBe(200);
		expect(calls).toHaveLength(0);
	});
});

describe('systemPrompt', () => {
	it('tells the model which page the question came from, and quotes of it pass the check', async () => {
		const { ai, calls, send, mkJob } = await setup();
		const jobId = await mkJob('Tidewater');
		ai.converse = async () => reply(`You have job ${jobId} open.`);
		const res = await send('POST', '/api/ask/chats', {
			question: 'when did I apply to this one?',
			page: `/pipeline?job=${jobId}`,
		});
		const chat = (await res.json()) as ChatDetail;
		expect(calls[0]?.system).toContain(`with this job open (job id ${jobId})`);
		expect(calls[0]?.system).toContain('Tidewater · Engineer');
		expect(last(chat)).toMatchObject({ text: `You have job ${jobId} open.`, error: null });
		// A follow-up and a retry send their own page; an over-long one is ignored, not refused.
		await send('POST', `/api/ask/chats/${chat.id}/messages`, {
			question: 'and now?',
			page: '/offers',
		});
		expect(calls.at(-1)?.system).toContain('the Offers page');
		const long = await send('POST', `/api/ask/chats/${chat.id}/messages`, {
			question: 'again?',
			page: `/offers?${'x'.repeat(600)}`,
		});
		expect(long.status).toBe(200);
		expect(calls.at(-1)?.system).not.toContain('asked this from');
	});

	it('tells the model it cannot change data and where to update a job', () => {
		const prompt = systemPrompt(tempDb(), NOW);
		expect(prompt).toContain("You can't change the user's data");
		expect(prompt).toContain('Update from text or PDF');
	});
});
