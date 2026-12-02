import { Hono } from 'hono';
import type { CoverResponse } from '../../shared/cover.js';
import { coverView, draftCover } from '../docs/cover.js';
import { docColorOf } from '../docs/job-text.js';
import { readRedraft } from '../docs/redraft.js';
import { createRuns } from '../docs/runs.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { jobStamp } from '../jobs/repo.js';
import { hasProfile } from '../profile/repo.js';
import { latestVersion, listVersions } from '../tailor/versions.js';

/** /api/jobs/:id/cover, mounted beside the jobs routes. */
export function jobCoverRoutes(deps: Deps) {
	/** Cover letter drafts: a second tap gets 409, not a second AI call. One set per app. */
	const runs = createRuns();
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/:id/cover', (c) => {
		const jobId = idOf(c.req.param('id'));
		const stamp = jobId === null ? null : jobStamp(db, jobId);
		if (jobId === null || stamp === null) return c.json(notFound, 404);
		const row = latestVersion(db, jobId, 'cover_letter');
		const res: CoverResponse = {
			generating: runs.running(stamp),
			error: runs.error(stamp),
			noProfile: !hasProfile(db),
			latest: row ? coverView(db, row, jobId, clock()) : null,
			versions: listVersions(db, jobId, 'cover_letter'),
			docColor: docColorOf(db, jobId),
		};
		return c.json(res);
	});

	app.post('/:id/cover/draft', async (c) => {
		const jobId = idOf(c.req.param('id'));
		const stamp = jobId === null ? null : jobStamp(db, jobId);
		if (jobId === null || stamp === null) return c.json(notFound, 404);
		const body = await readRedraft(c.req);
		if (!body) return c.json(badRequest, 400);
		if (!hasProfile(db)) return c.json({ error: 'no_profile' }, 409);
		if (!runs.start(deps, stamp, () => draftCover(deps, jobId, stamp, body.instructions)))
			return c.json({ error: 'conflict' }, 409);
		return c.json({ generating: true }, 202);
	});

	return app;
}
