import { isDeepStrictEqual } from 'node:util';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
	appliedBody,
	type JobUpdateRead,
	jobInput,
	jobPatch,
	jobStatusBody,
	jobUpdateApply,
	pasteJob,
} from '../../shared/api.js';
import { todayIn } from '../../shared/dates.js';
import { aiErrorBody, aiErrorStatus, runAi, runInBackground } from '../ai/run.js';
import { enrichCompany } from '../companies/enrich.js';
import type { Db } from '../db/client.js';
import { job, status, tailoredDoc, tailoredDocVersion, wrapUp } from '../db/schema.js';
import { applyPackage, pinsValid, standardShown } from '../docs/apply.js';
import { removeUpload, uploadsDir } from '../dol/files.js';
import type { AppEnv, Deps } from '../http/context.js';
import { importFile, PDF_MAGIC, uploadLimit } from '../http/upload.js';
import { applicationOf, recordApplication } from '../jobs/applied.js';
import {
	checkFit,
	currentFactIds,
	fitOutput,
	fitPrompt,
	fitScore,
	fitSystem,
} from '../jobs/fit.js';
import { extractPosting } from '../jobs/read-posting.js';
import {
	createJob,
	deleteJob,
	deletionOf,
	getJob,
	listJobs,
	setStatus,
	updateJob,
} from '../jobs/repo.js';
import { applyJobChanges, jobChanges } from '../jobs/update.js';
import { factsForPrompt, hasProfile } from '../profile/repo.js';
import { pdfText } from '../profile/resume.js';
import { JOB } from '../schedule/names.js';
import { promptName, readSettings } from '../settings.js';

// Only the application.job_id constraint means "already applied"; anything else rethrows.
const isUniqueViolation = (e: unknown): boolean => {
	for (let err = e as { code?: string; message?: string; cause?: unknown } | undefined; err; ) {
		if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' && err.message?.includes('application.job_id'))
			return true;
		err = err.cause as typeof err;
	}
	return false;
};

class AlreadyApplied extends Error {}
class BadPin extends Error {}

export function jobsRoutes(deps: Deps) {
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const idOf = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : null);
	const notFound = { error: 'not_found' } as const;
	const onWebsiteSet = (id: number) => runInBackground(deps)(() => enrichCompany(deps, id));

	app.get('/', (c) => c.json({ jobs: listJobs(db, clock()) }));

	app.post('/', async (c) => {
		const body = jobInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		return c.json(createJob(db, body.data, clock(), onWebsiteSet), 201);
	});

	app.get('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		const found = id === null ? null : getJob(db, id, clock());
		return found ? c.json(found) : c.json(notFound, 404);
	});

	// Read-only: what to send and how (spec M3 §11). Nothing is sent from here (H3).
	app.get('/:id/apply', (c) => {
		const id = idOf(c.req.param('id'));
		const found = id === null ? undefined : applyPackage(db, id, clock());
		return found ? c.json(found) : c.json(notFound, 404);
	});

	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = jobPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const updated = id === null ? null : updateJob(db, id, body.data, clock(), onWebsiteSet);
		// Answer with the same checked job GET returns, not the raw row.
		return updated && id !== null ? c.json(getJob(db, id, clock())) : c.json(notFound, 404);
	});

	// Folds a recruiter's message, a link or a PDF into a job already tracked. Read saves nothing;
	// apply saves the changes the user ticked, merged into the job as it is by then.
	const today = () => todayIn(readSettings(db).dol.timeZone, new Date(clock()));
	const savedFor = (raw: string) => {
		const id = idOf(raw);
		const found = id === null ? null : getJob(db, id, clock());
		return found && id !== null ? { id, found } : null;
	};
	const updateRead = (
		saved: NonNullable<ReturnType<typeof savedFor>>,
		out: Extract<Awaited<ReturnType<typeof extractPosting>>, { ok: true }>,
	): JobUpdateRead => {
		if (out.needText) return { needText: true } satisfies JobUpdateRead;
		return {
			needText: false,
			...jobChanges({ ...saved.found, company: saved.found.company.name }, out.extract, today()),
		} satisfies JobUpdateRead;
	};

	app.post('/:id/update/read', async (c) => {
		const saved = savedFor(c.req.param('id'));
		if (!saved) return c.json(notFound, 404);
		const body = pasteJob.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const out = await extractPosting(deps, body.data);
		if (!out.ok) return c.json(aiErrorBody(out), aiErrorStatus(out.error));
		return c.json(updateRead(saved, out));
	});

	app.post('/:id/update/pdf', uploadLimit, async (c) => {
		const saved = savedFor(c.req.param('id'));
		if (!saved) return c.json(notFound, 404);
		if (!c.req.header('content-type')?.toLowerCase().startsWith('multipart/form-data'))
			return c.json({ error: 'unsupported_media_type' }, 415);
		const bytes = await importFile(c, '.pdf', PDF_MAGIC);
		if (bytes instanceof Response) return bytes;
		const text = (await pdfText(bytes).catch(() => '')).trim();
		// A scan or an image-only PDF has next to no text: refuse it before any AI call.
		if (text.replace(/\s/g, '').length < 200) return c.json({ error: 'bad_file' }, 400);
		const out = await extractPosting(deps, { text: text.slice(0, 60_000) });
		if (!out.ok) return c.json(aiErrorBody(out), aiErrorStatus(out.error));
		return c.json(updateRead(saved, out));
	});

	app.post('/:id/update/apply', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = jobUpdateApply.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const updated =
			id === null ? null : applyJobChanges(db, id, body.data.changes, clock(), today());
		return updated && id !== null ? c.json(getJob(db, id, clock())) : c.json(notFound, 404);
	});

	app.get('/:id/deletion', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !db.select().from(job).where(eq(job.id, id)).get())
			return c.json(notFound, 404);
		return c.json(deletionOf(db, id));
	});

	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !db.select().from(job).where(eq(job.id, id)).get())
			return c.json(notFound, 404);
		// The cascade drops the job's version rows, and with them the only record of their PDF
		// files: collect the names first, delete the files once the rows are gone.
		const pdfs = db
			.select({ name: tailoredDocVersion.pdfStoredName })
			.from(tailoredDocVersion)
			.innerJoin(tailoredDoc, eq(tailoredDoc.id, tailoredDocVersion.docId))
			.where(eq(tailoredDoc.jobId, id))
			.all()
			.flatMap((r) => (r.name ? [r.name] : []));
		deleteJob(db, id, clock());
		// The app's own event goes from Google Calendar; its own Gmail drafts go on the next mail check.
		deps.scheduler?.kick(JOB.calendar);
		const dir = uploadsDir(deps.config.databasePath);
		for (const name of pdfs) removeUpload(dir, name);
		return c.body(null, 204);
	});

	// Runs only when asked: saving or editing a job never rescores.
	app.post('/:id/fit', async (c) => {
		const id = idOf(c.req.param('id'));
		const found = id === null ? undefined : db.select().from(job).where(eq(job.id, id)).get();
		if (id === null || !found) return c.json(notFound, 404);
		if (!hasProfile(db)) return c.json({ error: 'no_profile' }, 409);
		if (!found.description?.trim() && !found.mustHaves.length && !found.niceToHaves.length)
			return c.json({ error: 'bad_request' }, 400);
		const out = await runAi(deps, 'fit_score', {
			system: fitSystem(promptName(db)),
			prompt: fitPrompt(factsForPrompt(db), found),
			schema: fitOutput,
		});
		if (!out.ok) return c.json(aiErrorBody(out), aiErrorStatus(out.error));
		const breakdown = checkFit(out.data, currentFactIds(db));
		db.update(job)
			.set({ fitScore: fitScore(breakdown), fitBreakdown: breakdown, fitScoredAt: clock() })
			.where(eq(job.id, id))
			.run();
		return c.json(getJob(db, id, clock()));
	});

	app.post('/:id/status', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = jobStatusBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		if (id === null || !db.select().from(job).where(eq(job.id, id)).get())
			return c.json(notFound, 404);
		const target = db.select().from(status).where(eq(status.id, body.data.statusId)).get();
		if (!target) return c.json({ error: 'bad_request' }, 400);
		// Back to Applied is a plain move only while a DOL row records the application.
		if (target.role === 'applied' && !applicationOf(db, id)?.logged)
			return c.json({ error: 'use_applied_flow' }, 409);
		setStatus(db, id, target.id, 'manual', clock());
		// Closing (or reopening) a job cancels (or restores) its upcoming rounds' events.
		deps.scheduler?.kick(JOB.calendar);
		// Accepting an offer opens the wrap-up, once per job.
		if (target.role === 'accepted')
			db.insert(wrapUp).values({ jobId: id, createdAt: clock() }).onConflictDoNothing().run();
		return c.json(getJob(db, id, clock()));
	});

	app.post('/:id/applied', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = appliedBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const found = id === null ? undefined : db.select().from(job).where(eq(job.id, id)).get();
		if (id === null || !found) return c.json(notFound, 404);
		const at = clock();
		if (body.data.date > todayIn(readSettings(db).dol.timeZone, new Date(at)))
			return c.json({ error: 'bad_request' }, 400);
		try {
			// One transaction: a duplicate trips application.job_id UNIQUE and rolls everything back.
			const { created, dol } = db.transaction((tx) => {
				const prior = applicationOf(tx, id);
				if (prior?.logged) throw new AlreadyApplied();
				// Checked before any write: a bad pin rolls back with nothing written.
				const pins = body.data.pins;
				// better-sqlite3 runs this callback synchronously on the one connection, so `db` reads
				// inside the open transaction, as `tx` does; the H1 recheck needs the full Db type.
				if (pins && !pinsValid(db, id, pins, at)) throw new BadPin();
				// The standard answers Apply showed (no answers pin), as Settings has them now: they
				// must match what they saw, or they reload first (Copilot, PR #2).
				const keptStandard = (r: Pick<Db, 'select'>) => {
					const now = standardShown(readSettings(r).answers);
					return now.length > 0 ? now : null;
				};
				const sawStandard = body.data.standardShown;
				if (
					pins &&
					pins.answers === undefined &&
					sawStandard !== undefined &&
					!isDeepStrictEqual(sawStandard, keptStandard(tx) ?? [])
				)
					throw new BadPin();
				const values = {
					date: body.data.date,
					method: body.data.method,
					contactInfo: body.data.contactInfo ?? null,
					resumeVersionId: pins?.resume ?? null,
					coverVersionId: pins?.cover ?? null,
					answersVersionId: pins?.answers ?? null,
					// From Apply with no answers version pinned: keep the standard answers it showed,
					// since Settings can change later.
					standardAnswers: pins && pins.answers === undefined ? keptStandard(tx) : null,
				};
				return recordApplication(tx, id, values, at);
			});
			return c.json({ job: getJob(db, id, at), application: created, dol });
		} catch (e) {
			if (e instanceof BadPin) return c.json({ error: 'bad_pin' }, 409);
			if (e instanceof AlreadyApplied || isUniqueViolation(e))
				return c.json({ error: 'already_applied' }, 409);
			throw e;
		}
	});

	return app;
}
