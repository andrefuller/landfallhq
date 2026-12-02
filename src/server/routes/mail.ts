import { and, count, desc, eq, isNull, or } from 'drizzle-orm';
import { Hono } from 'hono';
import { dateIn } from '../../shared/dates.js';
import {
	cardConfirm,
	type HiddenMailResponse,
	mailAssign,
	type OutreachItem,
	type OutreachResponse,
	outreachAdd,
	outreachLookback,
	type PendingItem,
	type UnmatchedItem,
} from '../../shared/mail.js';
import { runInBackground } from '../ai/run.js';
import { company, job, jobContact, mailMessage, syncState } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { confirmCard, listCards, markHandled, notThisJob } from '../mail/cards.js';
import { writeInteraction } from '../mail/interaction.js';
import { contactOn } from '../mail/match.js';
import {
	addOutreach,
	BACKFILL_DAYS,
	cardRow,
	dismissOutreach,
	FOLLOW_UP,
	NOT_JOB,
	NOT_OUTREACH,
	OUTREACH_BACKFILL_KEY,
	OUTREACH_DAYS_KEY,
	recruiterContact,
	restoreOutreach,
	threadGroup,
} from '../mail/outreach.js';

/** How many turned-down messages the list shows. */
const REJECTED_SHOWN = 50;

import { google } from '../google/oauth.js';
import { GoogleAuthError } from '../google/request.js';
import { syncSent } from '../mail/check.js';
import { readProgress } from '../mail/progress.js';
import { triageReply } from '../mail/triage.js';
import { readSettings } from '../settings.js';

const ref = {
	id: mailMessage.id,
	gmailId: mailMessage.gmailId,
	threadId: mailMessage.threadId,
	fromName: mailMessage.fromName,
	fromEmail: mailMessage.fromEmail,
	subject: mailMessage.subject,
	date: mailMessage.date,
	summary: mailMessage.summary,
};

const PENDING_MAX = 100;

/** /api/mail: live progress and the Unmatched list (spec §7). */
export function mailRoutes(deps: Deps) {
	const { db } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => (deps.now ?? Date.now)();
	const unmatched = (id: number) =>
		db
			.select()
			.from(mailMessage)
			.where(
				and(
					eq(mailMessage.id, id),
					or(
						and(eq(mailMessage.kind, 'reply'), eq(mailMessage.state, 'unmatched')),
						// New outreach attached to a job they already have becomes a reply on it.
						and(eq(mailMessage.kind, 'outreach'), eq(mailMessage.state, 'new')),
					),
				),
			)
			.get();
	const exists = (id: number) =>
		db.select({ id: mailMessage.id }).from(mailMessage).where(eq(mailMessage.id, id)).get();

	app.get('/progress', (c) => c.json(readProgress()));

	// Check on open (rule 5): Today and a job panel ask for it, then reload when something changed.
	app.post('/sync-sent', async (c) => {
		const g = google(deps);
		if (!g) return c.json({ skipped: 'not_connected' });
		try {
			return c.json(await syncSent(deps, g.gmail));
		} catch (e) {
			if (e instanceof GoogleAuthError) return c.json({ error: 'google_reconnect' }, 409);
			return c.json({ error: 'fetch_failed' }, 502);
		}
	});

	app.get('/unmatched', (c) => {
		const tz = readSettings(db).dol.timeZone;
		const messages: UnmatchedItem[] = db
			.select(ref)
			.from(mailMessage)
			.where(and(eq(mailMessage.kind, 'reply'), eq(mailMessage.state, 'unmatched')))
			.orderBy(desc(mailMessage.date), desc(mailMessage.id))
			.all()
			.map((m) => ({ ...m, day: dateIn(new Date(m.date).toISOString(), tz) }));
		return c.json({ messages });
	});

	// Replies on a job that no AI has read yet (the UI shows `Needs Ollama` while it's down), and
	// those it gave up on after repeated failed reads, until they press Got it.
	app.get('/pending', (c) => {
		const messages: PendingItem[] = db
			.select({
				...ref,
				state: mailMessage.state,
				jobId: job.id,
				title: job.title,
				company: company.name,
			})
			.from(mailMessage)
			.innerJoin(job, eq(job.id, mailMessage.jobId))
			.innerJoin(company, eq(company.id, job.companyId))
			.where(
				and(
					eq(mailMessage.kind, 'reply'),
					or(
						eq(mailMessage.state, 'pending'),
						and(eq(mailMessage.state, 'failed'), isNull(mailMessage.handledAt)),
					),
				),
			)
			.orderBy(desc(mailMessage.date), desc(mailMessage.id))
			// The newest; more than this many waiting means Ollama has been down a long while.
			.limit(PENDING_MAX)
			.all()
			.map(({ title, company: name, state, ...m }) => ({
				...m,
				job: { title, company: name },
				failed: state === 'failed',
			}));
		return c.json({ messages });
	});

	// Attaches it to a job: the interaction now, triage in the background (never on the request).
	app.post('/:id/assign', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !exists(id)) return c.json(notFound, 404);
		const body = mailAssign.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { jobId } = body.data;
		if (!db.select({ id: job.id }).from(job).where(eq(job.id, jobId)).get())
			return c.json(badRequest, 400);
		const row = unmatched(id);
		if (!row) return c.json({ error: 'conflict' }, 409);
		const tz = readSettings(db).dol.timeZone;
		// Outreach goes on the job with every message on its card (Ruling 45).
		const rows = row.kind === 'outreach' ? threadGroup(db, row, ['new']) : [row];
		db.transaction((tx) => {
			// An InMail's From is LinkedIn's address, so the recruiter is found or made by name (as Add does).
			let contactId: number | null;
			if (row.kind === 'outreach') {
				const hiring = tx
					.select({ id: company.id, name: company.name })
					.from(job)
					.innerJoin(company, eq(company.id, job.companyId))
					.where(eq(job.id, jobId))
					.get();
				if (!hiring) throw new Error(`job ${jobId} has no company`);
				contactId = recruiterContact(tx, cardRow(rows, row), hiring, clock());
				tx.insert(jobContact)
					.values({ jobId, contactId, role: 'recruiter' })
					.onConflictDoNothing()
					.run();
			} else contactId = contactOn(db, row.fromEmail.toLowerCase(), jobId);
			for (const r of rows) {
				tx.update(mailMessage)
					.set({ jobId, contactId, state: 'pending', kind: 'reply', signal: null })
					.where(eq(mailMessage.id, r.id))
					.run();
				writeInteraction(
					tx,
					{
						jobId,
						contactId,
						gmailId: r.gmailId,
						subject: r.subject,
						date: r.date,
						via: r.extract?.via,
					},
					tz,
					clock(),
				);
			}
		});
		runInBackground(deps)(async () => {
			for (const r of rows) await triageReply(deps, r.id);
		});
		const out = db.select(ref).from(mailMessage).where(eq(mailMessage.id, id)).get();
		return c.json(out);
	});

	const outreachItem = (
		r: typeof mailMessage.$inferSelect,
		group: { date: number }[],
	): OutreachItem => {
		const x = r.extract;
		return {
			id: r.id,
			gmailId: r.gmailId,
			threadId: r.threadId,
			fromName: r.fromName,
			fromEmail: r.fromEmail,
			subject: r.subject,
			date: r.date,
			summary: r.summary,
			via: x?.via ?? 'email',
			link: x?.link ?? null,
			company: x?.company ?? '',
			role: x?.role ?? '',
			agency: x?.agency ?? '',
			recruiterTitle: x?.recruiterTitle ?? '',
			count: group.length,
			lastDate: Math.max(r.date, ...group.map((g) => g.date)),
		};
	};
	const stateValue = (key: string) =>
		db.select().from(syncState).where(eq(syncState.key, key)).get()?.value;

	// One card per recruiter per thread: the first message the AI read, with the rest folded in.
	app.get('/outreach', (c) => {
		const open = db
			.select()
			.from(mailMessage)
			.where(and(eq(mailMessage.kind, 'outreach'), eq(mailMessage.state, 'new')))
			.orderBy(mailMessage.date, mailMessage.id)
			.all();
		const seen = new Set<number>();
		const messages: OutreachItem[] = [];
		for (const r of open) {
			if (seen.has(r.id)) continue;
			const group = threadGroup(db, r, ['new']);
			for (const g of group) seen.add(g.id);
			const lead = group.find((g) => g.signal !== FOLLOW_UP) ?? r;
			messages.push(outreachItem(lead, group));
		}
		messages.sort((a, b) => b.lastDate - a.lastDate || b.id - a.id);
		const rejected = db
			.select()
			.from(mailMessage)
			.where(
				and(
					eq(mailMessage.kind, 'outreach'),
					eq(mailMessage.state, 'ignored'),
					eq(mailMessage.signal, NOT_OUTREACH),
				),
			)
			.orderBy(desc(mailMessage.date), desc(mailMessage.id))
			.limit(REJECTED_SHOWN)
			.all()
			.map((r) => outreachItem(r, [r]));
		const at = Number(stateValue(OUTREACH_BACKFILL_KEY));
		const out: OutreachResponse = {
			messages,
			rejected,
			lookback: {
				at: Number.isFinite(at) && at > 0 ? at : null,
				days: Number(stateValue(OUTREACH_DAYS_KEY)) || BACKFILL_DAYS,
				running: deps.scheduler?.running('mail') ?? false,
			},
			waiting:
				db
					.select({ n: count() })
					.from(mailMessage)
					.where(and(eq(mailMessage.kind, 'outreach'), eq(mailMessage.state, 'pending')))
					.get()?.n ?? 0,
		};
		return c.json(out);
	});

	// Settings → Google, Hidden mail: what the AI found isn't about jobs, for them to look through.
	app.get('/hidden', (c) => {
		const hidden = and(
			eq(mailMessage.kind, 'outreach'),
			eq(mailMessage.state, 'ignored'),
			eq(mailMessage.signal, NOT_JOB),
		);
		const total = db.select({ n: count() }).from(mailMessage).where(hidden).get()?.n ?? 0;
		const items = db
			.select()
			.from(mailMessage)
			.where(hidden)
			.orderBy(desc(mailMessage.date), desc(mailMessage.id))
			.limit(REJECTED_SHOWN)
			.all()
			.map((r) => outreachItem(r, [r]));
		const out: HiddenMailResponse = { total, items };
		return c.json(out);
	});

	app.post('/outreach/:id/add', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !exists(id)) return c.json(notFound, 404);
		const body = outreachAdd.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const made = addOutreach(db, id, body.data, readSettings(db).dol.timeZone, clock());
		if (!made) return c.json({ error: 'conflict' }, 409);
		return c.json(made);
	});

	app.post('/outreach/:id/dismiss', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !exists(id)) return c.json(notFound, 404);
		if (!dismissOutreach(db, id)) return c.json({ error: 'conflict' }, 409);
		return c.json({ ok: true });
	});

	app.post('/outreach/:id/restore', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !exists(id)) return c.json(notFound, 404);
		if (!restoreOutreach(db, id)) return c.json({ error: 'conflict' }, 409);
		return c.json({ ok: true });
	});

	// Look back again, further (Ruling 43): the next mail check reads that many days, now.
	app.post('/outreach/lookback', async (c) => {
		const body = outreachLookback.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { scheduler } = deps;
		if (!scheduler?.has('mail')) return c.json({ error: 'no_scheduler' }, 409);
		if (scheduler.running('mail')) return c.json({ error: 'conflict' }, 409);
		const at = clock();
		db.transaction((tx) => {
			tx.delete(syncState).where(eq(syncState.key, OUTREACH_BACKFILL_KEY)).run();
			tx.insert(syncState)
				.values({ key: OUTREACH_DAYS_KEY, value: String(body.data.days), updatedAt: at })
				.onConflictDoUpdate({
					target: syncState.key,
					set: { value: String(body.data.days), updatedAt: at },
				})
				.run();
		});
		scheduler.kick('mail');
		return c.json({ started: true }, 202);
	});

	// One card per email on Today (spec §5).
	app.get('/cards', (c) => c.json({ cards: listCards(db) }));

	app.post('/:id/confirm', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null) return c.json(notFound, 404);
		const body = cardConfirm.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const r = confirmCard(deps, id, body.data.items);
		if (r.ok) return c.json(r.card);
		if (r.error === 'not_found') return c.json(notFound, 404);
		if (r.error === 'bad_request') return c.json(badRequest, 400);
		return c.json({ error: r.error }, 409);
	});

	app.post('/:id/not-this-job', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null) return c.json(notFound, 404);
		const r = notThisJob(deps, id);
		if (r.ok) return c.json(r);
		if (r.error === 'not_found') return c.json(notFound, 404);
		return c.json({ error: 'conflict' }, 409);
	});

	for (const [path, dismiss] of [
		['got-it', false],
		['done', true],
	] as const)
		app.post(`/:id/${path}`, (c) => {
			const id = idOf(c.req.param('id'));
			if (id === null || !markHandled(db, id, clock(), dismiss)) return c.json(notFound, 404);
			return c.json({ ok: true });
		});

	app.post('/:id/ignore', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !exists(id)) return c.json(notFound, 404);
		const row = unmatched(id);
		if (!row) return c.json({ error: 'conflict' }, 409);
		db.update(mailMessage).set({ state: 'ignored' }).where(eq(mailMessage.id, id)).run();
		return c.json({ ok: true });
	});

	return app;
}
