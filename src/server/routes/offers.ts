import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
	type OfferItem,
	type OffersResponse,
	offerInput,
	offerPatch,
	type WeighResult,
} from '../../shared/api.js';
import { todayIn } from '../../shared/dates.js';
import { aiErrorBody, aiErrorStatus, runAi } from '../ai/run.js';
import type { Db } from '../db/client.js';
import { job, offer, offerWeigh, status } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { setStatus, statusByRole } from '../jobs/repo.js';
import { listOfferItems } from '../offers/repo.js';
import { keepPoint, SYSTEM, weighInputs, weighSchema } from '../offers/weigh.js';
import { readSettings } from '../settings.js';

const exists = { error: 'exists' } as const;

// better-sqlite3 reports a unique-index violation with this code.
const isUnique = (e: unknown) =>
	typeof e === 'object' &&
	e !== null &&
	(e as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE';

/** An offer added for a job moves it to Offer: forward only, never out of an end status. */
function toOffer(
	tx: Pick<Db, 'select' | 'insert' | 'update' | 'delete' | 'transaction'>,
	jobId: number,
	at: number,
) {
	const cur = tx
		.select({ status })
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.id, jobId))
		.get()?.status;
	const target = statusByRole(tx, 'offer');
	if (cur && !cur.isEnd && cur.position < target.position)
		setStatus(tx, jobId, target.id, 'manual', at);
}

export function offersRoutes(deps: Deps) {
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const today = () => todayIn(readSettings(db).dol.timeZone, new Date(clock()));

	/** "Current" offers are those whose job isn't in an end status. */
	const current = (offers: OfferItem[]) => offers.filter((o) => !o.job?.past);

	app.get('/', (c) => {
		const items = listOfferItems(db);
		const offers = items.filter((o) => o.kind === 'offer');
		const baseline = items.find((o) => o.kind === 'baseline') ?? null;
		const day = today();
		const stored = db.select().from(offerWeigh).where(eq(offerWeigh.id, 1)).get();
		const body: OffersResponse = {
			today: day,
			offers,
			baseline,
			weigh: stored
				? {
						at: stored.at,
						points: stored.points,
						dropped: stored.dropped,
						stale: stored.inputsHash !== weighInputs(current(offers), baseline, day).hash,
					}
				: null,
		};
		return c.json(body);
	});

	app.post('/weigh', async (c) => {
		const items = listOfferItems(db);
		const offers = current(items.filter((o) => o.kind === 'offer'));
		if (offers.length === 0) return c.json({ error: 'no_offers' } as const, 400);
		const baseline = items.find((o) => o.kind === 'baseline') ?? null;
		const { prompt, allowed, plain, counts, hash } = weighInputs(offers, baseline, today());
		const res = await runAi(deps, 'offer_weigh', { system: SYSTEM, prompt, schema: weighSchema });
		if (!res.ok) return c.json(aiErrorBody(res), aiErrorStatus(res.error));
		const ids = new Set(offers.map((o) => o.id));
		const points = res.data.points
			.filter((p) => keepPoint(p.text, allowed, plain, counts))
			.map((p) => ({ text: p.text, offerIds: p.offerIds.filter((id) => ids.has(id)) }));
		const row = {
			id: 1,
			at: clock(),
			points,
			dropped: res.data.points.length - points.length,
			inputsHash: hash,
		};
		db.insert(offerWeigh).values(row).onConflictDoUpdate({ target: offerWeigh.id, set: row }).run();
		const body: WeighResult = { at: row.at, points, dropped: row.dropped, stale: false };
		return c.json(body);
	});

	app.post('/', async (c) => {
		const body = offerInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { kind, ...fields } = body.data;
		if ('jobId' in fields && !db.select().from(job).where(eq(job.id, fields.jobId)).get())
			return c.json(badRequest, 400);
		const at = clock();
		try {
			const created = db.transaction((tx) => {
				const row = tx
					.insert(offer)
					.values({ ...fields, kind, createdAt: at, updatedAt: at })
					.returning()
					.get();
				if (row.jobId !== null) toOffer(tx, row.jobId, at);
				return row;
			});
			return c.json(created, 201);
		} catch (e) {
			if (isUnique(e)) return c.json(exists, 409);
			throw e;
		}
	});

	app.patch('/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = offerPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const current = id === null ? undefined : db.select().from(offer).where(eq(offer.id, id)).get();
		if (id === null || !current) return c.json(notFound, 404);
		if (current.kind === 'offer' && body.data.label !== undefined) return c.json(badRequest, 400);
		// A baseline has no start date or deadline.
		if (
			current.kind === 'baseline' &&
			(body.data.startDate !== undefined || body.data.answerBy !== undefined)
		)
			return c.json(badRequest, 400);
		return c.json(
			db
				.update(offer)
				.set({ ...body.data, updatedAt: clock() })
				.where(eq(offer.id, id))
				.returning()
				.get(),
		);
	});

	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !db.select().from(offer).where(eq(offer.id, id)).get())
			return c.json(notFound, 404);
		db.delete(offer).where(eq(offer.id, id)).run();
		return c.body(null, 204);
	});

	return app;
}
