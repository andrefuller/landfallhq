// A pasted email with no job title, and one waiting in Unmatched (the Close rejection, Nov 30).
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { ThreadApply } from '../../shared/thread.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { interaction, job, mailMessage, status } from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import type { ThreadExtract } from './extract.js';
import { buildThreadReview } from './review.js';
import { findUnmatchedReply } from './stored.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2026-11-30T19:30:00Z');
const NORTHWIND_AI = JSON.parse(
	readFileSync(new URL('./fixtures/northwind.ai.json', import.meta.url), 'utf8'),
) as ThreadExtract;

/** What the AI read off a rejection: the company, no role. */
const rejection: ThreadExtract = {
	...NORTHWIND_AI,
	contact: null,
	employer: { name: 'Close' },
	agency: null,
	job: null,
	recruiterClaims: [],
	interview: null,
	nextStep: null,
	rejection: true,
	channel: 'email',
	messages: [
		{
			...(NORTHWIND_AI.messages[0] as ThreadExtract['messages'][number]),
			channel: 'email',
			direction: 'inbound',
			kind: 'email',
			summary: 'Close said they are moving forward with other candidates.',
		},
	],
};

const withStatus = (db: Db, role: string) =>
	db.select().from(status).where(eq(status.role, role)).get()?.id ?? -1;

function unmatchedReply(db: Db) {
	return db
		.insert(mailMessage)
		.values({
			gmailId: 'g-close',
			threadId: 't-close',
			kind: 'reply',
			fromEmail: 'team@close.example',
			fromName: 'The Close Team',
			subject: 'Thank you, Renée',
			date: NOW - 12 * 86_400_000,
			text: 'Thanks for applying',
			state: 'unmatched',
			createdAt: NOW,
		})
		.returning()
		.get();
}

async function setup() {
	const db = tempDb();
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp({
		db,
		config,
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		background: () => {},
	});
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const apply = (body: unknown) =>
		app.request('/api/paste/thread/apply', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: JSON.stringify(body),
		});
	return { db, apply };
}

describe('a pasted email that names a company but no role', () => {
	it("goes on the company's only job, even a closed one", () => {
		const db = tempDb();
		const j = createJob(
			db,
			{ company: 'Close', title: 'Senior Software Engineer – Marketing' },
			NOW,
		);
		const review = buildThreadReview(db, rejection, { pasteDate: '2026-11-30' });
		expect(review.job).toMatchObject({
			existingId: j.id,
			title: 'Senior Software Engineer – Marketing',
		});
		expect(review.jobChoices).toBeUndefined();
	});

	it('with several jobs there, offers them to pick (open first) instead of choosing one', () => {
		const db = tempDb();
		const closed = createJob(
			db,
			{ company: 'Close', title: 'Senior Software Engineer – Marketing' },
			NOW,
		);
		db.update(job)
			.set({ statusId: withStatus(db, 'withdrawn') })
			.where(eq(job.id, closed.id))
			.run();
		const open = createJob(db, { company: 'Close', title: 'Staff Engineer' }, NOW);
		const review = buildThreadReview(db, rejection, { pasteDate: '2026-11-30' });
		expect(review.job).toBeNull();
		expect(review.jobChoices?.map((c) => c.id)).toEqual([open.id, closed.id]);
		expect(review.jobChoices?.[1]).toMatchObject({ status: 'Withdrawn' });
	});
});

describe('the email waiting in Unmatched', () => {
	it('is found by subject and sender; one already on a job is not', () => {
		const db = tempDb();
		const m = unmatchedReply(db);
		const pasted =
			'From: The Close Team <team@close.example>\nSubject: Thank you, Renée\n\nThanks for applying';
		expect(findUnmatchedReply(db, pasted)).toEqual({ mailId: m.id, subject: 'Thank you, Renée' });
		db.update(mailMessage).set({ state: 'done' }).where(eq(mailMessage.id, m.id)).run();
		expect(findUnmatchedReply(db, pasted)).toBeNull();
	});

	it('saving the paste on a job attaches it, linked to the received email, and it leaves Unmatched', async () => {
		const { db, apply } = await setup();
		const j = createJob(
			db,
			{ company: 'Close', title: 'Senior Software Engineer – Marketing' },
			NOW,
		);
		const m = unmatchedReply(db);
		const body: ThreadApply = {
			job: { id: j.id, set: {} },
			unmatchedMailId: m.id,
			interactions: [
				{
					key: 'm1',
					date: '2026-11-18',
					channel: 'email',
					direction: 'inbound',
					summary: 'Close said no.',
				},
			],
			dol: [],
		};
		expect((await apply(body)).status).toBe(200);
		expect(db.select().from(mailMessage).where(eq(mailMessage.id, m.id)).get()).toMatchObject({
			jobId: j.id,
			state: 'done',
			handledAt: NOW,
		});
		expect(db.select().from(interaction).all()).toMatchObject([
			{ jobId: j.id, gmailMessageId: 'g-close', summary: 'Close said no.' },
		]);
	});

	it('activity on no job and no contact is refused, so it never lands nowhere', async () => {
		const { db, apply } = await setup();
		const body: ThreadApply = {
			interactions: [
				{
					key: 'm1',
					date: '2026-11-18',
					channel: 'email',
					direction: 'inbound',
					summary: 'Close said no.',
				},
			],
			dol: [],
		};
		expect((await apply(body)).status).toBe(400);
		expect(db.select().from(interaction).all()).toEqual([]);
	});
});
