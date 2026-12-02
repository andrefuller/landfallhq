import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { TailoredResume, TailorResponse } from '../../shared/resume.js';
import { runAi } from '../ai/run.js';
import { company, job } from '../db/schema.js';
import { docColorOf } from '../docs/job-text.js';
import { readRedraft, redraftParts } from '../docs/redraft.js';
import { createRuns } from '../docs/runs.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { jobStamp } from '../jobs/repo.js';
import { promptName, readSettings } from '../settings.js';
import { buildBase } from '../tailor/base.js';
import { readResumeAsset } from '../tailor/render.js';
import {
	applyPlan,
	resumeAsText,
	tailorPlan,
	tailorPrompt,
	tailorSystem,
} from '../tailor/tailor.js';
import {
	choicesOf,
	latestVersion,
	listVersions,
	saveVersion,
	viewVersion,
} from '../tailor/versions.js';

/** /api/jobs/:id/resume, mounted beside the jobs routes. */
export function jobTailorRoutes(deps: Deps) {
	/** Resume tailoring runs: a second tap gets 409, not a second AI call. One set per app. */
	const runs = createRuns();
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const findJob = (id: number | null) =>
		id === null
			? undefined
			: db
					.select({ title: job.title, description: job.description, company: company.name })
					.from(job)
					.innerJoin(company, eq(company.id, job.companyId))
					.where(eq(job.id, id))
					.get();

	app.get('/:id/resume', (c) => {
		const jobId = idOf(c.req.param('id'));
		const stamp = jobId === null ? null : jobStamp(db, jobId);
		if (jobId === null || stamp === null) return c.json(notFound, 404);
		const versions = listVersions(db, jobId, 'resume');
		// Built once: the latest version's review and the choices both read it.
		const base = buildBase(db);
		const latest = versions[0] ? viewVersion(db, versions[0].id, clock(), base) : null;
		const res: TailorResponse = {
			...choicesOf(base),
			generating: runs.running(stamp),
			error: runs.error(stamp),
			noBase: base === null,
			latest,
			versions,
			docColor: docColorOf(db, jobId),
		};
		return c.json(res);
	});

	app.post('/:id/resume/tailor', async (c) => {
		const jobId = idOf(c.req.param('id'));
		const found = findJob(jobId);
		if (jobId === null || !found) return c.json(notFound, 404);
		const body = await readRedraft(c.req);
		if (!body) return c.json(badRequest, 400);
		const base = buildBase(db);
		if (!base) return c.json({ error: 'no_base' }, 409);
		// With instructions, the latest version goes along to be revised.
		const current = body.instructions ? latestVersion(db, jobId, 'resume') : undefined;
		const redraft = redraftParts(
			body.instructions,
			current ? resumeAsText(current.content as TailoredResume, base) : null,
		);
		const { provider, model } = readSettings(db).ai.tasks.tailor_resume;
		const stamp = jobStamp(db, jobId);
		if (stamp === null) return c.json(notFound, 404);
		const started = runs.start(deps, stamp, async () => {
			const out = await runAi(deps, 'tailor_resume', {
				system: tailorSystem(promptName(db)),
				prompt: tailorPrompt(base, found, redraft),
				schema: tailorPlan,
			});
			if (!out.ok) return out.error;
			// The job may have been deleted (and its id reused) while the AI was working.
			if (jobStamp(db, jobId) === stamp)
				saveVersion(db, jobId, 'resume', applyPlan(base, out.data), 'ai', {
					now: clock(),
					provider,
					model,
				});
			return null;
		});
		if (!started) return c.json({ error: 'conflict' }, 409);
		return c.json({ generating: true }, 202);
	});

	return app;
}

/** /api/pdf: whether the PDF service answers (the PDF section asks when it opens). */
export function pdfRoutes({ pdf }: Deps) {
	const app = new Hono<AppEnv>();
	app.get('/status', async (c) => c.json({ available: pdf ? await pdf.available() : false }));
	return app;
}

/** /api/resume-assets/*: the print page's stylesheet and fonts, from the bundled assets only. */
export function resumeAssetsRoutes() {
	const app = new Hono<AppEnv>();
	app.get('/*', async (c) => {
		let rel: string;
		try {
			rel = decodeURIComponent(c.req.path.slice('/api/resume-assets/'.length));
		} catch {
			return c.json(notFound, 404);
		}
		const asset = await readResumeAsset(rel);
		if (!asset) return c.json(notFound, 404);
		return c.body(new Uint8Array(asset.bytes), 200, { 'Content-Type': asset.type });
	});
	return app;
}
