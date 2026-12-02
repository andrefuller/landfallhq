import { isDeepStrictEqual } from 'node:util';
import { and, eq, isNull, or } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { MAX_UPLOAD, MULTIPART_OVERHEAD } from '../../shared/api.js';
import { application, company, draft, job, tailoredDocVersion } from '../db/schema.js';
import '../docs/all-kinds.js';
import { DOC_KINDS, type DocKindSpec } from '../docs/kinds.js';
import {
	checkUpload,
	contentDisposition,
	openUpload,
	removeUpload,
	saveUpload,
	uploadsDir,
} from '../dol/files.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { readSettings } from '../settings.js';
import { pdfFileName } from '../tailor/render.js';
import { findVersion, saveVersion, type VersionRow } from '../tailor/versions.js';

// The content is checked against its kind's schema once the version (and so its kind) is found.
const saveBody = z.object({ content: z.unknown() }).strict();
const approveBody = z.object({ content: z.unknown().optional() }).strict();
const uploadLimit = bodyLimit({
	maxSize: MAX_UPLOAD + MULTIPART_OVERHEAD,
	onError: (c) => c.json({ error: 'too_large' }, 413),
});

/** /api/versions/:id: a tailored document version of any registered kind (spec M3 §7). */
export function versionsRoutes(deps: Deps) {
	const { db, now, config } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();
	const dir = uploadsDir(config.databasePath);
	/** Versions whose PDF is being made now: a second tap gets 409, not a second Chromium render. */
	const rendering = new Set<number>();
	/** The version and its kind's spec; undefined for an unknown id or an unregistered kind. */
	const find = (raw: string | undefined) => {
		const id = idOf(raw);
		const found = id === null ? undefined : findVersion(db, id);
		const spec = found && DOC_KINDS[found.kind];
		return found && spec ? { ...found, spec } : undefined;
	};
	/** A version of a kind that has PDFs. */
	const findPdf = (raw: string | undefined) => {
		const found = find(raw);
		return found?.spec.pdf ? { ...found, pdf: found.spec.pdf } : undefined;
	};
	/** A version reread after an update; null if it was deleted meanwhile (as viewVersion was). */
	const view = (spec: DocKindSpec, id: number, jobId: number, at: number) => {
		const row = findVersion(db, id)?.row;
		return row ? spec.view(db, row, jobId, at) : null;
	};

	/**
	 * PDFs only from an approved version that still passes the H1 check on current facts (R16):
	 * facts can change after approval. The error Response, or null to go ahead.
	 */
	const pdfRefusal = (
		c: Context<AppEnv>,
		{ row, jobId, spec }: { row: VersionRow; jobId: number; spec: DocKindSpec },
		at: number,
	) => {
		if (row.approvedAt === null) return c.json({ error: 'not_approved' }, 409);
		const { blocking, review } = spec.blocking(db, jobId, row.content, at);
		if (blocking > 0) return c.json({ error: 'blocked', review }, 409);
		// Its snapshot claims something the profile no longer has: approve it again first.
		return spec.stale?.(db, jobId, row) ? c.json({ error: 'profile_changed' }, 409) : null;
	};

	/**
	 * A version an application pinned, or attached to a draft they sent: its PDF is what was sent,
	 * so it is never replaced (Copilot, PR #2). Checked before rendering and again just before
	 * storing.
	 */
	const sent = (versionId: number) =>
		db
			.select({ id: application.id })
			.from(application)
			.where(
				or(eq(application.resumeVersionId, versionId), eq(application.coverVersionId, versionId)),
			)
			.get() !== undefined ||
		db
			.select({ id: draft.id })
			.from(draft)
			.where(and(eq(draft.resumeVersionId, versionId), eq(draft.state, 'sent')))
			.get() !== undefined;
	const sentRefusal = (c: Context<AppEnv>) => c.json({ error: 'pdf_sent' }, 409);

	/**
	 * Stores `bytes` as the version's PDF, replacing (and then deleting) any earlier one; null when
	 * that version is gone. A render can outlive its job: deleting the job cascades the version,
	 * and SQLite may give its id (and its document's id) to new rows, even within the same
	 * millisecond, so the row is matched on its never-reused uid in one transaction. A stale
	 * render never touches the new version or its file.
	 */
	const storePdf = (
		{ row, jobId, spec }: { row: VersionRow; jobId: number; spec: DocKindSpec },
		bytes: Uint8Array,
		source: 'gotenberg' | 'upload',
	) => {
		const pdfStoredName = saveUpload(dir, bytes);
		// A row with no uid (none after migration 0013) never matches: the render is dropped.
		const same = and(eq(tailoredDocVersion.id, row.id), eq(tailoredDocVersion.uid, row.uid ?? ''));
		const before = db.transaction((tx) => {
			const current = tx.select().from(tailoredDocVersion).where(same).get();
			if (!current) return undefined;
			tx.update(tailoredDocVersion).set({ pdfStoredName, pdfSource: source }).where(same).run();
			return current.pdfStoredName;
		});
		if (before === undefined) {
			removeUpload(dir, pdfStoredName);
			return null;
		}
		if (before) removeUpload(dir, before);
		return view(spec, row.id, jobId, clock());
	};

	app.get('/:id', (c) => {
		const found = find(c.req.param('id'));
		return found
			? c.json(found.spec.view(db, found.row, found.jobId, clock()))
			: c.json(notFound, 404);
	});

	// The Preview and the print fallback: any version, watermarked until approved, and again
	// once facts changed so its review blocks or its snapshot no longer matches the profile (R16
	// at print time, ruling R23).
	app.get('/:id/print', async (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json(notFound, 404);
		const { row, jobId, spec } = found;
		const at = clock();
		const draft =
			row.approvedAt === null ||
			spec.blocking(db, jobId, row.content, at).blocking > 0 ||
			!!spec.stale?.(db, jobId, row);
		const html = await spec.html(db, jobId, row, {
			draft,
			assetBase: '/api/resume-assets/',
			now: at,
		});
		return html === null ? c.json(notFound, 404) : c.html(html);
	});

	// The checks come first, so an unapproved version is 409 whatever its print page would do,
	// then the print page and the PDF are both made inside the rendering guard.
	app.post('/:id/pdf', async (c) => {
		const found = findPdf(c.req.param('id'));
		if (!found) return c.json(notFound, 404);
		const { row, jobId, spec, pdf } = found;
		const at = clock();
		const refusal = pdfRefusal(c, found, at);
		if (refusal) return refusal;
		if (sent(row.id)) return sentRefusal(c);
		if (!deps.pdf) return c.json({ error: 'pdf_unavailable' }, 503);
		if (rendering.has(row.id)) return c.json({ error: 'conflict' }, 409);
		rendering.add(row.id);
		let bytes: Uint8Array;
		try {
			// Gotenberg gets the document and its assets as files (relative URLs), never the app's
			// URLs. A version that can't be printed (no base resume) is 404.
			const html = await spec.html(db, jobId, row, { draft: false, assetBase: '', now: at });
			if (html === null) return c.json(notFound, 404);
			bytes = await deps.pdf.render(html, await pdf.assets());
		} catch (e) {
			console.error(`PDF render failed: ${e instanceof Error ? e.message : 'unknown error'}`);
			return c.json({ error: 'pdf_unavailable' }, 503);
		} finally {
			rendering.delete(row.id);
		}
		// Submitted while rendering: keep the sent one.
		if (sent(row.id)) return sentRefusal(c);
		const stored = storePdf(found, bytes, 'gotenberg');
		return stored ? c.json(stored) : c.json(notFound, 404);
	});

	// The fallback: Print → Save as PDF from the print page, then upload it here. Exempt from the
	// 256 KB JSON limit (isUpload); multipart only, 10 MB max, PDF magic bytes.
	app.post('/:id/pdf/upload', uploadLimit, async (c) => {
		const found = findPdf(c.req.param('id'));
		if (!found) return c.json(notFound, 404);
		const refusal = pdfRefusal(c, found, clock());
		if (refusal) return refusal;
		if (sent(found.row.id)) return sentRefusal(c);
		const form = await c.req.parseBody().catch(() => null);
		const file = form?.file;
		if (!(file instanceof File)) return c.json(badRequest, 400);
		if (file.size > MAX_UPLOAD) return c.json({ error: 'too_large' }, 413);
		const bytes = new Uint8Array(await file.arrayBuffer());
		if (checkUpload(file.name, file.type, bytes) !== 'application/pdf')
			return c.json({ error: 'bad_file' }, 400);
		// Submitted while the file was being read: keep the sent one.
		if (sent(found.row.id)) return sentRefusal(c);
		const stored = storePdf(found, bytes, 'upload');
		return stored ? c.json(stored) : c.json(notFound, 404);
	});

	app.get('/:id/pdf', (c) => {
		const found = findPdf(c.req.param('id'));
		const stored = found?.row.pdfStoredName;
		const file = stored ? openUpload(dir, stored) : null;
		if (!found || !file) return c.json(notFound, 404);
		const at = db
			.select({ name: company.name })
			.from(job)
			.innerJoin(company, eq(company.id, job.companyId))
			.where(eq(job.id, found.jobId))
			.get();
		return c.body(file.stream, 200, {
			'Content-Type': 'application/pdf',
			'Content-Length': String(file.size),
			'Content-Disposition': contentDisposition(
				pdfFileName(readSettings(db).contact.name, at?.name ?? '', found.pdf.label),
			),
			'X-Content-Type-Options': 'nosniff',
		});
	});

	// An unknown id is 404 whatever the body: the content's schema depends on the version's kind.
	app.post('/:id/save', async (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json(notFound, 404);
		const body = saveBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const content = found.spec.content.safeParse(body.data.content);
		if (!content.success) return c.json(badRequest, 400);
		const row = saveVersion(db, found.jobId, found.kind, content.data, 'edit', { now: clock() });
		return c.json(found.spec.view(db, row, found.jobId, clock()));
	});

	// The H1 gate: the review is recomputed here from current facts, never taken from the client.
	app.post('/:id/approve', async (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json(notFound, 404);
		const body = approveBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { jobId, kind, spec } = found;
		let content: unknown;
		if (body.data.content !== undefined) {
			const parsed = spec.content.safeParse(body.data.content);
			if (!parsed.success) return c.json(badRequest, 400);
			content = parsed.data;
		}
		const at = clock();
		let row =
			content === undefined || isDeepStrictEqual(content, found.row.content)
				? found.row
				: saveVersion(db, jobId, kind, content, 'edit', { now: at });
		// "Approve again": an approved version whose profile changed since gets a fresh copy,
		// approved below with a new snapshot; the old one keeps showing what it showed.
		if (row.approvedAt !== null && spec.stale?.(db, jobId, row))
			row = saveVersion(db, jobId, kind, row.content, 'edit', { now: at });
		if (row.approvedAt !== null) return c.json(spec.view(db, row, jobId, at));
		const { blocking, review } = spec.blocking(db, jobId, row.content, at);
		if (blocking > 0) return c.json({ error: 'blocked', review }, 409);
		// What it renders from is kept with the approval, so later profile or contact edits don't
		// change what was approved and sent.
		db.update(tailoredDocVersion)
			.set({ approvedAt: at, renderSnapshot: spec.snapshot(db, jobId, row, at) })
			.where(and(eq(tailoredDocVersion.id, row.id), isNull(tailoredDocVersion.approvedAt)))
			.run();
		return c.json(view(spec, row.id, jobId, at));
	});

	app.post('/:id/restore', (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json(notFound, 404);
		const row = saveVersion(db, found.jobId, found.kind, found.row.content, 'restore', {
			now: clock(),
			restoredFrom: found.row.n,
		});
		return c.json(found.spec.view(db, row, found.jobId, clock()));
	});

	return app;
}
