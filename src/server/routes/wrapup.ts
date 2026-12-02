import { asc, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { type WrapUp, type WrapUpItemKey, wrapUpApplyBody } from '../../shared/api.js';
import { todayIn, weekOf } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { company, job, status, wrapUp } from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import type { AppEnv, Deps } from '../http/context.js';
import { setStatus } from '../jobs/repo.js';
import { readSettings, writeSettingKey } from '../settings.js';

const notFound = { error: 'not_found' };
const ALL_KEYS: readonly WrapUpItemKey[] = ['withdraw', 'pause', 'dol'];
/** The items on offer: the DOL one only while DOL tracking is on. */
const keysFor = (db: Pick<Db, 'select'>) =>
	dolOn(db) ? ALL_KEYS : ALL_KEYS.filter((k) => k !== 'dol');

/** Every other job not in an end status, Saved included. */
function openJobs(db: Pick<Db, 'select'>, exceptJobId: number) {
	return db
		.select({
			id: job.id,
			title: job.title,
			company: company.name,
			statusId: job.statusId,
			status: status.label,
			isEnd: status.isEnd,
		})
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.orderBy(asc(status.position), asc(job.id))
		.all()
		.filter((j) => j.id !== exceptJobId && !j.isEnd)
		.map(({ isEnd: _e, ...j }) => j);
}

const keysOf = (done: string[]) => ALL_KEYS.filter((k) => done.includes(k));

/**
 * The wrap-up cards (after accepting an offer): each still-undismissed one with something left to
 * do, the other open jobs it may withdraw from, and the week it belongs to.
 */
export function listWrapUps(db: Pick<Db, 'select'>, now: number): WrapUp[] {
	const settings = readSettings(db);
	const weekStart = weekOf(todayIn(settings.dol.timeZone, new Date(now))).start;
	const rows = db
		.select({ w: wrapUp, title: job.title, company: company.name })
		.from(wrapUp)
		.innerJoin(job, eq(wrapUp.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.where(isNull(wrapUp.dismissedAt))
		.orderBy(asc(wrapUp.id))
		.all();
	const keys = keysFor(db);
	const items: WrapUp[] = [];
	for (const r of rows) {
		const open = openJobs(db, r.w.jobId);
		const done = keysOf(r.w.done);
		const applicable = keys.filter((k) => k !== 'withdraw' || open.length > 0);
		if (applicable.every((k) => done.includes(k))) continue;
		items.push({
			id: r.w.id,
			job: { id: r.w.jobId, title: r.title, company: r.company },
			done,
			open,
			weekStart,
		});
	}
	return items;
}

/** The wrap-up items that apply now: DOL only while tracking is on. */
export const wrapUpKeys = (db: Pick<Db, 'select'>) => keysFor(db);

export function wrapupRoutes({ db, now }: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const idOf = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : null);

	app.get('/', (c) => c.json({ items: listWrapUps(db, clock()) }));

	app.post('/:id/apply', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = wrapUpApplyBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json({ error: 'bad_request' }, 400);
		const row = id === null ? undefined : db.select().from(wrapUp).where(eq(wrapUp.id, id)).get();
		if (!row) return c.json(notFound, 404);
		// A dismissed row, or one closed once every item was done, takes no more work.
		if (row.dismissedAt !== null) return c.json({ error: 'dismissed' }, 409);
		const keys = keysFor(db);
		const { pause } = body.data;
		// While DOL is off the item isn't offered, so a stale client's dol flag does nothing.
		const dol = body.data.dol && keys.includes('dol');
		// The same job twice is one withdrawal, not a withdrawal and a "changed since" skip.
		const seen = new Set<number>();
		const withdraw = (body.data.withdraw ?? []).filter(
			(w) => !seen.has(w.jobId) && seen.add(w.jobId),
		);
		if (withdraw.length === 0 && !pause && !dol) return c.json({ error: 'nothing_to_do' }, 400);
		const withdrawn =
			withdraw.length > 0
				? db.select().from(status).where(eq(status.role, 'withdrawn')).get()
				: undefined;
		if (withdraw.length > 0 && !withdrawn) return c.json({ error: 'no_withdrawn_status' }, 409);
		const withdrawnId = withdrawn?.id ?? 0;
		const at = clock();
		const out = db.transaction((tx) => {
			const skipped: { jobId: number; title: string }[] = [];
			let withdrew = 0;
			for (const w of withdraw) {
				const cur = tx.select().from(job).where(eq(job.id, w.jobId)).get();
				// An unknown job is reported with an empty title.
				if (!cur) {
					skipped.push({ jobId: w.jobId, title: '' });
					continue;
				}
				const ended = tx
					.select({ isEnd: status.isEnd })
					.from(status)
					.where(eq(status.id, cur.statusId))
					.get()?.isEnd;
				if (cur.id === row.jobId || ended || cur.statusId !== w.statusId) {
					skipped.push({ jobId: cur.id, title: cur.title });
					continue;
				}
				setStatus(tx, cur.id, withdrawnId, 'manual', at);
				withdrew++;
			}
			if (pause) writeSettingKey(tx, 'matches', { ...readSettings(tx).matches, paused: true }, at);
			const done = new Set<string>(row.done);
			// Withdraw is done once a job was withdrawn and no skipped job is still open, so a skipped
			// one can still be withdrawn on a later Wrap up.
			const stillOpen = new Set(openJobs(tx, row.jobId).map((j) => j.id));
			if (withdrew > 0 && !skipped.some((s) => stillOpen.has(s.jobId))) done.add('withdraw');
			if (pause) done.add('pause');
			if (dol) done.add('dol');
			const merged = keysOf([...done]);
			// Once every applicable item is done the row stays gone, even if jobs are added later.
			const complete = keys
				.filter((k) => k !== 'withdraw' || stillOpen.size > 0)
				.every((k) => merged.includes(k));
			tx.update(wrapUp)
				.set(complete ? { done: merged, dismissedAt: at } : { done: merged })
				.where(eq(wrapUp.id, row.id))
				.run();
			return {
				withdrew,
				skipped,
				paused: readSettings(tx).matches.paused,
				done: merged,
				closed: complete,
			};
		});
		return c.json(out);
	});

	app.post('/:id/dismiss', (c) => {
		const id = idOf(c.req.param('id'));
		const row = id === null ? undefined : db.select().from(wrapUp).where(eq(wrapUp.id, id)).get();
		if (!row) return c.json(notFound, 404);
		db.update(wrapUp).set({ dismissedAt: clock() }).where(eq(wrapUp.id, row.id)).run();
		return c.body(null, 204);
	});

	return app;
}
