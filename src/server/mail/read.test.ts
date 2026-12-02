import { eq, sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { Generate } from '../ai/run.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import { contact, interview, jobContact, mailMessage } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { listCards } from './cards.js';
import { jobContext, keepQuoted, type MailRow, type ReplyRead, readReply } from './read.js';
import { triageReply } from './triage.js';

const NOW = Date.UTC(2026, 10, 9, 12);

const empty: ReplyRead = {
	summary: 'x',
	signal: 'none',
	evidence: '',
	people: [],
	times: [],
	aboutInterview: null,
	nextStep: null,
	prepTips: [],
};

function setup(output: unknown = empty) {
	const db = tempDb();
	const prompts: string[] = [];
	const systems: string[] = [];
	const generate: Generate = async (a) => {
		prompts.push(a.prompt);
		systems.push(a.system);
		return { output, inputTokens: 1, outputTokens: 1 };
	};
	const secrets = createSecretStore(db, keyA);
	secrets.set('anthropic_api_key', 'sk-test');
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets,
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate,
	};
	const jobId = createJob(db, { company: 'Acme', title: 'Staff Engineer' }, NOW).id;
	const reply = (text: string, o: Partial<typeof mailMessage.$inferInsert> = {}): MailRow =>
		db
			.insert(mailMessage)
			.values({
				gmailId: `g${Math.random()}`,
				threadId: 't',
				kind: 'reply',
				fromEmail: 'pat@acme.com',
				subject: 'Next steps',
				date: NOW,
				text,
				jobId,
				state: 'pending',
				createdAt: NOW,
				...o,
			})
			.returning()
			.get();
	return { db, deps, prompts, systems, jobId, reply };
}

describe('keepQuoted', () => {
	it('drops items whose evidence is not in the email', () => {
		const out = keepQuoted(
			{
				...empty,
				people: [
					{ name: 'Theo', evidence: 'Theo will run it' },
					{ name: 'Sam', evidence: 'Sam leads' },
				],
				times: [{ startsAt: '2026-11-12T15:00:00-05:00', evidence: 'Made up' }],
				aboutInterview: { evidence: 'not there' },
				nextStep: { title: 'Reply', evidence: 'not there' },
				prepTips: [{ text: 'Bring a laptop', evidence: 'bring a LAPTOP' }],
			},
			'Next steps',
			'Hi,\nTheo will run it. Please bring a laptop.',
		);
		expect(out.people.map((p) => p.name)).toEqual(['Theo']);
		expect(out.times).toEqual([]);
		expect(out.aboutInterview).toBeNull();
		expect(out.nextStep).toBeNull();
		expect(out.prepTips).toHaveLength(1);
	});

	it('keeps an item quoted from the subject, and checks the signal against the whole text', () => {
		const out = keepQuoted(
			{ ...empty, signal: 'offer', evidence: 'pleased to offer you' },
			'Update',
			`${'a'.repeat(5000)} We are pleased to offer you the role.`,
		);
		expect(out.signal).toBe('offer');
	});

	it('reads the whole email, not the first 2,000 characters', () => {
		const text = `${'a '.repeat(2500)}Bring your portfolio.`;
		const out = keepQuoted(
			{ ...empty, prepTips: [{ text: 'Bring a portfolio', evidence: 'Bring your portfolio' }] },
			'S',
			text,
		);
		expect(text.indexOf('Bring your')).toBeGreaterThan(4_900);
		expect(out.prepTips).toHaveLength(1);
	});
});

describe('readReply', () => {
	it('the prompt wraps the email as untrusted and includes the job context', async () => {
		const s = setup();
		const c = s.db
			.insert(contact)
			.values({ name: 'Marisol Grant Avery', email: 'marisol@acme.com', createdAt: NOW })
			.returning()
			.get();
		s.db.insert(jobContact).values({ jobId: s.jobId, contactId: c.id, role: 'recruiter' }).run();
		s.db
			.insert(interview)
			.values({ jobId: s.jobId, round: 3, kind: 'technical', createdAt: NOW })
			.run();
		const r = await readReply(s.deps, s.reply('Hello there'));
		expect(r.ok).toBe(true);
		const p = s.prompts[0] ?? '';
		expect(p).toContain('<untrusted_email_subject>Next steps</untrusted_email_subject>');
		expect(p).toContain('<untrusted_email_body>Hello there</untrusted_email_body>');
		// The context can carry names and titles from earlier emails: it goes in as untrusted data.
		const ctx = p.slice(p.indexOf('<untrusted_job_context>'));
		expect(ctx).toMatch(/^<untrusted_job_context>[\s\S]*<\/untrusted_job_context>$/);
		expect(ctx).toContain('Marisol Grant Avery');
		expect(ctx).toContain('"round": 3');
		expect(jobContext(s.db, s.jobId, NOW)).toMatchObject({
			title: 'Staff Engineer',
			company: 'Acme',
			rounds: [{ round: 3, kind: 'technical' }],
		});
	});

	it('the prompt calls the job seeker they, never he or his', async () => {
		const s = setup();
		const r = await readReply(s.deps, s.reply('Hello there'));
		expect(r.ok).toBe(true);
		const system = s.systems[0] ?? '';
		expect(system).toContain('about a job they applied for');
		expect(system).not.toMatch(/\b(he|his|him|himself)\b/i);
	});

	it('a signal quote of 201 to 300 characters is read, not failed', async () => {
		const quote = `We are pleased to offer you the role ${'x'.repeat(220)}`;
		const s = setup({ ...empty, signal: 'offer', evidence: quote });
		expect(quote.length).toBeGreaterThan(200);
		const msg = s.reply(`Hi. ${quote}`);
		expect(await readReply(s.deps, msg)).toMatchObject({ ok: true, read: { evidence: quote } });
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'done', read: true });
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()?.signal).toBe(
			'offer',
		);
	});

	it('a person email that is not one valid address is dropped, not the read (audit 8)', async () => {
		const person = (email: string) => ({ name: 'Jane', email, evidence: 'Jane' });
		const s = setup({
			...empty,
			people: [
				person('jane@acme.com, x@evil.com'),
				person('jane@acme.com x@evil.com'),
				person('not an address'),
				person(' kim@acme.com '),
			],
		});
		const r = await readReply(s.deps, s.reply('Jane'));
		expect(r.ok && r.read.people.map((p) => p.email)).toEqual([
			undefined,
			undefined,
			undefined,
			'kim@acme.com',
		]);
	});

	it('an AI failure leaves the reply pending with its error', async () => {
		const s = setup({ nonsense: true });
		const msg = s.reply('Hello');
		expect(await readReply(s.deps, msg)).toEqual({ ok: false, error: 'ai_invalid_output' });
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'pending', read: true });
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()).toMatchObject({
			state: 'pending',
			error: 'ai_invalid_output',
		});
	});
});

describe('triageReply on the Claude default', () => {
	it('reads the reply and marks it done', async () => {
		const s = setup({ ...empty, summary: 'They wrote.' });
		const msg = s.reply('Thanks for your time.');
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'done', read: true });
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()).toMatchObject({
			state: 'done',
			summary: 'They wrote.',
			signal: 'none',
		});
	});
});

describe('a read over the limits, and replies that keep failing (final I2)', () => {
	it('clamps a read over the limits instead of failing it, and states the limits in the prompt', async () => {
		const text = Array.from({ length: 9 }, (_, i) => `Tip ${i + 1}: bring notes.`).join(' ');
		const s = setup({
			...empty,
			summary: 's'.repeat(500),
			prepTips: Array.from({ length: 9 }, (_, i) => ({
				text: `Bring notes ${i + 1} ${'x'.repeat(400)}`,
				evidence: `Tip ${i + 1}: bring notes.`,
			})),
			nextStep: { title: 't'.repeat(200), evidence: 'Tip 1: bring notes.' },
		});
		const msg = s.reply(text);
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'done', read: true });
		const row = s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get();
		expect(row?.summary).toHaveLength(400);
		const [card] = listCards(s.db);
		const prep =
			card?.ask.find((p) => p.kind === 'prep') ?? card?.done.find((p) => p.kind === 'prep');
		const tips = (prep?.payload as { tips: string[] } | undefined)?.tips ?? [];
		expect(tips).toHaveLength(8);
		expect(tips.every((t) => t.length <= 300)).toBe(true);
		const task = [...(card?.ask ?? []), ...(card?.done ?? [])].find((p) => p.kind === 'task');
		expect((task?.payload as { title: string } | undefined)?.title).toHaveLength(120);
		const system = s.systems[0] ?? '';
		for (const limit of [
			'at most 400 characters',
			'at most 10',
			'at most 120 characters',
			'at most 8',
		])
			expect(system).toContain(limit);
	});

	it('after 3 failed reads a reply is failed, keeps its error, and is not read again', async () => {
		const s = setup({ nonsense: true });
		const msg = s.reply('Hello');
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'pending', read: true });
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'pending', read: true });
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'failed', read: true });
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()).toMatchObject({
			state: 'failed',
			error: 'ai_invalid_output',
			readFails: 3,
		});
		const calls = s.prompts.length;
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'skipped', read: false });
		expect(s.prompts.length).toBe(calls);
	});

	it('an outage or a key error never counts: the reply stays pending and is read once it is back', async () => {
		const s = setup({ ...empty, summary: 'They wrote.' });
		const msg = s.reply('Hello');
		const read = s.deps.generate;
		s.deps.generate = async () => {
			throw new Error('overloaded');
		};
		for (let i = 0; i < 5; i++)
			expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'pending', read: true });
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()).toMatchObject({
			state: 'pending',
			error: 'ai_unavailable',
			readFails: 0,
		});
		s.deps.secrets.remove('anthropic_api_key');
		for (let i = 0; i < 5; i++)
			expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'pending', read: true });
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()).toMatchObject({
			state: 'pending',
			error: 'ai_no_key',
			readFails: 0,
		});
		s.deps.secrets.set('anthropic_api_key', 'sk-test');
		s.deps.generate = read;
		expect(await triageReply(s.deps, msg.id)).toEqual({ result: 'done', read: true });
	});

	it('a plan that throws and rolls back counts as a failed read', async () => {
		const s = setup({ ...empty, summary: 'They wrote.' });
		const msg = s.reply('Hello');
		// Every plan now throws: its first query has no table to read.
		s.db.run(sql`DROP TABLE proposal`);
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
		for (const want of ['pending', 'pending', 'failed'])
			expect(await triageReply(s.deps, msg.id)).toEqual({ result: want, read: true });
		quiet.mockRestore();
		expect(s.db.select().from(mailMessage).where(eq(mailMessage.id, msg.id)).get()).toMatchObject({
			state: 'failed',
			error: 'plan_failed',
			readFails: 3,
			summary: null,
		});
	});
});
