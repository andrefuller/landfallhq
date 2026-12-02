import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
	ANALYTICS_RANGES,
	type AnalyticsRange,
	type AnalyticsResponse,
	type SummaryView,
} from '../../shared/analytics.js';
import { aiErrorBody, aiErrorStatus, runAi } from '../ai/run.js';
import { analyticsCsv } from '../analytics/csv.js';
import { analyticsFor } from '../analytics/index.js';
import {
	keepParagraph,
	SUMMARY_SYSTEM,
	summaryInputs,
	summaryKey,
	summarySchema,
} from '../analytics/summary.js';
import { analyticsSummary } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { download } from '../http/download.js';
import { badRequest } from '../http/params.js';

const weekStartOf = (a: AnalyticsResponse) => a.weeks[a.weeks.length - 1]?.start ?? a.today;

const rangeOf = (raw: string | undefined) =>
	ANALYTICS_RANGES.find((r): r is AnalyticsRange => r === raw);

export function analyticsRoutes(deps: Deps) {
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/', (c) => {
		const range = rangeOf(c.req.query('range'));
		if (!range) return c.json(badRequest, 400);
		const a = analyticsFor(db, range, clock());
		const weekStart = weekStartOf(a);
		const stored = db
			.select()
			.from(analyticsSummary)
			.where(eq(analyticsSummary.key, summaryKey(a.range, weekStart, a.dolOn)))
			.get();
		const summary: SummaryView | null = stored
			? {
					at: stored.at,
					paragraphs: stored.paragraphs,
					dropped: stored.dropped,
					stale: stored.inputsHash !== summaryInputs(a).hash,
				}
			: null;
		return c.json({ ...a, summary });
	});

	app.post('/summary', async (c) => {
		const body = await c.req.json().catch(() => null);
		const range = rangeOf((body as { range?: string } | null)?.range);
		if (!range) return c.json(badRequest, 400);
		const a = analyticsFor(db, range, clock());
		const { prompt, counts, plain, hash } = summaryInputs(a);
		const res = await runAi(deps, 'analytics_summary', {
			system: SUMMARY_SYSTEM,
			prompt,
			schema: summarySchema,
		});
		if (!res.ok) return c.json(aiErrorBody(res), aiErrorStatus(res.error));
		const paragraphs = res.data.paragraphs.filter((p) => keepParagraph(p, counts, plain));
		const row = {
			key: summaryKey(a.range, weekStartOf(a), a.dolOn),
			at: clock(),
			paragraphs,
			dropped: res.data.paragraphs.length - paragraphs.length,
			inputsHash: hash,
		};
		db.insert(analyticsSummary)
			.values(row)
			.onConflictDoUpdate({ target: analyticsSummary.key, set: row })
			.run();
		const view: SummaryView = {
			at: row.at,
			paragraphs,
			dropped: row.dropped,
			stale: false,
		};
		return c.json(view);
	});

	app.get('/export.csv', (c) => {
		const range = rangeOf(c.req.query('range'));
		if (!range) return c.json(badRequest, 400);
		const a = analyticsFor(db, range, clock());
		const first = a.weeks[0]?.start;
		const last = a.weeks[a.weeks.length - 1]?.end;
		return download(
			c,
			new TextEncoder().encode(analyticsCsv(a)),
			'text/csv; charset=utf-8',
			`landfallhq-analytics-${first}-to-${last}.csv`,
		);
	});

	return app;
}
