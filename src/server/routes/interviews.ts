import { and, asc, desc, eq, inArray, ne, or } from 'drizzle-orm';
import { Hono } from 'hono';
import { interviewInput, interviewPatch } from '../../shared/api.js';
import { bioInput } from '../../shared/brief.js';
import { dateIn } from '../../shared/dates.js';
import {
	gmailDraftUrl,
	type InterviewThankYou,
	OPEN_DRAFT_STATES,
	thankYouBody,
} from '../../shared/drafts.js';
import { aiErrorBody, aiErrorStatus, runAi } from '../ai/run.js';
import {
	calendarRemoval,
	contact,
	draft,
	interview,
	interviewBrief,
	job,
	jobContact,
} from '../db/schema.js';
import { deleteSuggested, unlinkLogged } from '../dol/record.js';
import { makeDraft } from '../drafts/followups.js';
import { attachableResume, canAttachResume } from '../drafts/resume.js';
import { google, readTokens } from '../google/oauth.js';
import { GoogleAuthError } from '../google/request.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import {
	briefContext,
	briefHash,
	briefOutput,
	briefSystem,
	checkBrief,
	readBrief,
} from '../interviews/brief.js';
import {
	createInterview,
	editInterview,
	rejectJobAsk,
	renumberRounds,
} from '../interviews/create.js';
import { currentFactIds } from '../jobs/fit.js';
import { normalize } from '../jobs/paste.js';
import { hasProfile } from '../profile/repo.js';
import { JOB } from '../schedule/names.js';
import { promptName, readSettings } from '../settings.js';
import { draftView } from './drafts.js';

type Db = Deps['db'];

/** The round's newest thank-you that wasn't dismissed, or null. */
export function thankYouOf(db: Db, interviewId: number): InterviewThankYou | null {
	const d = db
		.select({
			id: draft.id,
			state: draft.state,
			messageId: draft.gmailMessageId,
			goneAt: draft.goneAt,
			leftover: draft.leftover,
			sentAt: draft.sentAt,
		})
		.from(draft)
		.where(
			and(
				eq(draft.interviewId, interviewId),
				eq(draft.kind, 'thank_you'),
				ne(draft.state, 'dismissed'),
			),
		)
		.orderBy(desc(draft.id))
		.get();
	if (!d) return null;
	const gmailUrl = d.state === 'in_gmail' && d.messageId ? gmailDraftUrl(d.messageId) : null;
	const confirmOwn =
		d.leftover === 'own_confirm' && d.sentAt !== null
			? dateIn(new Date(d.sentAt).toISOString(), readSettings(db).dol.timeZone)
			: null;
	return { draftId: d.id, state: d.state, gmailUrl, gone: d.goneAt !== null, confirmOwn };
}

/** /api/jobs/:jobId/interviews, mounted beside the jobs routes. */
export function jobInterviewsRoutes({ db, now, scheduler }: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/:jobId/interviews', (c) => {
		const jobId = idOf(c.req.param('jobId'));
		if (jobId === null || !db.select({ id: job.id }).from(job).where(eq(job.id, jobId)).get())
			return c.json(notFound, 404);
		return c.json({
			interviews: db
				.select()
				.from(interview)
				.where(eq(interview.jobId, jobId))
				.orderBy(asc(interview.round), asc(interview.id))
				.all()
				.map((r) => ({ ...r, thankYou: thankYouOf(db, r.id) })),
			canAttachResume: canAttachResume(db, jobId, clock()),
		});
	});

	app.post('/:jobId/interviews', async (c) => {
		const jobId = idOf(c.req.param('jobId'));
		const body = interviewInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		if (jobId === null || !db.select({ id: job.id }).from(job).where(eq(job.id, jobId)).get())
			return c.json(notFound, 404);
		const at = clock();
		const tz = readSettings(db).dol.timeZone;
		const created = db.transaction((tx) => createInterview(tx, jobId, body.data, at, tz));
		scheduler?.kick(JOB.calendar);
		return c.json(created, 201);
	});

	return app;
}

/** /api/interviews/:id */
export function interviewsRoutes(deps: Deps) {
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	/** Interviews (by uid: SQLite reuses an id after a delete) whose brief is being written now,
	 *  with when it started: a second tap gets 409, not a second AI call. */
	const generating = new Map<string, number>();
	const uidOf = (id: number) =>
		db.select({ uid: interview.uid }).from(interview).where(eq(interview.id, id)).get()?.uid ??
		null;

	/** Rounds whose thank-you is being drafted now: a second tap gets 409, not a second draft. */
	const thanking = new Set<number>();

	// Drafts the round's thank-you now (the mail check would, once it ended), the same way.
	app.post('/:id/thank-you', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = thankYouBody.safeParse(await c.req.json().catch(() => ({})));
		const iv =
			id === null
				? undefined
				: db
						.select({ jobId: interview.jobId, startsAt: interview.startsAt })
						.from(interview)
						.where(eq(interview.id, id))
						.get();
		if (id === null || !iv) return c.json(notFound, 404);
		if (!body.success) return c.json(badRequest, 400);
		const at = clock();
		const start = Date.parse(iv.startsAt ?? '');
		if (Number.isNaN(start) || start > at) return c.json({ error: 'not_started' }, 409);
		const open = db
			.select({ id: draft.id })
			.from(draft)
			.where(
				and(
					eq(draft.interviewId, id),
					eq(draft.kind, 'thank_you'),
					// One waiting for them to say whether their own email was it counts too.
					or(inArray(draft.state, [...OPEN_DRAFT_STATES]), eq(draft.leftover, 'own_confirm')),
				),
			)
			.get();
		if (open) return c.json({ error: 'already_drafted', draftId: open.id }, 409);
		if (thanking.has(id)) return c.json({ error: 'conflict' }, 409);
		if (!google(deps))
			return c.json({ error: readTokens(deps) ? 'google_reconnect' : 'google_not_connected' }, 409);
		let resumeVersionId: number | undefined;
		if (body.data.attachResume) {
			const v = attachableResume(db, iv.jobId, at);
			if (!v) return c.json({ error: 'no_resume' }, 409);
			resumeVersionId = v.id;
		}
		thanking.add(id);
		try {
			const r = await makeDraft(deps, 'thank_you', iv.jobId, id, resumeVersionId);
			if (r === 'failed') return c.json({ error: 'draft_failed' }, 502);
			if (r === 'skipped') return c.json(notFound, 404);
		} catch (e) {
			if (e instanceof GoogleAuthError) return c.json({ error: 'google_reconnect' }, 409);
			throw e;
		} finally {
			thanking.delete(id);
		}
		const row = db
			.select()
			.from(draft)
			.where(and(eq(draft.interviewId, id), eq(draft.kind, 'thank_you')))
			.orderBy(desc(draft.id))
			.get();
		return row ? c.json(draftView(db, row, clock()), 201) : c.json(notFound, 404);
	});

	app.get('/:id/brief', (c) => {
		const id = idOf(c.req.param('id'));
		const uid = id === null ? null : uidOf(id);
		const res = id === null ? null : readBrief(db, id, (uid ? generating.get(uid) : null) ?? null);
		return res ? c.json(res) : c.json(notFound, 404);
	});

	// Made only when they ask; saved with the interview; regenerated only on demand.
	app.post('/:id/brief', async (c) => {
		const id = idOf(c.req.param('id'));
		const ctx = id === null ? null : briefContext(db, id);
		const uid = id === null ? null : uidOf(id);
		if (id === null || !ctx || !uid) return c.json(notFound, 404);
		if (generating.has(uid)) return c.json({ error: 'conflict' }, 409);
		generating.set(uid, clock());
		try {
			const { provider, model } = readSettings(db).ai.tasks.prep_brief;
			const out = await runAi(deps, 'prep_brief', {
				system: briefSystem(promptName(db)),
				prompt: ctx.prompt,
				schema: briefOutput,
			});
			if (!out.ok) return c.json(aiErrorBody(out), aiErrorStatus(out.error));
			// The interview may have been deleted while the AI was writing, and its id reused.
			if (uidOf(id) !== uid) return c.json(notFound, 404);
			const content = checkBrief(out.data, currentFactIds(db), ctx.people, hasProfile(db));
			const row = {
				content,
				provider,
				model,
				inputHash: briefHash(ctx.prompt),
				createdAt: clock(),
			};
			db.insert(interviewBrief)
				.values({ interviewId: id, ...row })
				.onConflictDoUpdate({ target: interviewBrief.interviewId, set: row })
				.run();
		} finally {
			generating.delete(uid);
		}
		return c.json(readBrief(db, id, null));
	});

	// Saved only on this explicit call, after they confirm [M2 §9].
	app.post('/:id/bio', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = bioInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const iv =
			id === null ? undefined : db.select().from(interview).where(eq(interview.id, id)).get();
		if (!iv) return c.json(notFound, 404);
		const input = body.data;
		// Contact notes are capped at 5,000 characters, like the contact form.
		const withBio = (notes: string | null) =>
			notes?.trim() ? `${notes}\n\n${input.bio}` : input.bio;
		if ('contactId' in input) {
			// Only one of this job's people: the brief offers no one else.
			const found = db
				.select({ contact })
				.from(contact)
				.innerJoin(jobContact, eq(jobContact.contactId, contact.id))
				.where(and(eq(contact.id, input.contactId), eq(jobContact.jobId, iv.jobId)))
				.get()?.contact;
			if (!found) return c.json(notFound, 404);
			const notes = withBio(found.notes);
			if (notes.length > 5000) return c.json({ error: 'notes_too_long' }, 400);
			return c.json(
				db.update(contact).set({ notes }).where(eq(contact.id, found.id)).returning().get(),
			);
		}
		// A contact of that name on no job yet is the same person, saved by hand: reuse it. One on
		// another job may be someone else, so that gets a new contact.
		const linked = new Set(
			db
				.select({ id: jobContact.contactId })
				.from(jobContact)
				.all()
				.map((r) => r.id),
		);
		const reuse = db
			.select()
			.from(contact)
			.orderBy(contact.id)
			.all()
			.find((r) => normalize(r.name) === normalize(input.name) && !linked.has(r.id));
		if (reuse && withBio(reuse.notes).length > 5000)
			return c.json({ error: 'notes_too_long' }, 400);
		const saved = db.transaction((tx) => {
			const row = reuse
				? tx
						.update(contact)
						.set({ notes: withBio(reuse.notes) })
						.where(eq(contact.id, reuse.id))
						.returning()
						.get()
				: tx
						.insert(contact)
						.values({ name: input.name, notes: input.bio, createdAt: clock() })
						.returning()
						.get();
			tx.insert(jobContact)
				.values({ jobId: iv.jobId, contactId: row.id, role: 'interviewer' })
				.run();
			return row;
		});
		return c.json(saved);
	});

	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = interviewPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const patch = body.data;
		const tz = readSettings(db).dol.timeZone;
		const at = clock();
		const updated =
			id === null ? null : db.transaction((tx) => editInterview(tx, id, patch, tz, at));
		if (updated) deps.scheduler?.kick(JOB.calendar);
		if (!updated) return c.json(notFound, 404);
		// Its last pending round rejected: the page asks whether the job is Rejected too.
		const askReject = patch.outcome === 'rejected' ? rejectJobAsk(db, updated.jobId) : null;
		return c.json({ ...updated, askReject });
	});

	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		const ok = db.transaction((tx) => {
			const row =
				id === null ? undefined : tx.select().from(interview).where(eq(interview.id, id)).get();
			if (id === null || !row) return false;
			deleteSuggested(tx, 'interview', id);
			unlinkLogged(tx, 'interview', id);
			tx.delete(interview).where(eq(interview.id, id)).run();
			renumberRounds(tx, row.jobId);
			// The app's own event goes with it; a recruiter's invite is never touched.
			if (row.calendarOwned && row.calendarEventId)
				tx.insert(calendarRemoval)
					.values({ eventId: row.calendarEventId, createdAt: clock() })
					.onConflictDoNothing()
					.run();
			return true;
		});
		if (ok) deps.scheduler?.kick(JOB.calendar);
		return ok ? c.body(null, 204) : c.json(notFound, 404);
	});

	return app;
}
