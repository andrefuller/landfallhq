import { and, gte, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import { AI_PROVIDERS, type AiProvider, type AiUsage } from '../../shared/ai.js';
import { todayIn } from '../../shared/dates.js';
import { listModels } from '../ai/models.js';
import { aiRun } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { readSettings } from '../settings.js';

export function aiRoutes(deps: Deps) {
	const { db, now } = deps;
	const app = new Hono<AppEnv>();

	app.get('/models', async (c) => {
		const provider = c.req.query('provider') as AiProvider;
		if (!AI_PROVIDERS.includes(provider)) return c.json({ error: 'bad_request' }, 400);
		return c.json(await listModels(deps, provider, { refresh: c.req.query('refresh') === '1' }));
	});

	app.get('/usage', (c) => {
		const tz = readSettings(db).dol.timeZone;
		const t = now?.() ?? Date.now();
		const month = todayIn(tz, new Date(t)).slice(0, 7);
		// Pad by a day each side, then filter exactly in the user's zone.
		const rows = db
			.select({
				at: aiRun.at,
				provider: aiRun.provider,
				model: aiRun.model,
				i: aiRun.inputTokens,
				o: aiRun.outputTokens,
			})
			.from(aiRun)
			.where(and(gte(aiRun.at, t - 40 * 86_400_000), lt(aiRun.at, t + 86_400_000)))
			.all();
		const usage: AiUsage = { month, runs: 0, inputTokens: 0, outputTokens: 0, byModel: [] };
		for (const r of rows) {
			if (todayIn(tz, new Date(r.at)).slice(0, 7) !== month) continue;
			usage.runs++;
			usage.inputTokens += r.i;
			usage.outputTokens += r.o;
			const provider = r.provider as AiProvider;
			let m = usage.byModel.find((x) => x.provider === provider && x.model === r.model);
			if (!m) {
				m = { provider, model: r.model, runs: 0, inputTokens: 0, outputTokens: 0 };
				usage.byModel.push(m);
			}
			m.runs++;
			m.inputTokens += r.i;
			m.outputTokens += r.o;
		}
		usage.byModel.sort((a, b) =>
			`${a.provider}/${a.model}`.localeCompare(`${b.provider}/${b.model}`),
		);
		return c.json(usage);
	});
	return app;
}
