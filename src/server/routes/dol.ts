import {
	and,
	asc,
	between,
	count,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	max,
	ne,
	or,
} from 'drizzle-orm';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
	type AttachmentRow,
	type DolLoggedRow,
	type DolRow,
	type DolWeekResponse,
	dolCollapseBody,
	dolEmployerPatch,
	dolManualInput,
	dolOtherPatch,
	dolWorkBody,
	isoDate,
	MULTIPART_OVERHEAD,
} from '../../shared/api.js';
import { daysBetween, deadlineState, todayIn, weekOf } from '../../shared/dates.js';
import {
	methodFits,
	otherFits,
	SECTION_TYPE,
	sectionOf,
	type Ws5Section,
} from '../../shared/ws5.js';
import type { Db } from '../db/client.js';
import {
	attachment,
	company,
	dolActivity,
	dolWeek,
	interaction,
	interview,
	job,
} from '../db/schema.js';
import { toCsv } from '../dol/csv.js';
import {
	checkUpload,
	cleanFileName,
	contentDisposition,
	MAX_UPLOAD,
	openUpload,
	readUpload,
	removeUpload,
	saveUpload,
	uploadsDir,
} from '../dol/files.js';
import { auditPacket } from '../dol/packet.js';
import {
	confirmSuggested,
	deleteLogged,
	dismissSuggested,
	recordDol,
	updateLogged,
	writeAudit,
} from '../dol/record.js';
import { refusedOffers } from '../dol/refused.js';
import { dismissReviewDay } from '../dol/review.js';
import { dolRun } from '../dol/run.js';
import { loggedBetween, summarizeWeek, weekOptionsOf } from '../dol/week.js';
import { fillWs5, type Ws5Input } from '../dol/ws5.js';
import type { AppEnv, Deps } from '../http/context.js';
import { download } from '../http/download.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { readSettings } from '../settings.js';

const conflict = { error: 'conflict' } as const;

/** Body that may be omitted entirely (confirm without corrections); malformed JSON is null. */
const optionalJson = async (c: Context): Promise<unknown> => {
	const text = await c.req.text();
	if (text.trim() === '') return {};
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

/** A chosen WS 5 section must be one of the row's own kind (an interview is an employer contact). */
const sectionFits = (type: DolRow['type'], section: Ws5Section | undefined) =>
	section === undefined || SECTION_TYPE[section] === type;

/** An other activity, as it would be saved, names something and picks its section's choices. */
const otherOk = (r: {
	section?: string | null;
	origin: string;
	method: string;
	activity: string;
	employer: string;
	choice: string;
	testActivity: string;
}) => otherFits({ ...r, section: sectionOf({ ...r, type: 'other' }) });

/**
 * An interview or other employer contact, as it would be saved, has a method the certification
 * takes: an interview only a real one (in person, phone or a video service).
 */
const methodOk = (r: { type: string; section?: string | null; origin: string; method: string }) => {
	const section = sectionOf({ ...r, type: 'employer_contact' });
	return section === 'application' || methodFits(section, r.method);
};

/** Validates a WS5 patch against the row's own type and its sections, and the row it makes. */
function parsePatch(row: DolRow, body: unknown) {
	const parsed = (row.type === 'employer_contact' ? dolEmployerPatch : dolOtherPatch).safeParse(
		body,
	);
	if (!parsed.success) return parsed;
	const next = { ...row, ...parsed.data };
	const fits =
		sectionFits(row.type, parsed.data.section) &&
		(row.type === 'other' ? otherOk(next) : methodOk(next));
	return fits ? parsed : ({ success: false } as const);
}

const publicAttachment = ({ storedName: _, ...rest }: typeof attachment.$inferSelect) =>
	rest as AttachmentRow;

/** Joins a DOL row to the interview it came from (origin 'interview' only). */
const interviewOf = and(
	eq(dolActivity.origin, 'interview'),
	eq(interview.id, dolActivity.originId),
);

/** A cancelled interview never happened, so its suggestion can't be confirmed (H2). */
const isCancelledInterview = (db: Db, row: DolRow) =>
	db
		.select({ outcome: interview.outcome })
		.from(dolActivity)
		.innerJoin(interview, interviewOf)
		.where(eq(dolActivity.id, row.id))
		.get()?.outcome === 'cancelled';

/** The WS5 for one week: its logged rows under that week's collapse setting, plus identity. */
export function ws5Input(
	db: Db,
	secrets: Deps['secrets'],
	week: { start: string; end: string },
): Ws5Input {
	const { dol, contact: me } = readSettings(db);
	const rows = loggedBetween(db, week.start, week.end);
	const { ws5Rows } = summarizeWeek(rows, week, dol.required, weekOptionsOf(db, week));
	return {
		weekEnd: week.end,
		firstName: me.firstName,
		lastName: me.lastName,
		idKind: dol.idKind,
		nysId: dol.idKind === 'nys_id' ? secrets.get('dol_nys_id') : null,
		ssnLast4: dol.idKind === 'ssn_last4' ? secrets.get('dol_ssn_last4') : null,
		rows: ws5Rows,
	};
}

const employerKey = (name: string) => name.trim().toLowerCase();

/** Emails they sent (from Gmail) in the week, per employer. */
function emailsByEmployer(db: Db, week: { start: string; end: string }): Map<string, number> {
	const counts = new Map<string, number>();
	for (const { name } of db
		.select({ name: company.name })
		.from(interaction)
		.innerJoin(job, eq(job.id, interaction.jobId))
		.innerJoin(company, eq(company.id, job.companyId))
		.where(
			and(
				eq(interaction.kind, 'email'),
				eq(interaction.direction, 'outbound'),
				isNotNull(interaction.gmailMessageId),
				between(interaction.date, week.start, week.end),
			),
		)
		.all())
		counts.set(employerKey(name), (counts.get(employerKey(name)) ?? 0) + 1);
	return counts;
}

const MAX_RANGE_DAYS = 400;

/** ?from=&to= as valid dates, from <= to, at most 400 days inclusive; otherwise null. */
const rangeOf = (c: Context) => {
	const from = isoDate.safeParse(c.req.query('from'));
	const to = isoDate.safeParse(c.req.query('to'));
	if (!from.success || !to.success) return null;
	const days = daysBetween(from.data, to.data) + 1;
	return days >= 1 && days <= MAX_RANGE_DAYS ? { from: from.data, to: to.data } : null;
};

export function weekView(db: Db, date: string, nowMs: number): DolWeekResponse {
	const { dol } = readSettings(db);
	const today = todayIn(dol.timeZone, new Date(nowMs));
	const week = weekOf(date);
	const found = db
		.select({ row: dolActivity, outcome: interview.outcome })
		.from(dolActivity)
		.leftJoin(interview, interviewOf)
		.where(between(dolActivity.date, week.start, week.end))
		.orderBy(asc(dolActivity.date), asc(dolActivity.id))
		.all();
	// Suggestions left from earlier weeks, so a weekend interview first noticed on Monday isn't lost.
	const earlier = db
		.select({ count: count(), latest: max(dolActivity.date) })
		.from(dolActivity)
		.leftJoin(interview, interviewOf)
		.where(
			and(
				eq(dolActivity.state, 'suggested'),
				lt(dolActivity.date, week.start),
				lte(dolActivity.date, today),
				or(isNull(interview.outcome), ne(interview.outcome, 'cancelled')),
			),
		)
		.get() ?? { count: 0, latest: null };
	const logged = found.filter((f) => f.row.state === 'logged').map((f) => f.row);
	// A suggestion shows once the interview day has come, and never for a cancelled one.
	const suggested = found
		.filter((f) => f.row.state === 'suggested' && f.row.date <= today && f.outcome !== 'cancelled')
		.map((f) => f.row);
	const proofs = new Map<number, DolLoggedRow['attachments']>();
	const ids = logged.map((r) => r.id);
	for (const a of db
		.select()
		.from(attachment)
		.where(inArray(attachment.dolActivityId, ids))
		.orderBy(asc(attachment.id))
		.all())
		proofs.set(a.dolActivityId, [
			...(proofs.get(a.dolActivityId) ?? []),
			{ id: a.id, fileName: a.fileName, mime: a.mime, size: a.size, createdAt: a.createdAt },
		]);
	const options = weekOptionsOf(db, week);
	const emails = emailsByEmployer(db, week);
	const summary = summarizeWeek([...logged, ...suggested], week, dol.required, options);
	return {
		week,
		deadline: deadlineState(today, week, summary.met),
		today,
		collapseRepeats: options.collapse,
		summary,
		refusedOffers: refusedOffers(db, week, dol.timeZone),
		rows: logged.map((r): DolLoggedRow => ({ ...r, attachments: proofs.get(r.id) ?? [] })),
		suggested: suggested.map((r) =>
			r.origin === 'email' ? { ...r, emails: emails.get(employerKey(r.employer)) ?? 1 } : r,
		),
		earlier,
		run: dolRun(db, today),
	};
}

/** /api/dol */
export function dolRoutes({ db, config, secrets, now }: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const today = () => todayIn(readSettings(db).dol.timeZone, new Date(clock()));
	const rowOf = (raw: string | undefined) => {
		const id = idOf(raw);
		return id === null
			? undefined
			: db.select().from(dolActivity).where(eq(dolActivity.id, id)).get();
	};
	const dir = uploadsDir(config.databasePath);

	app.get('/weeks/:date', (c) => {
		const date = isoDate.safeParse(c.req.param('date'));
		if (!date.success) return c.json(badRequest, 400);
		return c.json(weekView(db, date.data, clock()));
	});

	app.get('/weeks/:date/ws5.pdf', async (c) => {
		const date = isoDate.safeParse(c.req.param('date'));
		if (!date.success) return c.json(badRequest, 400);
		const week = weekOf(date.data);
		const pdf = await fillWs5(ws5Input(db, secrets, week));
		return download(c, pdf, 'application/pdf', `ws5-${week.end}.pdf`);
	});

	app.get('/export.csv', (c) => {
		const range = rangeOf(c);
		if (!range) return c.json(badRequest, 400);
		const csv = new TextEncoder().encode(
			toCsv(loggedBetween(db, range.from, range.to), readSettings(db).dol.timeZone),
		);
		return download(c, csv, 'text/csv; charset=utf-8', `dol-${range.from}-to-${range.to}.csv`);
	});

	// One WS5 per week (whole week) that has a logged row in range; log and proofs for the range.
	app.get('/packet.zip', async (c) => {
		const range = rangeOf(c);
		if (!range) return c.json(badRequest, 400);
		const rows = loggedBetween(db, range.from, range.to);
		const { timeZone } = readSettings(db).dol;
		const weeks = new Map(rows.map((r) => [weekOf(r.date).start, r.date]));
		const ws5s = [...weeks.values()].map((d) => ws5Input(db, secrets, weekOf(d)));
		const byId = new Map(rows.map((r) => [r.id, r]));
		const proofs = db
			.select()
			.from(attachment)
			.where(inArray(attachment.dolActivityId, [...byId.keys()]))
			.orderBy(asc(attachment.id))
			.all()
			.map((a) => ({
				id: a.id,
				row: byId.get(a.dolActivityId) as DolRow,
				fileName: a.fileName,
				read: () => readUpload(dir, a.storedName),
			}));
		return c.body(auditPacket(ws5s, rows, proofs, timeZone), 200, {
			'Content-Type': 'application/zip',
			'Content-Disposition': contentDisposition(`dol-packet-${range.from}-to-${range.to}.zip`),
			'X-Content-Type-Options': 'nosniff',
		});
	});

	app.put('/weeks/:start/collapse', async (c) => {
		const start = isoDate.safeParse(c.req.param('start'));
		const body = dolCollapseBody.safeParse(await c.req.json().catch(() => null));
		if (!start.success || !body.success || weekOf(start.data).start !== start.data)
			return c.json(badRequest, 400);
		const row = { weekStart: start.data, collapseRepeats: body.data.collapse };
		db.insert(dolWeek)
			.values(row)
			.onConflictDoUpdate({
				target: dolWeek.weekStart,
				set: { collapseRepeats: row.collapseRepeats },
			})
			.run();
		return c.json(row);
	});

	// Work reported on this week's certification: one activity toward the requirement, no row.
	app.put('/weeks/:start/work', async (c) => {
		const start = isoDate.safeParse(c.req.param('start'));
		const body = dolWorkBody.safeParse(await c.req.json().catch(() => null));
		if (!start.success || !body.success || weekOf(start.data).start !== start.data)
			return c.json(badRequest, 400);
		const row = { weekStart: start.data, reportedWork: body.data.worked };
		db.insert(dolWeek)
			.values(row)
			.onConflictDoUpdate({ target: dolWeek.weekStart, set: { reportedWork: row.reportedWork } })
			.run();
		return c.json(row);
	});

	// A manual entry is the user stating it happened: logged directly, never in the future.
	app.post('/', async (c) => {
		const body = dolManualInput.safeParse(await c.req.json().catch(() => null));
		if (
			!body.success ||
			body.data.date > today() ||
			!sectionFits(body.data.type, body.data.section) ||
			(body.data.type === 'other'
				? !otherOk({ ...body.data, origin: 'manual', method: '' })
				: !methodOk({ ...body.data, origin: 'manual' }))
		)
			return c.json(badRequest, 400);
		const row = db.transaction((tx) =>
			recordDol(tx, { ...body.data, state: 'logged', origin: 'manual' }, clock()),
		);
		if (!row) return c.json(conflict, 409);
		return c.json(row, 201);
	});

	app.patch('/:id', async (c) => {
		const row = rowOf(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		if (row.state !== 'logged') return c.json(conflict, 409);
		const patch = parsePatch(row, await c.req.json().catch(() => null));
		if (!patch.success || Object.keys(patch.data).length === 0) return c.json(badRequest, 400);
		if ((patch.data.date ?? row.date) > today()) return c.json(badRequest, 400);
		const updated = db.transaction((tx) => updateLogged(tx, row.id, patch.data, clock()));
		return updated ? c.json(updated) : c.json(notFound, 404);
	});

	app.post('/:id/confirm', async (c) => {
		const row = rowOf(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		if (row.state !== 'suggested' || isCancelledInterview(db, row)) return c.json(conflict, 409);
		const patch = parsePatch(row, await optionalJson(c));
		if (!patch.success) return c.json(badRequest, 400);
		// H2: it can only have happened by today.
		if ((patch.data.date ?? row.date) > today()) return c.json(badRequest, 400);
		const confirmed = confirmSuggested(db, row.id, patch.data, clock());
		return confirmed ? c.json(confirmed) : c.json(conflict, 409);
	});

	app.post('/:id/dismiss', (c) => {
		const row = rowOf(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		if (row.state !== 'suggested' || !dismissSuggested(db, row.id)) return c.json(conflict, 409);
		// A day's review suggestion would come back with the next decision that day.
		if (row.origin === 'review') dismissReviewDay(db, row.date);
		return c.body(null, 204);
	});

	app.delete('/:id', (c) => {
		const row = rowOf(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		const result = db.transaction((tx) => {
			if (row.state !== 'logged') return 'conflict';
			const proofs = tx
				.select({ n: count() })
				.from(attachment)
				.where(eq(attachment.dolActivityId, row.id))
				.get();
			if ((proofs?.n ?? 0) > 0) return 'conflict';
			return deleteLogged(tx, row.id, clock()) ? 'deleted' : 'conflict';
		});
		return result === 'deleted' ? c.body(null, 204) : c.json(conflict, 409);
	});

	// Exempt from the global 256 KB limit and JSON-only check (app.ts); multipart only, 10 MB max.
	app.post(
		'/:id/attachments',
		// The limit covers the whole multipart body; leave room for boundaries and part headers so a
		// file of exactly MAX_UPLOAD fits. The file itself is checked against MAX_UPLOAD below.
		bodyLimit({
			maxSize: MAX_UPLOAD + MULTIPART_OVERHEAD,
			onError: (c) => c.json({ error: 'too_large' }, 413),
		}),
		async (c) => {
			const row = rowOf(c.req.param('id'));
			if (!row) return c.json(notFound, 404);
			// Proof belongs to a logged record; a suggestion can still be dismissed.
			if (row.state !== 'logged') return c.json(conflict, 409);
			const form = await c.req.parseBody().catch(() => null);
			const file = form?.file;
			if (!(file instanceof File)) return c.json(badRequest, 400);
			if (file.size > MAX_UPLOAD) return c.json({ error: 'too_large' }, 413);
			const bytes = new Uint8Array(await file.arrayBuffer());
			const fileName = cleanFileName(file.name);
			const mime = checkUpload(fileName, file.type, bytes);
			if (!mime) return c.json(badRequest, 400);
			const storedName = saveUpload(dir, bytes);
			try {
				const saved = db
					.insert(attachment)
					.values({
						dolActivityId: row.id,
						fileName,
						mime,
						size: bytes.length,
						storedName,
						createdAt: clock(),
					})
					.returning()
					.get();
				return c.json(publicAttachment(saved), 201);
			} catch (err) {
				removeUpload(dir, storedName);
				throw err;
			}
		},
	);

	return app;
}

/** /api/attachments */
export function attachmentsRoutes({ db, config, now }: Deps) {
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const dir = uploadsDir(config.databasePath);
	const rowOf = (raw: string | undefined) => {
		const id = idOf(raw);
		return id === null
			? undefined
			: db.select().from(attachment).where(eq(attachment.id, id)).get();
	};

	app.get('/:id', (c) => {
		const row = rowOf(c.req.param('id'));
		const file = row && openUpload(dir, row.storedName);
		if (!row || !file) return c.json(notFound, 404);
		return c.body(file.stream, 200, {
			'Content-Type': row.mime,
			'Content-Length': String(file.size),
			'Content-Disposition': contentDisposition(row.fileName),
			'X-Content-Type-Options': 'nosniff',
		});
	});

	// Row (with its audit) first, then the file: a failed unlink leaves an orphan file, never a
	// row pointing at nothing.
	app.delete('/:id', (c) => {
		const id = idOf(c.req.param('id'));
		const removed =
			id === null
				? undefined
				: db.transaction((tx) => {
						const row = tx.delete(attachment).where(eq(attachment.id, id)).returning().get();
						if (row) writeAudit(tx, 'attachment.delete', row, clock());
						return row;
					});
		if (!removed) return c.json(notFound, 404);
		removeUpload(dir, removed.storedName);
		return c.body(null, 204);
	});

	return app;
}
