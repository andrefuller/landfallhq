import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { EmailCard, UnmatchedItem } from '../../shared/mail.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import {
	contact,
	dolActivity,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	proposal,
	setting,
	task,
} from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createInterview } from '../interviews/create.js';
import { createJob } from '../jobs/repo.js';
import { writeInteraction } from '../mail/interaction.js';
import type { ReplyRead } from '../mail/read.js';
import { triageReply } from '../mail/triage.js';
import { createSecretStore } from '../secrets.js';
import { readSettings } from '../settings.js';
import { enableDol, keyA, mailOnOllama, tempDb } from '../test/helpers.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.UTC(2026, 10, 12, 12);
const R3 = '2026-11-20T15:00:00Z';

const NOTHING: ReplyRead = {
	summary: 'They wrote.',
	signal: 'none',
	evidence: '',
	times: [],
	people: [],
	aboutInterview: null,
	nextStep: null,
	prepTips: [],
};

async function setup() {
	const db = tempDb();
	enableDol(db);
	mailOnOllama(db);
	let triaged: ReplyRead = NOTHING;
	const background: (() => Promise<void>)[] = [];
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate: async () => ({ output: triaged, inputTokens: 1, outputTokens: 1 }),
		providerFetch: (async () =>
			new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }))) as typeof fetch,
		background: (j) => {
			background.push(j);
		},
	};
	db.insert(setting)
		.values({
			key: 'google',
			value: JSON.stringify({ fromAddress: 'me@example.com' }),
			updatedAt: NOW,
		})
		.run();
	await createUser(db, 'casey', 'correct-horse-battery');
	const app = createApp(deps);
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

	const acme = createJob(db, { company: 'Acme', title: 'Staff Engineer' }, NOW).id;
	const pat = db
		.insert(contact)
		.values({ name: 'Pat Doe', email: 'pat@acme.com', company: 'Acme', createdAt: NOW })
		.returning()
		.get().id;
	db.insert(jobContact).values({ jobId: acme, contactId: pat, role: 'recruiter' }).run();
	const round = (startsAt: string, jobId = acme) =>
		db.transaction((tx) =>
			createInterview(tx, jobId, { kind: 'other', startsAt, durationMin: 60 }, NOW, 'UTC'),
		);

	let n = 0;
	/** A reply from Pat on the job, read by the AI as `read` and planned as the mail check would. */
	const arrive = async (read: Partial<ReplyRead>, o: { date?: number; jobId?: number } = {}) => {
		n++;
		const row = db
			.insert(mailMessage)
			.values({
				gmailId: `g${n}`,
				threadId: `t${n}`,
				kind: 'reply',
				fromEmail: 'pat@acme.com',
				fromName: 'Pat Doe',
				subject: `Next steps ${n}`,
				date: o.date ?? NOW - n * 1000,
				text: 'Thanks for your time. Round three is on the 20th with Jake Ross (jake@acme.com).',
				jobId: o.jobId ?? acme,
				contactId: pat,
				state: 'pending',
				createdAt: NOW,
			})
			.returning()
			.get();
		writeInteraction(
			db,
			{
				jobId: row.jobId ?? acme,
				contactId: pat,
				gmailId: row.gmailId,
				subject: row.subject,
				date: row.date,
			},
			'UTC',
			NOW,
		);
		triaged = { ...NOTHING, ...read };
		await triageReply(deps, row.id);
		return row.id;
	};
	const items = (mailId: number) =>
		db.select().from(proposal).where(eq(proposal.mailMessageId, mailId)).all();
	const item = (mailId: number, kind: string) => {
		const p = items(mailId).find((r) => r.kind === kind);
		if (!p) throw new Error(`no ${kind} proposal`);
		return p;
	};
	const cards = async () =>
		((await (await send('GET', '/api/mail/cards')).json()) as { cards: EmailCard[] }).cards;
	const msg = (id: number) => db.select().from(mailMessage).where(eq(mailMessage.id, id)).get();
	return {
		db,
		send,
		acme,
		pat,
		round,
		arrive,
		items,
		item,
		cards,
		msg,
		background,
		setTriaged: (r: Partial<ReplyRead>) => {
			triaged = { ...NOTHING, ...r };
		},
	};
}

/** They set these kinds to apply on their own. */
function prefs(db: ReturnType<typeof tempDb>, auto: Partial<Record<string, 'auto'>>) {
	const value = JSON.stringify({
		fromAddress: 'me@example.com',
		whenEmailArrives: { contact: 'ask', interview: 'ask', task: 'ask', prep: 'ask', ...auto },
	});
	db.insert(setting)
		.values({ key: 'google', value, updatedAt: NOW })
		.onConflictDoUpdate({ target: setting.key, set: { value } })
		.run();
}

const JAKE = {
	name: 'Jake Ross',
	email: 'jake@acme.com',
	role: 'interviewer' as const,
	evidence: 'Jake Ross',
};

describe('email cards', () => {
	it('cards group by email: done holds applied items, ask holds open ones', async () => {
		const s = await setup();
		const r1 = s.round(R3);
		const a = await s.arrive({
			times: [{ startsAt: R3, evidence: 'on the 20th' }],
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
		});
		// Read before this shipped: an old open proposal, never re-read, still asks.
		const old = s.db
			.insert(mailMessage)
			.values({
				gmailId: 'old',
				threadId: 'old',
				kind: 'reply',
				fromEmail: 'pat@acme.com',
				subject: 'Earlier',
				date: NOW - 86_400_000,
				jobId: s.acme,
				state: 'done',
				createdAt: NOW,
			})
			.returning()
			.get().id;
		s.db
			.insert(proposal)
			.values({
				mailMessageId: old,
				jobId: s.acme,
				kind: 'task',
				payload: { title: 'Old task' },
				createdAt: NOW,
			})
			.run();
		// Handled: no card.
		const handled = await s.arrive({
			nextStep: { title: 'Handled one', evidence: 'Thanks for your time' },
		});
		s.db.update(mailMessage).set({ handledAt: NOW }).where(eq(mailMessage.id, handled)).run();

		const cards = await s.cards();
		expect(cards.map((c) => c.mail.id)).toEqual([a, old]);
		const [card, oldCard] = cards;
		expect(card).toMatchObject({
			mail: { id: a, subject: 'Next steps 1', interviewId: r1.id },
			job: { id: s.acme, title: 'Staff Engineer', company: 'Acme', logoUrl: null },
			round: { id: r1.id, round: 1, kind: 'other', startsAt: R3 },
		});
		expect(card?.done.map((p) => [p.kind, p.state])).toEqual([['link_round', 'applied']]);
		expect(card?.ask.map((p) => [p.kind, p.state])).toEqual([['task', 'open']]);
		expect(oldCard).toMatchObject({ round: null, done: [] });
		expect(oldCard?.ask.map((p) => p.payload)).toEqual([{ title: 'Old task' }]);
	});

	it('confirm applies ticked items with edits and dismisses the rest', async () => {
		const s = await setup();
		const a = await s.arrive({
			people: [{ name: 'Jake Ross', email: 'jake@acme.com', evidence: 'Jake Ross' }],
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
			prepTips: [{ text: 'Know the API', evidence: 'Thanks for your time' }],
		});
		const t = s.item(a, 'task');
		const c = s.item(a, 'contact');
		const prep = s.item(a, 'prep');

		// Only the editable fields, checked against the kind: never an id.
		const bad = [
			{ id: t.id, payload: { jobId: 999 } },
			{ id: t.id, payload: { title: '' } },
			{ id: t.id, payload: { dueDate: 'next week' } },
			{ id: c.id, payload: { existingContactId: s.pat } },
			{ id: prep.id, payload: { interviewId: 5 } },
		];
		for (const b of bad)
			expect((await s.send('POST', `/api/mail/${a}/confirm`, { items: [b] })).status).toBe(400);
		const elsewhere = await s.arrive({
			nextStep: { title: 'Another', evidence: 'Thanks for your time' },
		});
		const other = s.item(elsewhere, 'task');
		expect(
			(await s.send('POST', `/api/mail/${a}/confirm`, { items: [{ id: other.id }] })).status,
		).toBe(400);
		expect(s.db.select().from(task).all()).toEqual([]);

		const res = await s.send('POST', `/api/mail/${a}/confirm`, {
			items: [
				{ id: t.id, payload: { title: 'Send the portfolio deck', dueDate: '2026-11-19' } },
				{ id: c.id, payload: { name: 'Jake A. Ross', role: 'interviewer' } },
			],
		});
		expect(res.status).toBe(200);
		const card = (await res.json()) as EmailCard;
		expect(card.mail.id).toBe(a);
		expect(card.ask).toEqual([]);

		expect(s.db.select().from(task).all()).toMatchObject([
			{ title: 'Send the portfolio deck', dueDate: '2026-11-19', jobId: s.acme },
		]);
		const jake = s.db.select().from(contact).where(eq(contact.email, 'jake@acme.com')).get();
		expect(jake?.name).toBe('Jake A. Ross');
		expect(
			s.db
				.select()
				.from(jobContact)
				.where(eq(jobContact.contactId, jake?.id ?? 0))
				.get()?.role,
		).toBe('interviewer');
		expect(s.items(a).map((p) => [p.kind, p.state])).toEqual([
			['contact', 'confirmed'],
			['task', 'confirmed'],
			['prep', 'dismissed'],
		]);
		expect(s.item(a, 'task').undo).toMatchObject({ kind: 'task' });
		expect(s.msg(a)?.handledAt).toBe(NOW);
		expect((await s.cards()).map((x) => x.mail.id)).toEqual([elsewhere]);
		// Decided already: nothing is applied twice.
		expect((await s.send('POST', `/api/mail/${a}/confirm`, { items: [{ id: t.id }] })).status).toBe(
			409,
		);
	});

	it('undo reverses only what the app did', async () => {
		const s = await setup();
		s.round('2026-11-16T15:00:00Z');
		s.round('2026-11-18T15:00:00Z');
		const r3 = s.round(R3);
		// Jake is at Acme with a phone they typed in, but no email and not on this job.
		const jake = s.db
			.insert(contact)
			.values({ name: 'Jake Ross', phone: '555-0100', company: 'Acme', createdAt: NOW })
			.returning()
			.get().id;
		const a = await s.arrive({
			times: [{ startsAt: R3, evidence: 'on the 20th' }],
			people: [JAKE],
		});
		const pr = s.item(a, 'person_round');
		const fill = s.item(a, 'fill_contact');
		expect([pr.state, fill.state]).toEqual(['applied', 'applied']);
		const roundOf = () => s.db.select().from(interview).where(eq(interview.id, r3.id)).get();
		expect(roundOf()?.people).toBe('Jake Ross');
		expect(
			s.db.select().from(jobContact).where(eq(jobContact.contactId, jake)).get(),
		).toBeDefined();

		// They take Jake off round 3 themselves, and adds someone else.
		s.db.update(interview).set({ people: 'Sam Lee' }).where(eq(interview.id, r3.id)).run();
		const res = await s.send('POST', `/api/proposals/${pr.id}/undo`);
		expect(res.status).toBe(200);
		expect(roundOf()?.people).toBe('Sam Lee');
		expect(
			s.db.select().from(jobContact).where(eq(jobContact.contactId, jake)).get(),
		).toBeUndefined();
		expect(s.item(a, 'person_round').state).toBe('undone');

		// Undoing the filled email clears only that: their phone stays.
		expect((await s.send('POST', `/api/proposals/${fill.id}/undo`)).status).toBe(200);
		expect(s.db.select().from(contact).where(eq(contact.id, jake)).get()).toMatchObject({
			email: null,
			phone: '555-0100',
			name: 'Jake Ross',
		});
		// Only applied or confirmed items can be undone, once.
		expect((await s.send('POST', `/api/proposals/${fill.id}/undo`)).status).toBe(409);
		expect((await s.send('POST', '/api/proposals/999/undo')).status).toBe(404);
		// Confirmed before undo records were kept: said so, not guessed at.
		const legacy = s.db
			.insert(proposal)
			.values({
				mailMessageId: a,
				jobId: s.acme,
				kind: 'task',
				payload: { title: 'Old task' },
				state: 'confirmed',
				createdAt: NOW,
			})
			.returning()
			.get().id;
		const noUndo = await s.send('POST', `/api/proposals/${legacy}/undo`);
		expect(noUndo.status).toBe(409);
		expect(await noUndo.json()).toEqual({ error: 'no_undo' });

		// A round the app made goes with its suggested DOL row; a task they edited stays.
		prefs(s.db, { interview: 'auto', task: 'auto', prep: 'auto' });
		s.db.update(job).set({ notes: 'My own note' }).where(eq(job.id, s.acme)).run();
		const b = await s.arrive({
			times: [{ startsAt: '2026-11-25T15:00:00Z', evidence: 'Round three' }],
			nextStep: { title: 'Book a room', evidence: 'Thanks for your time' },
			prepTips: [{ text: 'Know the API', evidence: 'Thanks for your time' }],
		});
		const iv = s.item(b, 'interview');
		const newRound = (iv.undo as { interviewId: number }).interviewId;
		expect(
			s.db.select().from(dolActivity).where(eq(dolActivity.originId, newRound)).all(),
		).toHaveLength(1);
		const t = s.item(b, 'task');
		const taskId = (t.undo as { taskId: number }).taskId;
		s.db.update(task).set({ title: 'Book a big room' }).where(eq(task.id, taskId)).run();
		// No round linked: the tips went on the job's notes, after what they wrote there.
		const notes = () => s.db.select().from(job).where(eq(job.id, s.acme)).get()?.notes;
		expect(notes()).toBe('My own note\n\nPrep tips from “Next steps 2”:\n- Know the API');
		expect((await s.send('POST', `/api/proposals/${s.item(b, 'prep').id}/undo`)).status).toBe(200);
		expect(notes()).toBe('My own note');
		expect((await s.send('POST', `/api/proposals/${iv.id}/undo`)).status).toBe(200);
		expect(s.db.select().from(interview).where(eq(interview.id, newRound)).get()).toBeUndefined();
		expect(s.db.select().from(dolActivity).where(eq(dolActivity.originId, newRound)).all()).toEqual(
			[],
		);
		expect((await s.send('POST', `/api/proposals/${t.id}/undo`)).status).toBe(200);
		expect(s.db.select().from(task).where(eq(task.id, taskId)).get()?.title).toBe(
			'Book a big room',
		);
		expect(s.item(b, 'task').state).toBe('undone');
	});

	it('undo leaves their own words byte for byte, and skips a round they moved', async () => {
		const s = await setup();
		const r3 = s.round(R3);
		s.db
			.update(interview)
			.set({ people: 'Dana Kim,  VP, Eng', prepNotes: 'My notes' })
			.where(eq(interview.id, r3.id))
			.run();
		s.db.insert(contact).values({ name: 'Jake Ross', company: 'Acme', createdAt: NOW }).run();
		const a = await s.arrive({
			times: [{ startsAt: R3, evidence: 'on the 20th' }],
			people: [JAKE],
			prepTips: [{ text: 'Know the API', evidence: 'Thanks for your time' }],
		});
		const roundOf = (id: number) => s.db.select().from(interview).where(eq(interview.id, id)).get();
		expect(roundOf(r3.id)?.people).toBe('Dana Kim,  VP, Eng, Jake Ross');
		await s.send('POST', `/api/proposals/${s.item(a, 'prep').id}/confirm`);
		expect(roundOf(r3.id)?.prepNotes).toBe('My notes\n\n- Know the API');
		// They write more after the tips.
		s.db
			.update(interview)
			.set({ prepNotes: 'My notes\n\n- Know the API\n\nAsk about on-call  ' })
			.where(eq(interview.id, r3.id))
			.run();

		expect(
			(await s.send('POST', `/api/proposals/${s.item(a, 'person_round').id}/undo`)).status,
		).toBe(200);
		expect(roundOf(r3.id)?.people).toBe('Dana Kim,  VP, Eng');
		expect((await s.send('POST', `/api/proposals/${s.item(a, 'prep').id}/undo`)).status).toBe(200);
		expect(roundOf(r3.id)?.prepNotes).toBe('My notes\n\nAsk about on-call  ');

		// A round the app made, then moved by them: undo keeps it, and the status it set.
		prefs(s.db, { interview: 'auto' });
		const b = await s.arrive({
			times: [{ startsAt: '2026-11-25T15:00:00Z', evidence: 'Round three' }],
		});
		const made = (s.item(b, 'interview').undo as { interviewId: number }).interviewId;
		const statusNow = s.db.select().from(job).where(eq(job.id, s.acme)).get()?.statusId;
		s.db
			.update(interview)
			.set({ startsAt: '2026-11-26T15:00:00Z' })
			.where(eq(interview.id, made))
			.run();
		expect((await s.send('POST', `/api/proposals/${s.item(b, 'interview').id}/undo`)).status).toBe(
			200,
		);
		expect(roundOf(made)?.startsAt).toBe('2026-11-26T15:00:00Z');
		expect(s.db.select().from(job).where(eq(job.id, s.acme)).get()?.statusId).toBe(statusNow);
		expect(s.item(b, 'interview').state).toBe('undone');
	});

	it('make automatic flips the preference and applies the item; status gives 400', async () => {
		const s = await setup();
		const r1 = s.round(R3);
		const a = await s.arrive({
			signal: 'rejection',
			evidence: 'Thanks for your time',
			times: [{ startsAt: R3, evidence: 'on the 20th' }],
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
		});
		const t = s.item(a, 'task');
		const res = await s.send('POST', `/api/proposals/${t.id}/automatic`);
		expect(res.status).toBe(200);
		expect(readSettings(s.db).google.whenEmailArrives).toEqual({
			contact: 'ask',
			interview: 'ask',
			task: 'auto',
			prep: 'ask',
		});
		expect(readSettings(s.db).google.fromAddress).toBe('me@example.com');
		expect(s.item(a, 'task')).toMatchObject({ state: 'applied', undo: { kind: 'task' } });
		expect(s.db.select().from(task).all()).toMatchObject([{ title: 'Send the portfolio' }]);
		const card = (await res.json()) as EmailCard;
		expect(card.done.map((p) => p.kind)).toEqual(['link_round', 'task']);
		expect(card.round?.id).toBe(r1.id);

		expect(
			(await s.send('POST', `/api/proposals/${s.item(a, 'status').id}/automatic`)).status,
		).toBe(400);
		expect(
			(await s.send('POST', `/api/proposals/${s.item(a, 'link_round').id}/automatic`)).status,
		).toBe(400);
		expect(s.item(a, 'status').state).toBe('open');
		expect((await s.send('POST', `/api/proposals/${t.id}/automatic`)).status).toBe(409);
	});

	it('make automatic applies the edited payload; an id edit is a 400 and changes nothing', async () => {
		const s = await setup();
		s.round(R3);
		const a = await s.arrive({
			signal: 'rejection',
			evidence: 'Thanks for your time',
			times: [{ startsAt: R3, evidence: 'on the 20th' }],
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
		});
		const t = s.item(a, 'task');
		const bad = await s.send('POST', `/api/proposals/${t.id}/automatic`, {
			payload: { interviewId: 5 },
		});
		expect(bad.status).toBe(400);
		expect(s.item(a, 'task').state).toBe('open');
		expect(readSettings(s.db).google.whenEmailArrives.task).toBe('ask');

		const ok = await s.send('POST', `/api/proposals/${t.id}/automatic`, {
			payload: { title: 'Send the portfolio by Friday' },
		});
		expect(ok.status).toBe(200);
		expect(s.db.select().from(task).all()).toMatchObject([
			{ title: 'Send the portfolio by Friday' },
		]);
		expect(s.item(a, 'task').decidedAt).not.toBeNull();
		const card = (await ok.json()) as EmailCard;
		expect(card.done.find((p) => p.kind === 'task')?.decidedAt).not.toBeNull();
	});

	it('make automatic refuses a round whose time is free text, from the item or an edit', async () => {
		const s = await setup();
		const a = await s.arrive({ signal: 'interview', evidence: 'Thanks for your time' });
		const iv = s.item(a, 'interview');
		// An item that holds "Thursday afternoon" (as triage could before times were checked).
		s.db
			.update(proposal)
			.set({ payload: { kind: 'other', startsAt: 'Thursday afternoon' } })
			.where(eq(proposal.id, iv.id))
			.run();
		expect((await s.send('POST', `/api/proposals/${iv.id}/automatic`)).status).toBe(400);
		for (const startsAt of ['Thursday afternoon', '2026-11-20 15:00', '2026-11-20T15:00'])
			expect(
				(await s.send('POST', `/api/proposals/${iv.id}/automatic`, { payload: { startsAt } }))
					.status,
			).toBe(400);
		expect(s.item(a, 'interview').state).toBe('open');
		expect(s.db.select().from(interview).all()).toEqual([]);
		expect(readSettings(s.db).google.whenEmailArrives.interview).toBe('ask');

		const ok = await s.send('POST', `/api/proposals/${iv.id}/automatic`, {
			payload: { startsAt: R3 },
		});
		expect(ok.status).toBe(200);
		expect(s.db.select().from(interview).all()).toMatchObject([{ startsAt: R3 }]);
	});

	it('not this job undoes everything and sends the email to Unmatched', async () => {
		const s = await setup();
		const r1 = s.round(R3);
		const a = await s.arrive({
			times: [{ startsAt: R3, evidence: 'on the 20th' }],
			people: [JAKE],
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
			prepTips: [{ text: 'Know the API', evidence: 'Thanks for your time' }],
		});
		// The task they confirmed; Jake (a new person) and prep wait.
		await s.send('POST', `/api/proposals/${s.item(a, 'task').id}/confirm`);
		expect(s.db.select().from(task).all()).toHaveLength(1);
		expect(s.msg(a)?.interviewId).toBe(r1.id);

		expect((await s.send('POST', `/api/mail/${a}/not-this-job`)).status).toBe(200);
		expect(s.db.select().from(task).all()).toEqual([]);
		expect(s.db.select().from(interaction).all()).toEqual([]);
		expect(s.msg(a)).toMatchObject({
			jobId: null,
			contactId: null,
			interviewId: null,
			state: 'unmatched',
		});
		expect(s.items(a).map((p) => [p.kind, p.state])).toEqual([
			['link_round', 'undone'],
			['contact', 'dismissed'],
			['task', 'undone'],
			['prep', 'dismissed'],
		]);
		expect(await s.cards()).toEqual([]);
		const unmatched = (await (await s.send('GET', '/api/mail/unmatched')).json()) as {
			messages: UnmatchedItem[];
		};
		expect(unmatched.messages.map((m) => m.id)).toEqual([a]);
		// Already in Unmatched: nothing to undo.
		expect((await s.send('POST', `/api/mail/${a}/not-this-job`)).status).toBe(409);
		expect((await s.send('POST', '/api/mail/999/not-this-job')).status).toBe(404);
	});

	it("not this job puts the job's last activity back to what is left on it", async () => {
		const s = await setup();
		const DAY = 24 * 60 * 60 * 1000;
		s.db
			.update(job)
			.set({ createdAt: NOW - 10 * DAY, lastActivityAt: NOW - 10 * DAY })
			.where(eq(job.id, s.acme))
			.run();
		s.db
			.insert(interaction)
			.values({
				jobId: s.acme,
				kind: 'call',
				date: '2026-11-07',
				summary: 'Intro call',
				createdAt: NOW - 5 * DAY,
			})
			.run();
		const a = await s.arrive({});
		const lastActivity = () =>
			s.db.select().from(job).where(eq(job.id, s.acme)).get()?.lastActivityAt;
		// The email's own date (a second before NOW).
		expect(lastActivity()).toBe(NOW - 1000);
		expect((await s.send('POST', `/api/mail/${a}/not-this-job`)).status).toBe(200);
		expect(lastActivity()).toBe(NOW - 5 * DAY);
	});

	it('not this job takes off a round and a person the app made, and the status the round set', async () => {
		const s = await setup();
		prefs(s.db, { interview: 'auto', contact: 'auto' });
		const statusOf = () => s.db.select().from(job).where(eq(job.id, s.acme)).get()?.statusId;
		const before = statusOf();
		const a = await s.arrive({
			times: [{ startsAt: R3, evidence: 'on the 20th' }],
			people: [JAKE],
		});
		const made = (s.item(a, 'interview').undo as { interviewId: number }).interviewId;
		expect(s.item(a, 'interview').undo).toMatchObject({ status: { from: before } });
		expect(statusOf()).not.toBe(before);
		expect(s.item(a, 'contact').state).toBe('applied');
		expect(
			s.db.select().from(contact).where(eq(contact.email, 'jake@acme.com')).get(),
		).toBeDefined();
		const legacy = s.db
			.insert(proposal)
			.values({
				mailMessageId: a,
				jobId: s.acme,
				kind: 'task',
				payload: { title: 'Old task' },
				state: 'confirmed',
				createdAt: NOW,
			})
			.returning()
			.get().id;

		const res = await s.send('POST', `/api/mail/${a}/not-this-job`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, notUndone: [legacy] });
		expect(s.db.select().from(interview).where(eq(interview.id, made)).get()).toBeUndefined();
		expect(s.db.select().from(dolActivity).where(eq(dolActivity.originId, made)).all()).toEqual([]);
		expect(statusOf()).toBe(before);
		expect(
			s.db.select().from(contact).where(eq(contact.email, 'jake@acme.com')).get(),
		).toBeUndefined();
		expect(s.item(a, 'interview').state).toBe('undone');
		expect(s.item(a, 'contact').state).toBe('undone');
	});

	it('undoing a person the app made keeps them once they have added to them; only the job link goes (final M1)', async () => {
		for (const edit of [
			{ phone: '555-0100' },
			{ notes: 'Met at the meetup' },
			{ linkedinUrl: 'https://linkedin.com/in/jake' },
			{ title: 'Staff Engineer' },
		]) {
			const s = await setup();
			prefs(s.db, { contact: 'auto' });
			const a = await s.arrive({ people: [JAKE] });
			const made = s.item(a, 'contact');
			expect(made.state).toBe('applied');
			const id = (made.undo as { contactId: number }).contactId;
			s.db.update(contact).set(edit).where(eq(contact.id, id)).run();
			expect((await s.send('POST', `/api/proposals/${made.id}/undo`)).status).toBe(200);
			expect(s.db.select().from(contact).where(eq(contact.id, id)).get()).toMatchObject(edit);
			expect(s.db.select().from(jobContact).where(eq(jobContact.contactId, id)).all()).toEqual([]);
		}
		// Untouched, it goes.
		const s = await setup();
		prefs(s.db, { contact: 'auto' });
		const a = await s.arrive({ people: [JAKE] });
		const made = s.item(a, 'contact');
		const id = (made.undo as { contactId: number }).contactId;
		expect((await s.send('POST', `/api/proposals/${made.id}/undo`)).status).toBe(200);
		expect(s.db.select().from(contact).where(eq(contact.id, id)).get()).toBeUndefined();
	});

	it('got it hides a fully automatic card', async () => {
		const s = await setup();
		s.round(R3);
		const a = await s.arrive({ times: [{ startsAt: R3, evidence: 'on the 20th' }] });
		const [card] = await s.cards();
		expect(card?.mail.id).toBe(a);
		expect(card?.ask).toEqual([]);
		expect(card?.done.map((p) => p.kind)).toEqual(['link_round']);
		expect((await s.send('POST', `/api/mail/${a}/got-it`)).status).toBe(200);
		expect(await s.cards()).toEqual([]);
		expect(s.msg(a)?.handledAt).toBe(NOW);

		// Done: the rest is dismissed and the card closes.
		const b = await s.arrive({
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
		});
		expect((await s.send('POST', `/api/mail/${b}/done`)).status).toBe(200);
		expect(s.item(b, 'task').state).toBe('dismissed');
		expect(await s.cards()).toEqual([]);
		expect((await s.send('POST', '/api/mail/999/got-it')).status).toBe(404);
	});

	it('a reply that is only logged gets a card; old mail never planned does not (final I4)', async () => {
		const s = await setup();
		const a = await s.arrive({});
		expect(s.items(a)).toEqual([]);
		expect(s.msg(a)?.plannedAt).toBe(NOW);
		// Read before this shipped: done on the job, never planned, nothing proposed.
		s.db
			.insert(mailMessage)
			.values({
				gmailId: 'old',
				threadId: 'old',
				kind: 'reply',
				fromEmail: 'pat@acme.com',
				subject: 'Earlier',
				date: NOW - 86_400_000,
				jobId: s.acme,
				state: 'done',
				createdAt: NOW,
			})
			.run();
		const cards = await s.cards();
		expect(cards.map((c) => c.mail.id)).toEqual([a]);
		expect(cards[0]).toMatchObject({ job: { id: s.acme }, done: [], ask: [] });
		// Not this job still works on it: the logged interaction comes off and it goes to Unmatched.
		expect((await s.send('POST', `/api/mail/${a}/not-this-job`)).status).toBe(200);
		expect(s.msg(a)).toMatchObject({ state: 'unmatched', jobId: null });
		expect(await s.cards()).toEqual([]);
		// Got it closes a logged-only card.
		const b = await s.arrive({});
		expect((await s.cards()).map((c) => c.mail.id)).toEqual([b]);
		expect((await s.send('POST', `/api/mail/${b}/got-it`)).status).toBe(200);
		expect(await s.cards()).toEqual([]);
	});

	it('an attached Unmatched email is read and planned on its new job', async () => {
		const s = await setup();
		const a = await s.arrive({
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
		});
		expect((await s.send('POST', `/api/mail/${a}/not-this-job`)).status).toBe(200);
		const initech = createJob(s.db, { company: 'Initech', title: 'Platform Lead' }, NOW).id;
		s.setTriaged({ nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' } });
		expect((await s.send('POST', `/api/mail/${a}/assign`, { jobId: initech })).status).toBe(200);
		expect(s.msg(a)?.state).toBe('pending');
		for (const j of s.background) await j();
		expect(s.msg(a)?.state).toBe('done');
		const [card] = await s.cards();
		expect(card).toMatchObject({ mail: { id: a }, job: { id: initech, company: 'Initech' } });
		// Pat isn't on Initech yet, so linking them is asked too.
		expect(card?.ask.map((p) => [p.kind, p.jobId])).toEqual([
			['contact', initech],
			['task', initech],
		]);
	});

	it('Not this job by mistake: attached back to the same job, the email gets its card again', async () => {
		const s = await setup();
		const a = await s.arrive({
			nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' },
		});
		expect((await s.send('POST', `/api/mail/${a}/not-this-job`)).status).toBe(200);
		expect(await s.cards()).toEqual([]);
		s.setTriaged({ nextStep: { title: 'Send the portfolio', evidence: 'Thanks for your time' } });
		expect((await s.send('POST', `/api/mail/${a}/assign`, { jobId: s.acme })).status).toBe(200);
		for (const j of s.background) await j();
		const [card] = await s.cards();
		expect(card).toMatchObject({ mail: { id: a }, job: { id: s.acme } });
		expect(card?.ask.map((p) => [p.kind, p.state])).toEqual([['task', 'open']]);
	});
});
