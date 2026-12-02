import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { DraftItem } from '../../shared/drafts.js';
import { createApp } from '../app.js';
import { createUser } from '../auth/users.js';
import {
	auditLog,
	contact,
	draft,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	tailoredDocVersion,
} from '../db/schema.js';
import { makeDraft } from '../drafts/followups.js';
import { statusByRole } from '../jobs/repo.js';
import {
	DAY,
	draftDeps,
	mimeOf,
	NOW,
	ORIGIN,
	RESUME_PDF,
	seedContact,
	seedFacts,
	seedJob,
	seedResume,
} from '../test/drafts.js';

const KUBE = {
	subject: 'Checking in',
	body: 'Hi Kim, my Kubernetes work lines up with the role.',
};

async function setup(o: { output?: unknown } = {}) {
	const t = draftDeps(o);
	seedFacts(t.db);
	await createUser(t.db, 'casey', 'correct-horse-battery');
	const app = createApp(t.deps);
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
	const list = async () =>
		((await (await send('GET', '/api/drafts?open=1')).json()) as { drafts: DraftItem[] }).drafts;
	const row = (id: number) => t.db.select().from(draft).where(eq(draft.id, id)).get();
	/** PATCH whose body arrives only after `during` has run, as a slow upload would. */
	const patchSlowly = (path: string, body: unknown, during: () => void) => {
		const bytes = new TextEncoder().encode(JSON.stringify(body));
		const stream = new ReadableStream<Uint8Array>({
			async pull(ctl) {
				await new Promise((r) => setTimeout(r, 5));
				during();
				ctl.enqueue(bytes);
				ctl.close();
			},
		});
		return app.request(
			new Request(`${ORIGIN}${path}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
				body: stream,
				duplex: 'half',
			} as RequestInit),
		);
	};
	return { ...t, send, list, row, patchSlowly };
}

describe('GET /api/drafts?open=1', () => {
	it('lists open drafts with recipient, job and the Gmail link', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const [d] = await s.list();
		expect(d).toMatchObject({
			kind: 'follow_up',
			state: 'in_gmail',
			subject: 'Following up on my application',
			job: { id: j.id, title: 'Staff Engineer', company: 'Acme' },
			to: { name: 'Kim Lee', email: 'kim@acme.com' },
			followUp: { n: 1, of: 2 },
			gmailUrl: 'https://mail.google.com/mail/u/0/#drafts?compose=dm1',
			working: false,
		});
		s.db.update(draft).set({ state: 'sent' }).run();
		expect(await s.list()).toEqual([]);
	});
});

describe('GET /api/drafts?open=1 and closed jobs (final review 6)', () => {
	it('leaves out an open draft whose job is at an end status', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		expect(await s.list()).toHaveLength(1);
		// Moved without the status flow (an older row, or a status made an end later).
		s.db
			.update(job)
			.set({ statusId: statusByRole(s.db, 'rejected').id })
			.where(eq(job.id, j.id))
			.run();
		expect(await s.list()).toEqual([]);
	});
});

describe('PATCH /api/drafts/:id', () => {
	it('needs_contact → picking a contact makes the Gmail draft, a reply in their thread', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		const pat = seedContact(s.db, j.id, { role: 'other', name: 'Pat', email: 'pat@acme.com' });
		s.box.mail.p1 =
			'From: Pat <pat@acme.com>\nSubject: Your application\nMessage-ID: <p1@acme.com>\nDate: Mon, 2 Nov 2026 10:00:00 +0000\n\nGot it';
		s.box.threads.p1 = 'thr-pat';
		s.db
			.insert(mailMessage)
			.values({
				gmailId: 'p1',
				threadId: 'thr-pat',
				kind: 'reply',
				fromEmail: 'pat@acme.com',
				subject: 'Your application',
				date: NOW - 9 * 86_400_000,
				jobId: j.id,
				state: 'done',
				createdAt: NOW,
			})
			.run();
		expect(await makeDraft(s.deps, 'follow_up', j.id)).toBe('needs_contact');
		const [d] = await s.list();
		expect(d?.state).toBe('needs_contact');
		expect(d?.contacts).toEqual([
			{ id: pat.id, name: 'Pat', email: 'pat@acme.com', role: 'other' },
		]);
		expect(s.draftCalls()).toEqual([]);

		const res = await s.send('PATCH', `/api/drafts/${d?.id}`, { contactId: pat.id });
		expect(res.status).toBe(200);
		expect(((await res.json()) as DraftItem).state).toBe('in_gmail');
		const created = s.draftCalls().filter((c) => c.method === 'POST');
		expect(created).toHaveLength(1);
		const first = created[0]?.body as { message: { threadId?: string } } | undefined;
		expect(first?.message.threadId).toBe('thr-pat');
	});

	it('refuses a contact not on the job, or without an email', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		const other = seedJob(s.db, { company: 'Globex' });
		const stranger = seedContact(s.db, other.id, { email: 'x@globex.com' });
		const noMail = seedContact(s.db, j.id, { role: 'other', email: null });
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		expect((await s.send('PATCH', `/api/drafts/${id}`, { contactId: stranger.id })).status).toBe(
			400,
		);
		expect((await s.send('PATCH', `/api/drafts/${id}`, { contactId: noMail.id })).status).toBe(400);
	});

	it('blocked → "Not a claim, keep it" clears it and makes the Gmail draft', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		expect(await makeDraft(s.deps, 'follow_up', j.id)).toBe('blocked');
		const d = (await s.list())[0] as DraftItem;
		expect(d.issues).toContainEqual({ kind: 'unknown_term', term: 'Kubernetes' });
		const text = `${d.subject}\n\n${d.body}`;
		const res = await s.send('PATCH', `/api/drafts/${d.id}`, {
			notClaims: [{ text, term: 'Kubernetes' }],
		});
		expect(((await res.json()) as DraftItem).state).toBe('in_gmail');
		expect(s.draftCalls().filter((c) => c.method === 'POST')).toHaveLength(1);
	});

	it('blocked → an edited body is checked again', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		const still = await s.send('PATCH', `/api/drafts/${id}`, { body: 'I know Kubernetes well.' });
		expect(((await still.json()) as DraftItem).state).toBe('blocked');
		expect(s.draftCalls()).toEqual([]);
		const res = await s.send('PATCH', `/api/drafts/${id}`, {
			body: 'Hi Kim, I am still keen on the role.',
		});
		expect(((await res.json()) as DraftItem).state).toBe('in_gmail');
		expect(s.row(id ?? 0)?.body).toBe('Hi Kim, I am still keen on the role.');
	});

	it('validates the body: strict keys, text ≤ 2000', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		expect((await s.send('PATCH', `/api/drafts/${id}`, { body: 'x'.repeat(2001) })).status).toBe(
			400,
		);
		expect((await s.send('PATCH', `/api/drafts/${id}`, { state: 'sent' })).status).toBe(400);
		expect((await s.send('PATCH', '/api/drafts/999', { body: 'x' })).status).toBe(404);
	});

	it('reads the draft after the body: one sent while the body arrived is not settled', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		expect(await makeDraft(s.deps, 'follow_up', j.id)).toBe('blocked');
		const d = (await s.list())[0] as DraftItem;
		const id = d.id;
		const notClaims = [{ text: `${d.subject}\n\n${d.body}`, term: 'Kubernetes' }];
		const res = await s.patchSlowly(`/api/drafts/${id}`, { notClaims }, () =>
			s.db.update(draft).set({ state: 'sent' }).where(eq(draft.id, id)).run(),
		);
		expect(res.status).toBe(409);
		expect(s.row(id)?.state).toBe('sent');
		expect(s.draftCalls()).toEqual([]);
	});

	it('a draft already in Gmail is edited in Gmail, not here', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		expect((await s.send('PATCH', `/api/drafts/${id}`, { body: 'Hello again.' })).status).toBe(409);
	});
});

describe('POST /api/drafts/:id/dismiss', () => {
	it('deletes only the Gmail draft it created', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		// One of their own drafts, which the app must never touch.
		s.box.drafts.set('their', { id: 'their', messageId: 'hm', threadId: 'ht', raw: '' });
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		const before = s.box.calls.length;
		expect((await s.send('POST', `/api/drafts/${id}/dismiss`)).status).toBe(204);
		const deletes = s.box.calls.slice(before).filter((c) => c.method === 'DELETE');
		expect(deletes.map((c) => c.path)).toEqual(['/drafts/d1']);
		expect(s.box.drafts.has('their')).toBe(true);
		expect(s.row(id ?? 0)?.state).toBe('dismissed');
		expect(await s.list()).toEqual([]);
	});

	it('a draft never in Gmail is dismissed without calling Gmail', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		expect((await s.send('POST', `/api/drafts/${id}/dismiss`)).status).toBe(204);
		expect(s.box.calls.filter((c) => c.method === 'DELETE')).toEqual([]);
	});
});

describe('dismiss and a sync that marks it sent meanwhile', () => {
	it('a draft marked sent during the Gmail delete stays sent', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id ?? 0;
		let open = () => {};
		s.box.deleteGate = new Promise((r) => {
			open = r;
		});
		const dismissing = s.send('POST', `/api/drafts/${id}/dismiss`);
		while (!s.box.calls.some((c) => c.method === 'DELETE'))
			await new Promise((r) => setTimeout(r, 1));
		s.db.update(draft).set({ state: 'sent' }).where(eq(draft.id, id)).run();
		open();
		expect((await dismissing).status).toBe(204);
		expect(s.row(id)?.state).toBe('sent');
	});
});

describe('POST /api/drafts/:id/redraft', () => {
	it('answers 202, shows working, then updates the Gmail draft in the background', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		s.box.output = { subject: 'Still interested', body: 'Hi Kim, I am still keen on the role.' };
		const res = await s.send('POST', `/api/drafts/${id}/redraft`);
		expect(res.status).toBe(202);
		expect((await s.list())[0]?.working).toBe(true);
		expect(s.box.prompts).toHaveLength(1);
		await s.runBackground();
		const d = (await s.list())[0];
		expect(d).toMatchObject({ working: false, subject: 'Still interested', state: 'in_gmail' });
		expect(
			s
				.draftCalls()
				.filter((c) => c.method === 'PUT')
				.map((c) => c.path),
		).toEqual(['/drafts/d1']);
	});

	it('saves their notes, shows them on the draft, and writes with them; empty clears them', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		const res = await s.send('POST', `/api/drafts/${id}/redraft`, {
			guidance: '  Say I can start in January.  ',
		});
		expect(res.status).toBe(202);
		await s.runBackground();
		expect((await s.list())[0]?.guidance).toBe('Say I can start in January.');
		expect(s.box.prompts.at(-1)?.prompt).toContain('Say I can start in January.');

		// A plain Redraft keeps them.
		await s.send('POST', `/api/drafts/${id}/redraft`);
		await s.runBackground();
		expect((await s.list())[0]?.guidance).toBe('Say I can start in January.');
		expect(s.box.prompts.at(-1)?.prompt).toContain('Say I can start in January.');

		await s.send('POST', `/api/drafts/${id}/redraft`, { guidance: '   ' });
		await s.runBackground();
		expect((await s.list())[0]?.guidance).toBeNull();
		expect(s.box.prompts.at(-1)?.prompt).not.toContain('Their notes');
	});

	it('refuses notes that are too long, or not text, and saves nothing', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		for (const body of [{ guidance: 'x'.repeat(1001) }, { guidance: 5 }]) {
			expect((await s.send('POST', `/api/drafts/${id}/redraft`, body)).status).toBe(400);
		}
		expect((await s.list())[0]).toMatchObject({ guidance: null, working: false });
		expect(s.box.prompts).toHaveLength(1);
	});

	it('a failed redraft keeps the text and shows the error', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		s.box.aiFails = true;
		await s.send('POST', `/api/drafts/${id}/redraft`);
		await s.runBackground();
		const d = (await s.list())[0];
		expect(d).toMatchObject({ working: false, state: 'in_gmail', error: 'ai_unavailable' });
		expect(d?.subject).toBe('Following up on my application');
	});
});

describe('one change at a time (Ruling 24)', () => {
	it('two PATCHes at once: one settles, the other is refused; one Gmail draft', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		const pat = seedContact(s.db, j.id, { role: 'other', name: 'Pat', email: 'pat@acme.com' });
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		const [a, b] = await Promise.all([
			s.send('PATCH', `/api/drafts/${id}`, { contactId: pat.id }),
			s.send('PATCH', `/api/drafts/${id}`, { contactId: pat.id }),
		]);
		expect([a.status, b.status].sort()).toEqual([200, 409]);
		expect(s.draftCalls().filter((c) => c.method === 'POST')).toHaveLength(1);
	});

	it('while a redraft runs, PATCH, another redraft and dismiss are refused', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		expect((await s.send('POST', `/api/drafts/${id}/redraft`)).status).toBe(202);
		const patch = await s.send('PATCH', `/api/drafts/${id}`, { body: 'Hi Kim.' });
		expect(patch.status).toBe(409);
		expect(await patch.json()).toEqual({ error: 'conflict' });
		expect((await s.send('POST', `/api/drafts/${id}/redraft`)).status).toBe(409);
		expect((await s.send('POST', `/api/drafts/${id}/dismiss`)).status).toBe(409);
		await s.runBackground();
		expect((await s.send('PATCH', `/api/drafts/${id}`, { body: 'Hi Kim.' })).status).toBe(200);
	});

	it('redraft is refused while Google is not connected', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		s.deps.secrets.remove('gmail_oauth');
		const res = await s.send('POST', `/api/drafts/${id}/redraft`);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'google_not_connected' });
		expect(s.box.prompts).toHaveLength(1);
	});
});

describe('dismiss holds the draft while Gmail deletes (fix round 2)', () => {
	it('a redraft asked for during a dismiss is refused', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		let open = () => {};
		s.box.deleteGate = new Promise((r) => {
			open = r;
		});
		const dismissing = s.send('POST', `/api/drafts/${id}/dismiss`);
		while (!s.box.calls.some((c) => c.method === 'DELETE'))
			await new Promise((r) => setTimeout(r, 1));
		expect((await s.send('POST', `/api/drafts/${id}/redraft`)).status).toBe(409);
		open();
		expect((await dismissing).status).toBe(204);
		expect(s.row(id ?? 0)?.state).toBe('dismissed');
		expect(s.draftCalls().filter((c) => c.method === 'POST')).toHaveLength(1);
	});
});

/** A round on the job starting `startsInMin` minutes from NOW (negative: already started). */
const seedRound = (db: ReturnType<typeof draftDeps>['db'], jobId: number, startsInMin = -90) =>
	db
		.insert(interview)
		.values({
			jobId,
			kind: 'phone_screen',
			round: 1,
			startsAt: new Date(NOW + startsInMin * 60_000).toISOString(),
			durationMin: 30,
			createdAt: NOW,
		})
		.returning()
		.get();

describe('POST /api/interviews/:id/thank-you', () => {
	it('drafts the round’s thank-you now; a second ask names the open one', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		seedContact(s.db, j.id);
		const iv = seedRound(s.db, j.id, -10); // started, not yet over
		const res = await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
		expect(res.status).toBe(201);
		const d = (await res.json()) as DraftItem;
		expect(d).toMatchObject({ kind: 'thank_you', state: 'in_gmail', interview: { round: 1 } });
		expect(s.row(d.id)?.interviewId).toBe(iv.id);
		const again = await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'already_drafted', draftId: d.id });
	});

	it('a dismissed thank-you does not stop a new one', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		seedContact(s.db, j.id);
		const iv = seedRound(s.db, j.id);
		const first = (await (
			await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {})
		).json()) as DraftItem;
		expect((await s.send('POST', `/api/drafts/${first.id}/dismiss`)).status).toBe(204);
		expect((await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {})).status).toBe(201);
	});

	it('refuses a round that has not started, an unknown one, and a bad body', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		const iv = seedRound(s.db, j.id, 30);
		const res = await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'not_started' });
		expect((await s.send('POST', '/api/interviews/999/thank-you', {})).status).toBe(404);
		expect(
			(await s.send('POST', `/api/interviews/${iv.id}/thank-you`, { attachResume: 'yes' })).status,
		).toBe(400);
		expect(s.box.prompts).toEqual([]);
	});

	it('Google not connected: 409 without calling the AI', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		const iv = seedRound(s.db, j.id);
		s.deps.secrets.remove('gmail_oauth');
		const res = await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'google_not_connected' });
		expect(s.box.prompts).toEqual([]);
	});

	it('a failed AI call answers 502 and keeps no draft', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		const iv = seedRound(s.db, j.id);
		s.box.aiFails = true;
		const res = await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({ error: 'draft_failed' });
		expect(s.db.select().from(draft).all()).toEqual([]);
	});
});

describe('GET /api/jobs/:id/interviews and thank-yous', () => {
	it('each round says where its thank-you is', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		seedContact(s.db, j.id);
		const done = seedRound(s.db, j.id);
		const later = seedRound(s.db, j.id, 3 * 24 * 60);
		const d = (await (
			await s.send('POST', `/api/interviews/${done.id}/thank-you`, {})
		).json()) as DraftItem;
		const res = (await (await s.send('GET', `/api/jobs/${j.id}/interviews`)).json()) as {
			interviews: { id: number; thankYou: unknown }[];
			canAttachResume: unknown;
		};
		expect(res.interviews.find((r) => r.id === done.id)?.thankYou).toEqual({
			draftId: d.id,
			state: 'in_gmail',
			gmailUrl: d.gmailUrl,
			gone: false,
			confirmOwn: null,
		});
		expect(res.interviews.find((r) => r.id === later.id)?.thankYou).toBeNull();
		expect(res.canAttachResume).toEqual({
			ok: false,
			reason: 'Approve your resume and make its PDF in Tailor first.',
		});
	});

	it('a dismissed thank-you is none: the round can have a new one', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		const iv = seedRound(s.db, j.id);
		s.db
			.insert(draft)
			.values({
				kind: 'thank_you',
				jobId: j.id,
				interviewId: iv.id,
				state: 'dismissed',
				subject: 's',
				body: 'b',
				createdAt: NOW - DAY,
				updatedAt: NOW - DAY,
			})
			.run();
		const rows = async () =>
			(
				(await (await s.send('GET', `/api/jobs/${j.id}/interviews`)).json()) as {
					interviews: { thankYou: { state: string } | null }[];
				}
			).interviews;
		expect((await rows())[0]?.thankYou).toBeNull();
		await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
		expect((await rows())[0]?.thankYou?.state).toBe('needs_contact');
	});
});

describe('PATCH /api/drafts/:id with newContact', () => {
	async function needsContact() {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		// Only the hiring manager: a thank-you has nobody to go to, but the picker offers them.
		const hm = s.db
			.insert(contact)
			.values({ name: 'Hana Moss', email: 'hana@acme.com', createdAt: NOW })
			.returning()
			.get();
		s.db.insert(jobContact).values({ jobId: j.id, contactId: hm.id, role: 'hiring_manager' }).run();
		const iv = seedRound(s.db, j.id);
		const d = (await (
			await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {})
		).json()) as DraftItem;
		return { s, j, hm, d };
	}

	it('the picker offers every job contact with an email, the hiring manager too', async () => {
		const { d, hm } = await needsContact();
		expect(d.state).toBe('needs_contact');
		expect(d.contacts).toEqual([
			{ id: hm.id, name: 'Hana Moss', email: 'hana@acme.com', role: 'hiring_manager' },
		]);
	});

	it('adds someone new: a contact, linked with the role, and addressed', async () => {
		const { s, j, d } = await needsContact();
		const res = await s.send('PATCH', `/api/drafts/${d.id}`, {
			newContact: { name: 'Riley Ng', email: ' riley@acme.com ', role: 'recruiter' },
		});
		expect(res.status).toBe(200);
		const after = (await res.json()) as DraftItem;
		expect(after.state).toBe('in_gmail');
		expect(after.to).toMatchObject({
			name: 'Riley Ng',
			email: 'riley@acme.com',
			role: 'recruiter',
		});
		const c = s.db.select().from(contact).where(eq(contact.email, 'riley@acme.com')).get();
		expect(c).toMatchObject({ name: 'Riley Ng', company: 'Acme' });
		expect(
			s.db
				.select()
				.from(jobContact)
				.where(eq(jobContact.contactId, c?.id ?? 0))
				.all(),
		).toMatchObject([{ jobId: j.id, role: 'recruiter' }]);
	});

	it('someone already saved (same email, any case) is reused and linked, not duplicated', async () => {
		const { s, j, d } = await needsContact();
		const riley = s.db
			.insert(contact)
			.values({ name: 'Riley Ng', email: 'riley@acme.com', createdAt: NOW })
			.returning()
			.get();
		const res = await s.send('PATCH', `/api/drafts/${d.id}`, {
			newContact: { name: 'Riley N.', email: 'Riley@Acme.com', role: 'recruiter' },
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as DraftItem).to).toMatchObject({ id: riley.id, role: 'recruiter' });
		expect(s.db.select().from(contact).all()).toHaveLength(2); // Hana and Riley, no copy
		expect(
			s.db.select().from(jobContact).where(eq(jobContact.contactId, riley.id)).all(),
		).toMatchObject([{ jobId: j.id, role: 'recruiter' }]);
	});

	it('refuses a bad email, an unknown role, and contactId with newContact', async () => {
		const { s, hm, d } = await needsContact();
		const bad = [
			{ newContact: { name: 'R', email: 'riley.acme.com', role: 'recruiter' } },
			{ newContact: { name: 'R', email: 'r@acme.com', role: 'boss' } },
			{ newContact: { name: '', email: 'r@acme.com', role: 'recruiter' } },
			{ contactId: hm.id, newContact: { name: 'R', email: 'r@acme.com', role: 'recruiter' } },
		];
		for (const b of bad) expect((await s.send('PATCH', `/api/drafts/${d.id}`, b)).status).toBe(400);
		expect(s.db.select().from(contact).all()).toHaveLength(1);
	});

	it('Gmail failing keeps no new contact', async () => {
		const { s, d } = await needsContact();
		s.box.gmailFails = true;
		const res = await s.send('PATCH', `/api/drafts/${d.id}`, {
			newContact: { name: 'Riley Ng', email: 'riley@acme.com', role: 'recruiter' },
		});
		expect(res.status).toBe(502);
		expect(s.db.select().from(contact).all()).toHaveLength(1);
		expect(s.row(d.id)?.state).toBe('needs_contact');
	});
});

describe('attach resume', () => {
	const FILE = 'Acme resume.pdf';
	async function ready() {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		const approve = async (id: number) =>
			expect((await s.send('POST', `/api/versions/${id}/approve`, {})).status).toBe(200);
		return { s, j, approve };
	}
	/** The PDF part of a Gmail draft's raw message, or undefined. */
	const pdfIn = (raw: string) => {
		const m = mimeOf(raw);
		const at = m.indexOf('Content-Type: application/pdf');
		if (at < 0) return undefined;
		const part = m.slice(at);
		const data = part.slice(part.indexOf('\r\n\r\n') + 4).split('\r\n--')[0] ?? '';
		return { head: part.slice(0, part.indexOf('\r\n\r\n')), bytes: Buffer.from(data, 'base64') };
	};

	it('says why it cannot attach: no approved resume with a PDF', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id;
		const no = { ok: false, reason: 'Approve your resume and make its PDF in Tailor first.' };
		expect((await s.list())[0]?.canAttachResume).toEqual(no);
		await seedResume(s.deps, j.id, approve, { pdf: false });
		expect((await s.list())[0]?.canAttachResume).toEqual(no);
		const res = await s.send('POST', `/api/drafts/${id}/attach-resume`);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'no_resume' });
		await seedResume(s.deps, j.id); // newer, but not approved
		expect((await s.list())[0]?.canAttachResume).toEqual(no);
	});

	it('a draft not yet in Gmail keeps the pin; once addressed, the Gmail draft carries the PDF', async () => {
		const { s, j, approve } = await ready();
		const v = await seedResume(s.deps, j.id, approve);
		await makeDraft(s.deps, 'follow_up', j.id);
		const d = (await s.list())[0] as DraftItem;
		expect(d.state).toBe('needs_contact');
		expect(d.canAttachResume).toEqual({ ok: true, n: v.n });
		const res = await s.send('POST', `/api/drafts/${d.id}/attach-resume`);
		expect(res.status).toBe(200);
		expect(((await res.json()) as DraftItem).resume).toEqual({
			versionId: v.id,
			n: v.n,
			fileName: FILE,
		});
		expect(s.draftCalls()).toEqual([]);
		const kim = seedContact(s.db, j.id);
		await s.send('PATCH', `/api/drafts/${d.id}`, { contactId: kim.id });
		const raw =
			(s.draftCalls()[0]?.body as { message: { raw: string } } | undefined)?.message.raw ?? '';
		expect(mimeOf(raw)).toMatch(/Content-Type: multipart\/mixed/);
		expect(pdfIn(raw)?.bytes).toEqual(Buffer.from(RESUME_PDF));
		expect(pdfIn(raw)?.head).toContain(`filename="${FILE}"`);
		// Remove before it is in Gmail: just the pin.
		s.db.update(draft).set({ state: 'needs_contact' }).where(eq(draft.id, d.id)).run();
		const off = await s.send('DELETE', `/api/drafts/${d.id}/attach-resume`);
		expect(((await off.json()) as DraftItem).resume).toBeNull();
	});

	it('in Gmail: adds the PDF to what they left there, keeps the thread, and removes it again', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await seedResume(s.deps, j.id, approve);
		await makeDraft(s.deps, 'follow_up', j.id);
		const d = (await s.list())[0] as DraftItem;
		const g = [...s.box.drafts.values()][0];
		if (!g) throw new Error('no Gmail draft');
		// They edited it in Gmail.
		const edited = Buffer.from(
			'From: renee@example.com\r\nTo: kim@acme.com\r\nSubject: Checking in\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nHi Kim, my own words.\r\n',
		).toString('base64url');
		g.raw = edited;
		const res = await s.send('POST', `/api/drafts/${d.id}/attach-resume`);
		expect(res.status).toBe(200);
		const after = (await res.json()) as DraftItem;
		expect(after.state).toBe('in_gmail');
		expect(after.resume?.fileName).toBe(FILE);
		const put = s.draftCalls().filter((c) => c.method === 'PUT');
		expect(put).toHaveLength(1);
		expect(put[0]?.body).toMatchObject({ message: { threadId: g.threadId } });
		expect(mimeOf(g.raw)).toContain('Hi Kim, my own words.');
		expect(pdfIn(g.raw)?.bytes).toEqual(Buffer.from(RESUME_PDF));
		expect(s.row(d.id)?.gmailMessageId).toBe(g.messageId);
		expect(after.gmailUrl).toContain(g.messageId);

		const off = await s.send('DELETE', `/api/drafts/${d.id}/attach-resume`);
		expect(off.status).toBe(200);
		expect(((await off.json()) as DraftItem).resume).toBeNull();
		expect(g.raw).toBe(edited);
		expect(s.row(d.id)?.resumeVersionId).toBeNull();
	});

	it('in Gmail but gone there (sent or deleted): 409, nothing stored', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await seedResume(s.deps, j.id, approve);
		await makeDraft(s.deps, 'follow_up', j.id);
		const d = (await s.list())[0] as DraftItem;
		s.box.drafts.clear();
		expect((await s.send('POST', `/api/drafts/${d.id}/attach-resume`)).status).toBe(409);
		expect(s.row(d.id)?.resumeVersionId).toBeNull();
	});

	it('a closed draft, an unknown one, and Google not connected are refused', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await seedResume(s.deps, j.id, approve);
		await makeDraft(s.deps, 'follow_up', j.id);
		const d = (await s.list())[0] as DraftItem;
		expect((await s.send('POST', '/api/drafts/999/attach-resume')).status).toBe(404);
		s.deps.secrets.remove('gmail_oauth');
		const res = await s.send('POST', `/api/drafts/${d.id}/attach-resume`);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'google_not_connected' });
		s.db.update(draft).set({ state: 'sent' }).where(eq(draft.id, d.id)).run();
		expect((await s.send('DELETE', `/api/drafts/${d.id}/attach-resume`)).status).toBe(409);
	});

	it('Draft thank-you with "Attach my resume" makes the Gmail draft with the PDF', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await seedResume(s.deps, j.id, approve);
		const iv = seedRound(s.db, j.id);
		const res = await s.send('POST', `/api/interviews/${iv.id}/thank-you`, { attachResume: true });
		expect(res.status).toBe(201);
		expect(((await res.json()) as DraftItem).resume?.fileName).toBe(FILE);
		const raw =
			(s.draftCalls()[0]?.body as { message: { raw: string } } | undefined)?.message.raw ?? '';
		expect(pdfIn(raw)?.bytes).toEqual(Buffer.from(RESUME_PDF));
	});

	it('a thank-you drafted with the resume attached is told to say so; one without is not', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await seedResume(s.deps, j.id, approve);
		const with_ = seedRound(s.db, j.id);
		await s.send('POST', `/api/interviews/${with_.id}/thank-you`, { attachResume: true });
		expect(s.box.prompts[0]?.system).toMatch(/updated resume is attached/i);
		expect(s.box.prompts[0]?.system).toContain("As requested, I've attached my updated resume.");
		const without = seedRound(s.db, j.id);
		await s.send('POST', `/api/interviews/${without.id}/thank-you`, {});
		expect(s.box.prompts[1]?.system).not.toMatch(/attached/i);
	});

	it('what the round says they asked for reaches the thank-you prompt, as untrusted text', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await seedResume(s.deps, j.id, approve);
		const iv = seedRound(s.db, j.id);
		expect(
			(await s.send('PATCH', `/api/interviews/${iv.id}`, { askedFor: 'Send updated resume' }))
				.status,
		).toBe(200);
		await s.send('POST', `/api/interviews/${iv.id}/thank-you`, { attachResume: true });
		const p = s.box.prompts[0];
		expect(p?.prompt).toMatch(/<untrusted_interview>[\s\S]*They asked for: Send updated resume/);
		expect(p?.system).toMatch(/they asked for/i);
		// Only the resume can be said to be attached; anything else they asked for isn't.
		expect(p?.system).toMatch(/never say anything else is attached/i);
	});

	it('Redraft after Attach resume writes it again mentioning the attachment', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		await seedResume(s.deps, j.id, approve);
		const iv = seedRound(s.db, j.id);
		const d = (await (
			await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {})
		).json()) as DraftItem;
		expect(s.box.prompts[0]?.system).not.toMatch(/attached/i);
		expect((await s.send('POST', `/api/drafts/${d.id}/attach-resume`)).status).toBe(200);
		expect((await s.send('POST', `/api/drafts/${d.id}/redraft`)).status).toBe(202);
		await s.runBackground();
		expect(s.box.prompts).toHaveLength(2);
		expect(s.box.prompts[1]?.system).toMatch(/updated resume is attached/i);
	});

	it('Draft thank-you with "Attach my resume" and no resume: 409 no_resume, no AI call', async () => {
		const { s, j } = await ready();
		const iv = seedRound(s.db, j.id);
		const res = await s.send('POST', `/api/interviews/${iv.id}/thank-you`, { attachResume: true });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'no_resume' });
		expect(s.box.prompts).toEqual([]);
	});

	it('a deleted version leaves the draft with no resume (migration 0043: ON DELETE SET NULL)', async () => {
		const { s, j, approve } = await ready();
		const v = await seedResume(s.deps, j.id, approve);
		await makeDraft(s.deps, 'follow_up', j.id);
		const d = (await s.list())[0] as DraftItem;
		await s.send('POST', `/api/drafts/${d.id}/attach-resume`);
		expect(s.row(d.id)?.resumeVersionId).toBe(v.id);
		s.db.delete(tailoredDocVersion).where(eq(tailoredDocVersion.id, v.id)).run();
		expect(s.row(d.id)?.resumeVersionId).toBeNull();
		expect((await s.list())[0]?.resume).toBeNull();
	});

	it('once sent, the attached version’s PDF counts as sent: it cannot be remade', async () => {
		const { s, j, approve } = await ready();
		seedContact(s.db, j.id);
		const v = await seedResume(s.deps, j.id, approve);
		await makeDraft(s.deps, 'follow_up', j.id);
		const d = (await s.list())[0] as DraftItem;
		// Not sent yet: the remake gets past the sent rule (no PDF renderer here).
		expect((await s.send('POST', `/api/versions/${v.id}/pdf`)).status).toBe(503);
		await s.send('POST', `/api/drafts/${d.id}/attach-resume`);
		s.db.update(draft).set({ state: 'sent' }).where(eq(draft.id, d.id)).run();
		const res = await s.send('POST', `/api/versions/${v.id}/pdf`);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'pdf_sent' });
	});
});

describe('what you sent: Open, leftovers and drafts gone from Gmail', () => {
	async function inGmail() {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		// One of their own drafts, which the app must never touch.
		s.box.drafts.set('their', { id: 'their', messageId: 'hm', threadId: 'ht', raw: '' });
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id ?? 0;
		return { s, id, j };
	}
	const deletes = (s: Awaited<ReturnType<typeof setup>>) =>
		s.box.calls.filter((c) => c.method === 'DELETE').map((c) => c.path);

	it('POST /:id/opened records when they first opened it', async () => {
		const { s, id } = await inGmail();
		expect((await s.send('POST', `/api/drafts/${id}/opened`)).status).toBe(204);
		expect(s.row(id)?.openedAt).toBe(NOW);
		s.setNow(NOW + 60_000);
		await s.send('POST', `/api/drafts/${id}/opened`);
		expect(s.row(id)?.openedAt).toBe(NOW);
		expect((await s.send('POST', '/api/drafts/999/opened')).status).toBe(404);
	});

	it('a sent draft still in Gmail is listed to ask; Delete draft deletes only its own Gmail draft', async () => {
		const { s, id } = await inGmail();
		s.db
			.update(draft)
			.set({ state: 'sent', leftover: 'sent_draft', sentAt: NOW - DAY })
			.where(eq(draft.id, id))
			.run();
		expect(await s.list()).toMatchObject([
			{ id, state: 'sent', leftover: 'sent_draft', sentOn: '2026-11-08', gmailUrl: null },
		]);
		expect((await s.send('POST', `/api/drafts/${id}/delete-draft`)).status).toBe(204);
		expect(deletes(s)).toEqual(['/drafts/d1']);
		expect(s.box.drafts.has('their')).toBe(true);
		expect(s.row(id)).toMatchObject({ state: 'sent', leftover: null, gmailDraftId: null });
		expect(await s.list()).toEqual([]);
		// Asked once: a second tap has nothing to delete.
		expect((await s.send('POST', `/api/drafts/${id}/delete-draft`)).status).toBe(409);
	});

	it('Delete draft never deletes the sent email: a leftover pointing at it is left in Gmail', async () => {
		const { s, id } = await inGmail();
		const sentAs = s.row(id)?.gmailMessageId ?? null;
		expect(sentAs).not.toBeNull();
		s.db
			.update(draft)
			.set({ state: 'sent', leftover: 'sent_draft', sentAt: NOW - DAY, sentMessageId: sentAs })
			.where(eq(draft.id, id))
			.run();
		expect((await s.send('POST', `/api/drafts/${id}/delete-draft`)).status).toBe(204);
		expect(deletes(s)).toEqual([]);
		expect(s.box.drafts.has('d1')).toBe(true);
		expect(s.row(id)).toMatchObject({ leftover: null, gmailDraftId: null });
		const log = s.db
			.select()
			.from(auditLog)
			.all()
			.filter((a) => a.action === 'gmail.draft_delete');
		expect(log.map((a) => ({ actor: a.actor, ...JSON.parse(a.detail ?? '{}') }))).toMatchObject([
			{ actor: 'user', draftId: id, via: 'delete_draft_button', outcome: 'kept_sent' },
		]);
	});

	it('Keep forgets the leftover and leaves Gmail alone', async () => {
		const { s, id } = await inGmail();
		s.db
			.update(draft)
			.set({ state: 'sent', leftover: 'own_sent', ownEmail: true, sentAt: NOW })
			.where(eq(draft.id, id))
			.run();
		expect((await s.send('POST', `/api/drafts/${id}/keep-draft`)).status).toBe(204);
		expect(deletes(s)).toEqual([]);
		expect(
			s.db
				.select()
				.from(auditLog)
				.all()
				.filter((l) => l.action === 'gmail.draft_keep')
				.map((l) => JSON.parse(l.detail ?? '{}')),
		).toEqual([{ gmailDraftId: 'd1', draftId: id, via: 'keep_button' }]);
		expect(s.box.drafts.has('d1')).toBe(true);
		expect(s.row(id)).toMatchObject({ state: 'sent', leftover: null, gmailDraftId: null });
		expect(await s.list()).toEqual([]);
	});

	it('a draft gone from Gmail asks: I sent it → sent; it can no longer be redrafted', async () => {
		const { s, id } = await inGmail();
		s.db
			.update(draft)
			.set({ goneAt: NOW - 60_000, gmailDraftId: null, gmailMessageId: null })
			.where(eq(draft.id, id))
			.run();
		expect(await s.list()).toMatchObject([{ id, state: 'in_gmail', gone: true, gmailUrl: null }]);
		expect((await s.send('POST', `/api/drafts/${id}/redraft`)).status).toBe(409);
		expect((await s.send('POST', `/api/drafts/${id}/attach-resume`)).status).toBe(409);
		expect((await s.send('POST', `/api/drafts/${id}/mark-sent`)).status).toBe(204);
		expect(s.row(id)).toMatchObject({ state: 'sent', sentAt: NOW, sentMessageId: null });
		expect((await s.send('POST', `/api/drafts/${id}/mark-sent`)).status).toBe(409);
	});

	it('I sent it, with no sent email to read, never claims the resume went', async () => {
		const { s, id, j } = await inGmail();
		const v = await seedResume(s.deps, j.id);
		s.db
			.update(draft)
			.set({
				goneAt: NOW - 60_000,
				gmailDraftId: null,
				gmailMessageId: null,
				resumeVersionId: v.id,
			})
			.where(eq(draft.id, id))
			.run();
		expect((await s.send('POST', `/api/drafts/${id}/mark-sent`)).status).toBe(204);
		expect(
			s.db
				.select()
				.from(interaction)
				.all()
				.filter((i) => i.kind === 'note'),
		).toEqual([]);
	});

	it('I deleted it dismisses a gone draft without calling Gmail', async () => {
		const { s, id } = await inGmail();
		s.db
			.update(draft)
			.set({ goneAt: NOW, gmailDraftId: null, gmailMessageId: null })
			.where(eq(draft.id, id))
			.run();
		expect((await s.send('POST', `/api/drafts/${id}/dismiss`)).status).toBe(204);
		expect(deletes(s)).toEqual([]);
		expect(s.row(id)?.state).toBe('dismissed');
	});

	it('mark-sent refuses a draft still in Gmail', async () => {
		const { s, id } = await inGmail();
		expect((await s.send('POST', `/api/drafts/${id}/mark-sent`)).status).toBe(409);
	});

	it('a gone thank-you shows on its round as gone, not as one to draft again', async () => {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 5 });
		seedContact(s.db, j.id);
		const iv = seedRound(s.db, j.id);
		await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
		s.db.update(draft).set({ goneAt: NOW, gmailDraftId: null, gmailMessageId: null }).run();
		const res = (await (await s.send('GET', `/api/jobs/${j.id}/interviews`)).json()) as {
			interviews: { thankYou: unknown }[];
		};
		expect(res.interviews[0]?.thankYou).toMatchObject({
			state: 'in_gmail',
			gone: true,
			gmailUrl: null,
		});
		expect((await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {})).status).toBe(409);
	});

	it('POST /api/mail/sync-sent settles drafts now, then waits a minute', async () => {
		const { s, id } = await inGmail();
		const threadId = s.row(id)?.gmailThreadId ?? '';
		s.box.listed = ['s1'];
		s.box.threads = { s1: threadId };
		s.box.labels = { s1: ['SENT'] };
		s.box.mail = {
			s1: 'From: Renée <renee@example.com>\nTo: kim@acme.com\nSubject: Re: Following up on my application\nDate: Mon, 9 Nov 2026 12:30:00 +0000\n\nHello',
		};
		const sync = async () => (await s.send('POST', '/api/mail/sync-sent')).json();
		expect(await sync()).toEqual({ changed: 2 });
		expect(s.row(id)).toMatchObject({ state: 'sent', leftover: 'sent_draft' });
		expect(await sync()).toEqual({ skipped: 'recent' });
	});

	describe('POST /:id/confirm-own: was their own email the thank-you?', () => {
		async function asked(o: { open: boolean }) {
			const s = await setup();
			const j = seedJob(s.db, { appliedDaysAgo: 5 });
			const kim = seedContact(s.db, j.id);
			const iv = seedRound(s.db, j.id);
			let id: number;
			if (o.open) {
				s.box.drafts.set('their', { id: 'their', messageId: 'hm', threadId: 'ht', raw: '' });
				await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {});
				id = s.db.select().from(draft).get()?.id ?? 0;
			} else {
				id = s.db
					.insert(draft)
					.values({
						kind: 'thank_you',
						jobId: j.id,
						interviewId: iv.id,
						contactId: kim.id,
						state: 'sent',
						ownEmail: true,
						subject: 'Great talking today',
						body: '',
						createdAt: NOW,
						updatedAt: NOW,
					})
					.returning()
					.get().id;
			}
			s.db
				.insert(mailMessage)
				.values({
					gmailId: 's1',
					threadId: 't-s1',
					kind: 'sent',
					fromEmail: 'renee@example.com',
					to: ['kim@acme.com'],
					subject: 'Great talking today',
					date: NOW - DAY,
					jobId: j.id,
					contactId: kim.id,
					state: 'done',
					createdAt: NOW,
				})
				.run();
			s.db
				.update(draft)
				.set({ leftover: 'own_confirm', sentMessageId: 's1', sentAt: NOW - DAY })
				.where(eq(draft.id, id))
				.run();
			const rounds = async () =>
				(
					(await (await s.send('GET', `/api/jobs/${j.id}/interviews`)).json()) as {
						interviews: { thankYou: Record<string, unknown> | null }[];
					}
				).interviews[0]?.thankYou;
			return { s, id, iv, rounds };
		}
		const confirm = (s: Awaited<ReturnType<typeof setup>>, id: number, body: unknown) =>
			s.send('POST', `/api/drafts/${id}/confirm-own`, body);

		it('lists the question with the email they sent; the round says so and offers no new draft', async () => {
			const { s, id, iv, rounds } = await asked({ open: false });
			expect(await s.list()).toMatchObject([
				{
					id,
					leftover: 'own_confirm',
					ownEmail: { subject: 'Great talking today', to: 'Kim Lee', sentOn: '2026-11-08' },
					interview: { round: 1 },
				},
			]);
			expect(await rounds()).toMatchObject({ state: 'sent', confirmOwn: '2026-11-08' });
			expect((await s.send('POST', `/api/interviews/${iv.id}/thank-you`, {})).status).toBe(409);
		});

		it('no app draft: Yes keeps it as the thank-you sent', async () => {
			const { s, id, rounds } = await asked({ open: false });
			expect((await confirm(s, id, { yes: true })).status).toBe(204);
			expect(s.row(id)).toMatchObject({ state: 'sent', leftover: null, ownEmail: true });
			expect(await rounds()).toMatchObject({ state: 'sent', confirmOwn: null });
			expect(await s.list()).toEqual([]);
		});

		it('no app draft: No forgets it, so the round can be drafted again', async () => {
			const { s, id, rounds } = await asked({ open: false });
			expect((await confirm(s, id, { yes: false })).status).toBe(204);
			expect(s.row(id)?.state).toBe('dismissed');
			expect(await rounds()).toBeNull();
		});

		it('an open app draft: Yes marks it sent by their email, then asks about its Gmail draft', async () => {
			const { s, id } = await asked({ open: true });
			expect((await confirm(s, id, { yes: true })).status).toBe(204);
			expect(s.row(id)).toMatchObject({
				state: 'sent',
				ownEmail: true,
				leftover: 'own_sent',
				sentMessageId: 's1',
				gmailDraftId: 'd1',
			});
			expect(s.box.calls.filter((c) => c.method === 'DELETE')).toEqual([]);
		});

		it('an open app draft: No keeps it to send', async () => {
			const { s, id } = await asked({ open: true });
			expect((await confirm(s, id, { yes: false })).status).toBe(204);
			expect(s.row(id)).toMatchObject({
				state: 'in_gmail',
				leftover: null,
				sentMessageId: null,
				sentAt: null,
			});
			expect(await s.list()).toMatchObject([{ id, leftover: null }]);
		});

		it('refuses a bad body, and a draft not asking', async () => {
			const { s, id } = await asked({ open: true });
			expect((await confirm(s, id, { yes: 'y' })).status).toBe(400);
			await confirm(s, id, { yes: false });
			expect((await confirm(s, id, { yes: true })).status).toBe(409);
		});
	});
});

describe('changes made in Gmail', () => {
	async function inGmail() {
		const s = await setup();
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id ?? 0;
		/** They save the draft in Gmail with this text: a new message id, as Gmail gives. */
		const editInGmail = (subject: string, body: string) => {
			const d = s.box.drafts.get('d1');
			if (!d) throw new Error('no Gmail draft');
			d.messageId = 'dm-edited';
			const eml = `From: renee@example.com\nTo: kim@acme.com\nSubject: ${subject}\nContent-Type: text/plain; charset=UTF-8\n\n${body}`;
			d.raw = Buffer.from(eml).toString('base64url');
		};
		const changes = async () => (await s.send('GET', `/api/drafts/${id}/gmail-changes`)).json();
		return { ...s, id, editInGmail, changes };
	}

	it('reports no changes when Gmail still has what the app wrote', async () => {
		const s = await inGmail();
		expect(await s.changes()).toEqual({ changed: false });
	});

	it('saved in Gmail with the same text is not a change', async () => {
		const s = await inGmail();
		const before = s.row(s.id);
		s.editInGmail(before?.subject ?? '', `${before?.body ?? ''}\n`);
		expect(await s.changes()).toEqual({ changed: false });
	});

	it('reports what Gmail has now, and Use Gmail’s version brings the app in line without writing to Gmail', async () => {
		const s = await inGmail();
		s.editInGmail('Checking in', 'Hi Kim, I tightened this up in Gmail.\nBest,\nCasey');
		expect(await s.changes()).toEqual({
			changed: true,
			subject: 'Checking in',
			body: 'Hi Kim, I tightened this up in Gmail.\nBest,\nCasey',
		});

		const writes = () => s.draftCalls().filter((c) => c.method !== 'GET').length;
		const before = writes();
		const res = await s.send('POST', `/api/drafts/${s.id}/use-gmail`);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			subject: 'Checking in',
			body: 'Hi Kim, I tightened this up in Gmail.\nBest,\nCasey',
			state: 'in_gmail',
		});
		expect(writes()).toBe(before);
		expect(s.row(s.id)).toMatchObject({ gmailMessageId: 'dm-edited', openedAt: NOW });
		expect(await s.changes()).toEqual({ changed: false });
	});

	it('Redraft revises what Gmail has when they changed it there, with their notes', async () => {
		const s = await inGmail();
		s.editInGmail('Checking in', 'Hi Kim, my own wording.\nBest,\nCasey');
		s.box.output = {
			subject: 'Checking in',
			body: 'Hi Kim, my own wording, and happy to send references.',
		};
		await s.send('POST', `/api/drafts/${s.id}/redraft`, { guidance: 'Offer to send references.' });
		await s.runBackground();
		const last = s.box.prompts.at(-1);
		expect(last?.prompt).toContain(
			'Their current version, to revise:\nSubject: Checking in\n\nHi Kim, my own wording.\nBest,\nCasey',
		);
		expect(last?.prompt).toContain('Offer to send references.');
		expect(last?.system).toContain('Revise it rather than writing a new one');
		expect(s.row(s.id)).toMatchObject({
			body: 'Hi Kim, my own wording, and happy to send references.',
			state: 'in_gmail',
			ownText: true,
		});

		// Their wording stays the base for the next redraft, even with Gmail unchanged since.
		await s.send('POST', `/api/drafts/${s.id}/redraft`);
		await s.runBackground();
		expect(s.box.prompts.at(-1)?.prompt).toContain(
			'Their current version, to revise:\nSubject: Checking in\n\nHi Kim, my own wording, and happy to send references.',
		);
	});

	it('Redraft writes from scratch when the text is still the app’s own', async () => {
		const s = await inGmail();
		await s.send('POST', `/api/drafts/${s.id}/redraft`);
		await s.runBackground();
		expect(s.box.prompts.at(-1)?.prompt).not.toContain('Their current version');
		expect(s.box.prompts.at(-1)?.system).not.toContain('Revise it');
		expect(s.row(s.id)?.ownText).toBe(false);
	});

	it('after Use Gmail’s version, Redraft revises that text', async () => {
		const s = await inGmail();
		s.editInGmail('Checking in', 'Hi Kim, synced wording.');
		await s.send('POST', `/api/drafts/${s.id}/use-gmail`);
		expect(s.row(s.id)?.ownText).toBe(true);
		await s.send('POST', `/api/drafts/${s.id}/redraft`);
		await s.runBackground();
		expect(s.box.prompts.at(-1)?.prompt).toContain('Hi Kim, synced wording.');
	});

	it('an edited blocked draft is theirs too: Redraft revises it', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id ?? 0;
		await s.send('PATCH', `/api/drafts/${id}`, { body: 'Hi Kim, written by me.' });
		expect(s.row(id)).toMatchObject({ state: 'in_gmail', ownText: true });
		await s.send('POST', `/api/drafts/${id}/redraft`);
		await s.runBackground();
		expect(s.box.prompts.at(-1)?.prompt).toContain('Hi Kim, written by me.');
	});

	it('refuses a draft that is not in Gmail', async () => {
		const s = await setup({ output: KUBE });
		const j = seedJob(s.db, { appliedDaysAgo: 11 });
		seedContact(s.db, j.id);
		await makeDraft(s.deps, 'follow_up', j.id);
		const id = (await s.list())[0]?.id ?? 0;
		expect(s.row(id)?.state).toBe('blocked');
		expect(await (await s.send('GET', `/api/drafts/${id}/gmail-changes`)).json()).toEqual({
			changed: false,
		});
		expect((await s.send('POST', `/api/drafts/${id}/use-gmail`)).status).toBe(409);
	});
});
