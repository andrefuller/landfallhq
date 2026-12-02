import { and, eq, sql } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
	type CompanyDetail,
	companyPatch,
	docColorFromLogoBody,
	logoUrlBody,
	MULTIPART_OVERHEAD,
} from '../../shared/api.js';
import { runInBackground } from '../ai/run.js';
import { enrichCompany } from '../companies/enrich.js';
import { suggestWebsites } from '../companies/evidence.js';
import { logosDir, logoUrl, MAX_LOGO, removeLogo, storeLogo } from '../companies/logo.js';
import { company } from '../db/schema.js';
import { readUpload } from '../dol/files.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { safeFetch } from '../net/safe-fetch.js';

const toDetail = (r: typeof company.$inferSelect): CompanyDetail => ({
	id: r.id,
	name: r.name,
	website: r.website,
	websiteSource: r.websiteSource,
	size: r.size,
	industry: r.industry,
	description: r.description,
	editedFields: r.editedFields,
	logoUrl: logoUrl(r.id, r.logoStoredName, r.logoUpdatedAt),
	logoSupplied: r.editedFields.includes('logo'),
	docColor: r.docColor,
	fetchedAt: r.fetchedAt,
	fetchError: r.fetchError,
});

export function companiesRoutes(deps: Deps) {
	const { db } = deps;
	const app = new Hono<AppEnv>();
	const find = (raw: string | undefined) => {
		const id = idOf(raw);
		return id === null ? undefined : db.select().from(company).where(eq(company.id, id)).get();
	};
	/** Stores supplied bytes (the company is re-read after the await), then answers with the detail. */
	const supply = (c: Context<AppEnv>, bytes: Uint8Array) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		if (storeLogo(deps, row.id, bytes) === 'bad_file') return c.json({ error: 'bad_file' }, 400);
		const fresh = find(c.req.param('id'));
		return fresh ? c.json(toDetail(fresh)) : c.json(notFound, 404);
	};

	app.get('/:id', (c) => {
		const row = find(c.req.param('id'));
		return row ? c.json(toDetail(row)) : c.json(notFound, 404);
	});

	app.patch('/:id', async (c) => {
		if (!find(c.req.param('id'))) return c.json(notFound, 404);
		const body = companyPatch.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const d = body.data;
		// Read and write in one transaction after the await, so an overlapping change (another edit,
		// a logo upload) isn't lost when edited_fields is rewritten.
		const id = idOf(c.req.param('id')) ?? 0;
		const out = db.transaction((tx) => {
			const row = tx.select().from(company).where(eq(company.id, id)).get();
			if (!row) return 'not_found' as const;
			if (d.name !== undefined) {
				const clash = tx
					.select({ id: company.id })
					.from(company)
					.where(sql`lower(${company.name}) = lower(${d.name}) and ${company.id} != ${row.id}`)
					.get();
				if (clash) return 'conflict' as const;
			}
			const set: Partial<typeof company.$inferInsert> = {};
			if (d.name !== undefined) set.name = d.name;
			const edited = new Set(row.editedFields);
			for (const f of ['size', 'industry', 'description', 'docColor'] as const)
				if (d[f] !== undefined) {
					set[f] = d[f];
					edited.add(f);
				}
			set.editedFields = [...edited];
			const websiteChanged = d.website !== undefined && d.website !== row.website;
			if (websiteChanged) {
				set.website = d.website;
				set.websiteSource = d.website === null ? null : 'manual';
			}
			const updated = tx.update(company).set(set).where(eq(company.id, id)).returning().get();
			return { updated, enrich: websiteChanged && d.website !== null };
		});
		if (out === 'not_found') return c.json(notFound, 404);
		if (out === 'conflict') return c.json({ error: 'conflict' }, 409);
		if (out.enrich) runInBackground(deps)(() => enrichCompany(deps, id));
		return c.json(toDetail(out.updated));
	});

	// What the web read from the logo; a color you set wins.
	app.post('/:id/doc-color-from-logo', async (c) => {
		if (!find(c.req.param('id'))) return c.json(notFound, 404);
		const body = docColorFromLogoBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const id = idOf(c.req.param('id')) ?? 0;
		db.update(company)
			.set({ docColor: body.data.color })
			.where(
				and(
					eq(company.id, id),
					sql`not exists (select 1 from json_each(${company.editedFields}) where value = 'docColor')`,
				),
			)
			.run();
		const fresh = find(c.req.param('id'));
		return fresh ? c.json(toDetail(fresh)) : c.json(notFound, 404);
	});

	app.post('/:id/refresh', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		if (!row.website) return c.json({ error: 'no_website' }, 409);
		await enrichCompany(deps, row.id);
		const fresh = find(c.req.param('id'));
		return fresh ? c.json(toDetail(fresh)) : c.json(notFound, 404);
	});

	app.post('/:id/suggest-website', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		return c.json({ suggestions: suggestWebsites(db, row.id) });
	});

	// Exempt from the global 256 KB limit and JSON-only check (app.ts); multipart only, 512 KB max.
	app.post(
		'/:id/logo',
		bodyLimit({
			maxSize: MAX_LOGO + MULTIPART_OVERHEAD,
			onError: (c) => c.json({ error: 'too_large' }, 413),
		}),
		async (c) => {
			if (!find(c.req.param('id'))) return c.json(notFound, 404);
			const form = await c.req.parseBody().catch(() => null);
			const file = form?.file;
			if (!(file instanceof File)) return c.json(badRequest, 400);
			if (file.size > MAX_LOGO) return c.json({ error: 'too_large' }, 413);
			return supply(c, new Uint8Array(await file.arrayBuffer()));
		},
	);

	app.post('/:id/logo-url', async (c) => {
		if (!find(c.req.param('id'))) return c.json(notFound, 404);
		const body = logoUrlBody.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const res = await (deps.fetch ?? safeFetch)(body.data.url, {
			maxBytes: MAX_LOGO,
			accept: 'image/*',
		});
		if (!res.ok)
			return res.reason === 'too_large'
				? c.json({ error: 'too_large' }, 413)
				: c.json({ error: 'fetch_failed' }, 422);
		return supply(c, res.bytes);
	});

	app.delete('/:id/logo', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		removeLogo(deps, row.id);
		const fresh = find(c.req.param('id'));
		return fresh ? c.json(toDetail(fresh)) : c.json(notFound, 404);
	});

	app.get('/:id/logo', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json(notFound, 404);
		const bytes =
			row.logoStoredName && row.logoMime
				? readUpload(logosDir(deps.config.databasePath), row.logoStoredName)
				: null;
		if (!bytes || !row.logoMime) return c.json(notFound, 404);
		return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
			'Content-Type': row.logoMime,
			'X-Content-Type-Options': 'nosniff',
			'Content-Disposition': 'inline',
			'Content-Security-Policy': "default-src 'none'",
		});
	});

	return app;
}
