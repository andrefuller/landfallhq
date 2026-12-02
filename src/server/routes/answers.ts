import { Hono } from 'hono';
import { z } from 'zod';
import type { AnswersResponse } from '../../shared/answers.js';
import { answersView, draftAnswers, standardFrom } from '../docs/answers.js';
import { createRuns } from '../docs/runs.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { jobStamp } from '../jobs/repo.js';
import { hasProfile } from '../profile/repo.js';
import { readSettings } from '../settings.js';
import { latestVersion, listVersions, saveVersion } from '../tailor/versions.js';

/** Their pasted questions: untrusted, and capped so a huge paste never reaches the AI. */
const draftBody = z.object({ questions: z.string().trim().min(1).max(20_000) }).strict();

/** /api/jobs/:id/answers, mounted beside the jobs routes. */
export function jobAnswersRoutes(deps: Deps) {
	/** Answer drafts: a second tap gets 409, not a second AI call. One set per app. */
	const runs = createRuns();
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/:id/answers', (c) => {
		const jobId = idOf(c.req.param('id'));
		const stamp = jobId === null ? null : jobStamp(db, jobId);
		if (jobId === null || stamp === null) return c.json(notFound, 404);
		const row = latestVersion(db, jobId, 'answers');
		const res: AnswersResponse = {
			generating: runs.running(stamp),
			error: runs.error(stamp),
			noProfile: !hasProfile(db),
			standard: standardFrom(readSettings(db).answers),
			latest: row ? answersView(db, row, jobId, clock()) : null,
			versions: listVersions(db, jobId, 'answers'),
		};
		return c.json(res);
	});

	app.post('/:id/answers/draft', async (c) => {
		const jobId = idOf(c.req.param('id'));
		const stamp = jobId === null ? null : jobStamp(db, jobId);
		if (jobId === null || stamp === null) return c.json(notFound, 404);
		const body = draftBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		if (!hasProfile(db)) return c.json({ error: 'no_profile' }, 409);
		const { questions } = body.data;
		if (!runs.start(deps, stamp, () => draftAnswers(deps, jobId, questions, stamp)))
			return c.json({ error: 'conflict' }, 409);
		return c.json({ generating: true }, 202);
	});

	// The standard answers alone, for a form with no written questions: no AI. Refused (409
	// conflict) while an AI draft runs, so that draft can't land later and replace this one.
	app.post('/:id/answers/standard', (c) => {
		const jobId = idOf(c.req.param('id'));
		const stamp = jobId === null ? null : jobStamp(db, jobId);
		if (jobId === null || stamp === null) return c.json(notFound, 404);
		if (runs.running(stamp)) return c.json({ error: 'conflict' }, 409);
		const at = clock();
		const content = { factual: standardFrom(readSettings(db).answers), written: [] };
		if (content.factual.length === 0) return c.json({ error: 'no_standard_answers' }, 409);
		const row = saveVersion(db, jobId, 'answers', content, 'edit', { now: at });
		return c.json(answersView(db, row, jobId, at), 201);
	});

	return app;
}
