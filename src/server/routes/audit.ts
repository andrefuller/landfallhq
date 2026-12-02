import { Hono } from 'hono';
import { isoDate } from '../../shared/api.js';
import { auditAddBody } from '../../shared/audit.js';
import { weekOf } from '../../shared/dates.js';
import { scanStatus, startScan } from '../audit/scan.js';
import { addAll, addCandidate, auditWeeks, dismissCandidate } from '../audit/weeks.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { JOB } from '../schedule/names.js';

const conflict = { error: 'conflict' } as const;

/** /api/audit: the DOL audit (spec §9). Only add and add-all write DOL rows, on their click. */
export function auditRoutes(deps: Deps) {
	const { db } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => (deps.now ?? Date.now)();

	app.get('/scan', (c) => c.json(scanStatus(db)));

	// Starts (or restarts) the back-scan; the scheduler's audit job does the reading.
	app.post('/scan', (c) => {
		startScan(db, clock());
		if (deps.scheduler?.has(JOB.audit)) deps.scheduler.kick(JOB.audit);
		return c.json(scanStatus(db));
	});

	app.get('/weeks', (c) => c.json(auditWeeks(db, clock())));

	app.post('/candidates/:id/add', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null) return c.json(notFound, 404);
		const body = auditAddBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const r = addCandidate(deps, id, body.data);
		if (r.ok) return c.json({ dolActivityId: r.dolActivityId }, 201);
		if (r.error === 'not_found') return c.json(notFound, 404);
		return r.error === 'conflict' ? c.json(conflict, 409) : c.json(badRequest, 400);
	});

	// One week only: the start must be that week's first day.
	app.post('/weeks/:start/add-all', (c) => {
		const start = isoDate.safeParse(c.req.param('start'));
		if (!start.success || weekOf(start.data).start !== start.data) return c.json(badRequest, 400);
		return c.json(addAll(deps, start.data));
	});

	app.post('/candidates/:id/dismiss', (c) => {
		const id = idOf(c.req.param('id'));
		const r = id === null ? 'not_found' : dismissCandidate(db, id);
		if (r === 'not_found') return c.json(notFound, 404);
		return r === 'conflict' ? c.json(conflict, 409) : c.body(null, 204);
	});

	return app;
}
