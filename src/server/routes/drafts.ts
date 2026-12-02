import { and, desc, eq, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { dateIn } from '../../shared/dates.js';
import {
	BODY_MAX,
	confirmOwnBody,
	type DraftError,
	type DraftItem,
	type DraftPatch,
	draftPatch,
	gmailDraftUrl,
	OPEN_DRAFT_STATES,
	redraftBody,
	SUBJECT_MAX,
} from '../../shared/drafts.js';
import { runInBackground } from '../ai/run.js';
import { contactByEmail } from '../contacts/match.js';
import {
	application,
	auditLog,
	company,
	contact,
	draft,
	interview,
	job,
	jobContact,
	mailMessage,
	status,
} from '../db/schema.js';
import { deleteAppDraft } from '../drafts/delete.js';
import {
	busy,
	checkedText,
	contactFor,
	type DraftRow,
	emailOf,
	gmailVersion,
	jobContacts,
	redraft,
	settle,
} from '../drafts/followups.js';
import {
	attachableResume,
	canAttachResume,
	draftResume,
	resumeAttachment,
	resumeFileName,
} from '../drafts/resume.js';
import { addAttachment, removeAttachment } from '../google/mime.js';
import { google, readTokens } from '../google/oauth.js';
import { GoogleAuthError, GoogleHttpError } from '../google/request.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { markDraftSent } from '../mail/sent.js';
import { readSettings } from '../settings.js';

type Db = Deps['db'];

const isOpen = (s: string) => (OPEN_DRAFT_STATES as readonly string[]).includes(s);

/**
 * The contact to address: an existing one with that email (any case, or one of its other
 * addresses), else a new one at the job's company; linked to the job with the role if it isn't
 * yet. `undo` removes only what this made, so a Gmail failure still changes nothing.
 */
function addContact(db: Db, jobId: number, p: NonNullable<DraftPatch['newContact']>, now: number) {
	return db.transaction((tx) => {
		const existing = contactByEmail(tx, p.email);
		let id = existing;
		if (id === null) {
			const co = tx
				.select({ id: company.id, name: company.name })
				.from(job)
				.innerJoin(company, eq(company.id, job.companyId))
				.where(eq(job.id, jobId))
				.get();
			id = tx
				.insert(contact)
				.values({
					name: p.name,
					email: p.email,
					company: co?.name ?? null,
					companyId: co?.id ?? null,
					createdAt: now,
				})
				.returning({ id: contact.id })
				.get().id;
		}
		const linked = tx
			.insert(jobContact)
			.values({ jobId, contactId: id, role: p.role })
			.onConflictDoNothing()
			.returning({ contactId: jobContact.contactId })
			.get();
		const made = id;
		const undo = () => {
			if (existing === null) db.delete(contact).where(eq(contact.id, made)).run();
			else if (linked)
				db.delete(jobContact)
					.where(and(eq(jobContact.jobId, jobId), eq(jobContact.contactId, made)))
					.run();
		};
		return { id: made, undo };
	});
}

const sentOn = (db: Db, at: number | null) =>
	at === null ? null : dateIn(new Date(at).toISOString(), readSettings(db).dol.timeZone);

/** The email of their that may have been this round's thank-you (`own_confirm`), as they sent it. */
function ownEmailOf(db: Db, row: DraftRow): DraftItem['ownEmail'] {
	if (row.leftover !== 'own_confirm' || row.sentAt === null) return null;
	const m = row.sentMessageId
		? db.select().from(mailMessage).where(eq(mailMessage.gmailId, row.sentMessageId)).get()
		: undefined;
	const contactId = m?.contactId ?? row.contactId;
	const name =
		contactId === null
			? undefined
			: db.select({ name: contact.name }).from(contact).where(eq(contact.id, contactId)).get()
					?.name;
	return {
		subject: m?.subject ?? row.subject,
		to: name ?? m?.to[0] ?? 'them',
		sentOn: sentOn(db, row.sentAt) ?? '',
	};
}

/** A draft as the Drafts to send card shows it. */
export function draftView(db: Db, row: DraftRow, now: number): DraftItem {
	const j = db
		.select({ id: job.id, title: job.title, company: company.name })
		.from(job)
		.innerJoin(company, eq(company.id, job.companyId))
		.where(eq(job.id, row.jobId))
		.get() ?? { id: row.jobId, title: '', company: '' };
	const iv =
		row.interviewId === null
			? undefined
			: db
					.select({ round: interview.round, kind: interview.kind })
					.from(interview)
					.where(eq(interview.id, row.interviewId))
					.get();
	const followUp =
		row.kind === 'follow_up'
			? {
					n: db
						.select({ id: draft.id })
						.from(draft)
						.where(
							and(eq(draft.jobId, row.jobId), eq(draft.kind, 'follow_up'), lte(draft.id, row.id)),
						)
						.all().length,
					of: readSettings(db).google.maxFollowUps,
				}
			: null;
	return {
		id: row.id,
		kind: row.kind,
		state: row.state,
		subject: row.subject,
		body: row.body,
		checkedText: checkedText(db, row),
		issues: row.issues,
		notClaims: row.notClaims,
		job: j,
		interview: iv ?? null,
		to: row.contactId === null ? null : contactFor(db, row.jobId, row.contactId),
		contacts: jobContacts(db, row.jobId).flatMap((c) => {
			const email = emailOf(c);
			return email ? [{ id: c.id, name: c.name, email, role: c.role }] : [];
		}),
		followUp,
		appliedOn:
			db
				.select({ date: application.date })
				.from(application)
				.where(eq(application.jobId, row.jobId))
				.get()?.date ?? null,
		gmailUrl:
			row.state === 'in_gmail' && row.gmailMessageId ? gmailDraftUrl(row.gmailMessageId) : null,
		gone: row.state === 'in_gmail' && row.goneAt !== null,
		leftover: row.leftover,
		sentOn: sentOn(db, row.sentAt),
		ownEmail: ownEmailOf(db, row),
		working: busy.get(row.id) === 'redraft',
		error: (row.error as DraftError | null) ?? null,
		guidance: row.guidance,
		resume: draftResume(db, row.resumeVersionId),
		canAttachResume: canAttachResume(db, row.jobId, now),
		createdAt: row.createdAt,
	};
}

/** /api/drafts: follow-ups and thank-yous (spec §8). Nothing here sends mail. */
export function draftsRoutes(deps: Deps) {
	const { db } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => (deps.now ?? Date.now)();
	const byId = (id: number) => db.select().from(draft).where(eq(draft.id, id)).get();
	const notConnected = () => ({
		error: readTokens(deps) ? 'google_reconnect' : 'google_not_connected',
	});
	const googleError = (e: unknown) =>
		e instanceof GoogleAuthError
			? ({ body: { error: 'google_reconnect' }, status: 409 } as const)
			: ({ body: { error: 'fetch_failed' }, status: 502 } as const);

	app.get('/', (c) => {
		const open = c.req.query('open') === '1';
		// Open means still to send: a draft on a closed job is never shown as one. A sent one whose
		// Gmail draft is still there is listed too, to ask them about it.
		const rows = db
			.select({ draft })
			.from(draft)
			.innerJoin(job, eq(job.id, draft.jobId))
			.innerJoin(status, eq(status.id, job.statusId))
			.where(
				open
					? or(
							and(inArray(draft.state, [...OPEN_DRAFT_STATES]), eq(status.isEnd, false)),
							isNotNull(draft.leftover),
						)
					: undefined,
			)
			.orderBy(desc(draft.createdAt), desc(draft.id))
			.all()
			.map((r) => r.draft);
		return c.json({ drafts: rows.map((r) => draftView(db, r, clock())) });
	});

	// Fixes a blocked draft (edit, "Not a claim, keep it") or addresses one that needs a contact,
	// then checks it again: clean and addressed, it goes to Gmail. A draft in Gmail is edited there.
	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		// The body first: the row is read after it, so its state is the current one.
		const body = draftPatch.safeParse(await c.req.json().catch(() => null));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (!body.success) return c.json(badRequest, 400);
		if (row.state !== 'needs_contact' && row.state !== 'blocked')
			return c.json({ error: 'conflict' }, 409);
		if (busy.has(id)) return c.json({ error: 'conflict' }, 409);
		const { contactId, newContact, ...text } = body.data;
		if (contactId !== undefined) {
			const linked = jobContacts(db, row.jobId).find((x) => x.id === contactId);
			if (!linked || !emailOf(linked)) return c.json(badRequest, 400);
		}
		const g = google(deps);
		if (!g) return c.json(notConnected(), 409);
		busy.set(id, 'patch');
		// Someone new (or already saved under that email), linked with their role; undone if
		// Gmail fails, so a failure still changes nothing.
		const added = newContact ? addContact(db, row.jobId, newContact, clock()) : undefined;
		try {
			// Settled in memory and saved only when Gmail has answered: a failure changes nothing.
			const to = added?.id ?? contactId;
			await settle(deps, g.gmail, id, {
				...text,
				...(to !== undefined ? { contactId: to } : {}),
				// Edited text is their wording: Redraft revises it rather than starting over.
				...(text.subject !== undefined || text.body !== undefined ? { ownText: true } : {}),
			});
		} catch (e) {
			added?.undo();
			const r = googleError(e);
			return c.json(r.body, r.status);
		} finally {
			busy.delete(id);
		}
		const after = byId(id);
		return after ? c.json(draftView(db, after, clock())) : c.json(notFound, 404);
	});

	// Attaches the job's newest ready resume PDF (approved, with a PDF, passing the check: what
	// Apply would send), or takes it off. A draft not yet in Gmail just keeps the pin; it goes
	// with the Gmail draft when that is made. One in Gmail may have been edited there: its message
	// is read back and only the PDF part is added or removed, in the same thread.
	const attachResume = async (c: Context<AppEnv>, on: boolean) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (!isOpen(row.state) || row.goneAt !== null || busy.has(id))
			return c.json({ error: 'conflict' }, 409);
		const at = clock();
		const v = on ? attachableResume(db, row.jobId, at) : null;
		if (on && !v) return c.json({ error: 'no_resume' }, 409);
		const versionId = v?.id ?? null;
		const open = and(eq(draft.id, id), inArray(draft.state, [...OPEN_DRAFT_STATES]));
		if (row.state !== 'in_gmail' || !row.gmailDraftId) {
			db.update(draft).set({ resumeVersionId: versionId, updatedAt: at }).where(open).run();
		} else {
			const g = google(deps);
			if (!g) return c.json(notConnected(), 409);
			const pdf = on ? resumeAttachment(deps, versionId) : null;
			if (on && !pdf) return c.json({ error: 'no_resume' }, 409);
			const gmailDraftId = row.gmailDraftId;
			busy.set(id, 'patch');
			try {
				const now = await g.gmail.getDraft(gmailDraftId);
				const raw = pdf
					? addAttachment(now.raw, pdf)
					: removeAttachment(now.raw, resumeFileName(db, row.jobId));
				const r =
					raw === now.raw
						? now
						: await g.gmail.updateDraftRaw(gmailDraftId, raw, now.threadId || row.gmailThreadId);
				db.update(draft)
					.set({ resumeVersionId: versionId, gmailMessageId: r.messageId, updatedAt: at })
					.where(and(eq(draft.id, id), eq(draft.state, 'in_gmail')))
					.run();
			} catch (e) {
				// Gone from Gmail: they sent or deleted it; the mail check will settle which.
				if (e instanceof GoogleHttpError && e.status === 404)
					return c.json({ error: 'conflict' }, 409);
				const r = googleError(e);
				return c.json(r.body, r.status);
			} finally {
				busy.delete(id);
			}
		}
		const after = byId(id);
		return after ? c.json(draftView(db, after, clock())) : c.json(notFound, 404);
	};
	app.post('/:id/attach-resume', (c) => attachResume(c, true));
	app.delete('/:id/attach-resume', (c) => attachResume(c, false));

	// Writes it again with the AI, in the background; the card shows it working meanwhile. With
	// `guidance`, their notes are saved first (empty clears them) and every later redraft uses them.
	app.post('/:id/redraft', async (c) => {
		const id = idOf(c.req.param('id'));
		// No body is a plain Redraft; one that isn't valid JSON is refused.
		const raw = await c.req.text().catch(() => '');
		const body = redraftBody.safeParse(raw.trim() ? parseJson(raw) : {});
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (!body.success) return c.json(badRequest, 400);
		if (!isOpen(row.state) || row.goneAt !== null || busy.has(id))
			return c.json({ error: 'conflict' }, 409);
		if (!google(deps)) return c.json(notConnected(), 409);
		const { guidance } = body.data;
		if (guidance !== undefined)
			db.update(draft)
				.set({ guidance: guidance || null, updatedAt: clock() })
				.where(eq(draft.id, id))
				.run();
		busy.set(id, 'redraft');
		runInBackground(deps)(() => redraft(deps, id));
		return c.json({ ok: true }, 202);
	});

	// Was it changed in Gmail since the app last wrote it? Asked before a Redraft, which replaces it.
	app.get('/:id/gmail-changes', async (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (busy.has(id)) return c.json({ error: 'conflict' }, 409);
		const g = google(deps);
		if (!g) return c.json(notConnected(), 409);
		try {
			const v = await gmailVersion(g.gmail, row);
			return c.json(v ? { changed: true, subject: v.subject, body: v.body } : { changed: false });
		} catch (e) {
			const r = googleError(e);
			return c.json(r.body, r.status);
		}
	});

	// Brings the app's copy in line with the Gmail draft (their edits there). Gmail is only read.
	app.post('/:id/use-gmail', async (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (row.state !== 'in_gmail' || busy.has(id)) return c.json({ error: 'conflict' }, 409);
		const g = google(deps);
		if (!g) return c.json(notConnected(), 409);
		busy.set(id, 'patch');
		try {
			const v = await gmailVersion(g.gmail, row);
			if (v) {
				const now = clock();
				db.update(draft)
					.set({
						subject: v.subject.slice(0, SUBJECT_MAX) || row.subject,
						body: v.body.slice(0, BODY_MAX) || row.body,
						gmailMessageId: v.messageId,
						// Their wording now: Redraft revises it rather than starting over.
						ownText: true,
						// Edited in Gmail: it counts as opened (see mail/sent.ts).
						openedAt: row.openedAt ?? now,
						updatedAt: now,
					})
					.where(and(eq(draft.id, id), eq(draft.state, 'in_gmail')))
					.run();
			}
		} catch (e) {
			const r = googleError(e);
			return c.json(r.body, r.status);
		} finally {
			busy.delete(id);
		}
		const after = byId(id);
		return after ? c.json(draftView(db, after, clock())) : c.json(notFound, 404);
	});

	// Deletes the Gmail draft this row made (its own gmailDraftId, never any other) and closes it.
	app.post('/:id/dismiss', async (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (!isOpen(row.state) || busy.has(id)) return c.json({ error: 'conflict' }, 409);
		const g = row.gmailDraftId ? google(deps) : null;
		if (row.gmailDraftId && !g) return c.json(notConnected(), 409);
		// Held across the Gmail call, so no redraft or edit can start in between.
		busy.set(id, 'patch');
		try {
			if (row.gmailDraftId && g) {
				try {
					await deleteAppDraft(db, g.gmail, row.gmailDraftId, {
						via: 'dismiss_button',
						draftId: id,
						now: clock(),
					});
				} catch (e) {
					const r = googleError(e);
					return c.json(r.body, r.status);
				}
			}
			// Still open: a sync that marked it sent during the Gmail call keeps its state.
			db.update(draft)
				.set({ state: 'dismissed', gmailDraftId: null, gmailMessageId: null, updatedAt: clock() })
				.where(and(eq(draft.id, id), inArray(draft.state, [...OPEN_DRAFT_STATES])))
				.run();
			return c.body(null, 204);
		} finally {
			busy.delete(id);
		}
	});

	// They tapped Open: a different subject in its thread after this still counts as this draft.
	app.post('/:id/opened', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !byId(id)) return c.json(notFound, 404);
		db.update(draft)
			.set({ openedAt: clock() })
			.where(and(eq(draft.id, id), isNull(draft.openedAt)))
			.run();
		return c.body(null, 204);
	});

	// "I sent it": a draft gone from Gmail that no sent message has matched yet.
	app.post('/:id/mark-sent', (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (row.state !== 'in_gmail' || row.goneAt === null || busy.has(id))
			return c.json({ error: 'conflict' }, 409);
		const now = clock();
		const counts = {
			sent: 0,
			drafts_sent: 0,
			drafts_dismissed: 0,
			thank_yous_own: 0,
			tasks_ticked: 0,
			skipped: 0,
		};
		const run = { tz: readSettings(db).dol.timeZone, now, counts, ticked: new Set<string>() };
		db.transaction((tx) => markDraftSent(tx, row, { gmailId: null, date: now }, {}, run));
		return c.body(null, 204);
	});

	// Was their own email the round's thank-you? Never decided for them (rule 4). With no app draft,
	// Yes keeps the recorded thank-you and No forgets it (the round can be drafted again); with
	// an app draft, Yes marks it sent by their email (then asks about its Gmail draft, if any) and
	// No keeps it to send.
	app.post('/:id/confirm-own', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = confirmOwnBody.safeParse(await c.req.json().catch(() => null));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (!body.success) return c.json(badRequest, 400);
		if (row.leftover !== 'own_confirm' || busy.has(id)) return c.json({ error: 'conflict' }, 409);
		const now = clock();
		const asking = and(eq(draft.id, id), eq(draft.leftover, 'own_confirm'));
		const { yes } = body.data;
		if (!isOpen(row.state)) {
			db.update(draft)
				.set({ leftover: null, ...(yes ? {} : { state: 'dismissed' as const }), updatedAt: now })
				.where(asking)
				.run();
		} else if (!yes) {
			db.update(draft)
				.set({ leftover: null, sentMessageId: null, sentAt: null, updatedAt: now })
				.where(asking)
				.run();
		} else {
			const counts = {
				sent: 0,
				drafts_sent: 0,
				drafts_dismissed: 0,
				thank_yous_own: 0,
				tasks_ticked: 0,
				skipped: 0,
			};
			const run = { tz: readSettings(db).dol.timeZone, now, counts, ticked: new Set<string>() };
			db.transaction((tx) =>
				markDraftSent(
					tx,
					row,
					{ gmailId: row.sentMessageId, date: row.sentAt ?? now },
					{ own: true, leftover: row.gmailDraftId ? 'own_sent' : null },
					run,
				),
			);
		}
		return c.body(null, 204);
	});

	// Sent, and its Gmail draft is still there: Delete draft deletes that one draft of the app's
	// own (never any other); Keep leaves Gmail alone. Either way they aren't asked again.
	app.post('/:id/delete-draft', async (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (!row.leftover || busy.has(id)) return c.json({ error: 'conflict' }, 409);
		const g = row.gmailDraftId ? google(deps) : null;
		if (row.gmailDraftId && !g) return c.json(notConnected(), 409);
		busy.set(id, 'patch');
		try {
			if (row.gmailDraftId && g) {
				try {
					// Never the sent email itself: a draft pointing at it is left in Gmail.
					await deleteAppDraft(db, g.gmail, row.gmailDraftId, {
						via: 'delete_draft_button',
						draftId: id,
						sentMessageId: row.sentMessageId,
						now: clock(),
					});
				} catch (e) {
					const r = googleError(e);
					return c.json(r.body, r.status);
				}
			}
			forgetLeftover(id);
			return c.body(null, 204);
		} finally {
			busy.delete(id);
		}
	});
	app.post('/:id/keep-draft', (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : byId(id);
		if (id === null || !row) return c.json(notFound, 404);
		if (!row.leftover || busy.has(id)) return c.json({ error: 'conflict' }, 409);
		// Logged beside the deletions, so which button answered "delete or keep?" can be traced.
		db.insert(auditLog)
			.values({
				at: clock(),
				actor: 'user',
				action: 'gmail.draft_keep',
				detail: JSON.stringify({ gmailDraftId: row.gmailDraftId, draftId: id, via: 'keep_button' }),
			})
			.run();
		forgetLeftover(id);
		return c.body(null, 204);
	});
	const forgetLeftover = (id: number) =>
		db
			.update(draft)
			.set({ leftover: null, gmailDraftId: null, gmailMessageId: null, updatedAt: clock() })
			.where(and(eq(draft.id, id), isNotNull(draft.leftover)))
			.run();

	return app;
}

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};
