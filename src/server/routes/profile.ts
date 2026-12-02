import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
	aboutInput,
	type ContactImport,
	factCreate,
	factUpdate,
	importApply,
	resumeCompanyInput,
} from '../../shared/api.js';
import { aiErrorBody, aiErrorStatus, runAi } from '../ai/run.js';
import { profileFact } from '../db/schema.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { importFile, PDF_MAGIC, uploadLimit, ZIP_MAGIC } from '../http/upload.js';
import { diffImport } from '../profile/diff.js';
import { readLinkedInZip } from '../profile/linkedin.js';
import {
	deleteFact,
	getFact,
	insertFact,
	listCompanies,
	listFacts,
	mergeImported,
	setOnResumes,
	updateFact,
	upsertCompany,
} from '../profile/repo.js';
import {
	pdfText,
	RESUME_SYSTEM,
	resumeCompanies,
	resumeContact,
	resumeDrafts,
	resumePrompt,
	resumeSchema,
	untickUnfound,
} from '../profile/resume.js';
import { readSettings, writeSettingKey } from '../settings.js';

const MIN_RESUME_CHARS = 50;

/** The proposed contact fields whose saved value is empty: an import never overwrites one. */
function emptyFields(saved: Record<string, string | undefined>, found: ContactImport) {
	return Object.fromEntries(
		Object.entries(found).filter(([k, v]) => v?.trim() && !saved[k]?.trim()),
	) as ContactImport;
}

export function profileRoutes(deps: Deps) {
	const { db, now } = deps;
	const app = new Hono<AppEnv>();
	const clock = () => now?.() ?? Date.now();

	app.get('/', (c) => c.json({ facts: listFacts(db), companies: listCompanies(db) }));

	app.post('/facts', async (c) => {
		const body = factCreate.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { draft, parentId } = body.data;
		if (parentId !== undefined) {
			if (draft.kind !== 'bullet' || getFact(db, parentId)?.kind !== 'role')
				return c.json(badRequest, 400);
		}
		return c.json(insertFact(db, draft, 'manual', parentId ?? null, clock()), 201);
	});

	app.patch('/facts/:id', async (c) => {
		const id = idOf(c.req.param('id'));
		const body = factUpdate.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { draft, parentId } = body.data;
		if (parentId !== undefined) {
			// Only a bullet can be moved, and only to a role.
			const current = id === null ? undefined : getFact(db, id);
			if (
				current &&
				(current.kind !== 'bullet' ||
					draft.kind !== 'bullet' ||
					getFact(db, parentId)?.kind !== 'role')
			)
				return c.json(badRequest, 400);
		}
		const updated = id === null ? undefined : updateFact(db, id, draft, clock(), parentId);
		if (updated === 'bad_kind') return c.json(badRequest, 400);
		return updated ? c.json(updated) : c.json(notFound, 404);
	});

	// Use on resumes: this summary or headline becomes the base one, in place of the other.
	app.post('/facts/:id/use-on-resumes', (c) => {
		const id = idOf(c.req.param('id'));
		const fact = id === null ? undefined : getFact(db, id);
		if (id === null || !fact) return c.json(notFound, 404);
		if (fact.kind !== 'summary' && fact.kind !== 'headline') return c.json(badRequest, 400);
		setOnResumes(db, fact, clock());
		return c.json(getFact(db, id));
	});

	app.delete('/facts/:id', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null || !getFact(db, id)) return c.json(notFound, 404);
		deleteFact(db, id);
		return c.body(null, 204);
	});

	app.put('/about', async (c) => {
		const body = aboutInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const text = body.data.text.trim();
		db.transaction((tx) => {
			const existing = tx.select().from(profileFact).where(eq(profileFact.kind, 'about')).all();
			const [keep, ...extra] = existing;
			for (const f of extra) tx.delete(profileFact).where(eq(profileFact.id, f.id)).run();
			if (!text) {
				if (keep) tx.delete(profileFact).where(eq(profileFact.id, keep.id)).run();
			} else if (keep) {
				// Updated in place: a stable id keeps fit citations of the about fact valid.
				tx.update(profileFact)
					.set({ text, source: 'about_me', updatedAt: clock() })
					.where(eq(profileFact.id, keep.id))
					.run();
			} else insertFact(tx, { kind: 'about', text }, 'about_me', null, clock());
		});
		return c.json({ facts: listFacts(db), companies: listCompanies(db) });
	});

	app.put('/companies', async (c) => {
		const body = resumeCompanyInput.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		upsertCompany(db, body.data);
		return c.json({ facts: listFacts(db), companies: listCompanies(db) });
	});

	app.post('/import/apply', async (c) => {
		const body = importApply.safeParse(await c.req.json().catch(() => null));
		if (!body.success) return c.json(badRequest, 400);
		const { source, items, companies, contact } = body.data;
		const t = clock();
		db.transaction((tx) => {
			// key -> fact id/kind, for parent resolution; parents are handled before bullets.
			const resolved = new Map<string, { id: number; kind: string }>();
			const ordered = [...items].sort(
				(a, b) => Number(a.draft.kind === 'bullet') - Number(b.draft.kind === 'bullet'),
			);
			for (const it of ordered) {
				if (it.choice === 'skip') continue;
				if (it.existingId !== null) {
					const found = tx
						.select()
						.from(profileFact)
						.where(eq(profileFact.id, it.existingId))
						.get();
					if (!found || found.kind !== it.draft.kind) continue;
					resolved.set(it.key, { id: found.id, kind: found.kind });
					// The diff matches an unchanged bullet across roles (a renamed role reads as a new
					// one). A resume defines where each bullet sits, so move it under the role the
					// resume puts it in; otherwise the rebuilt base drops it with its old role. A bullet
					// they placed or edited by hand (manual) stays where they put it.
					const imported = found.source !== 'manual' && found.source !== 'about_me';
					if (source === 'resume_pdf' && found.kind === 'bullet' && imported) {
						const target =
							it.parentId ?? (it.parentKey !== null ? resolved.get(it.parentKey) : undefined)?.id;
						const parent =
							target === undefined
								? undefined
								: tx.select().from(profileFact).where(eq(profileFact.id, target)).get();
						if (parent?.kind === 'role' && parent.id !== found.parentId)
							tx.update(profileFact)
								.set({ parentId: parent.id, updatedAt: t })
								.where(eq(profileFact.id, found.id))
								.run();
					}
					if (it.choice === 'incoming' && found.source !== 'manual' && found.source !== 'about_me')
						mergeImported(tx, found, it.draft, source, t);
					continue;
				}
				if (it.choice !== 'incoming') continue;
				let parentId: number | null = null;
				if (it.draft.kind === 'bullet' && it.parentId != null) {
					const parent = tx.select().from(profileFact).where(eq(profileFact.id, it.parentId)).get();
					if (parent?.kind !== 'role') continue;
					parentId = parent.id;
				} else if (it.draft.kind === 'bullet' && it.parentKey !== null) {
					const parent = resolved.get(it.parentKey);
					if (parent?.kind !== 'role') continue;
					parentId = parent.id;
				}
				const row = insertFact(tx, it.draft, source, parentId, t);
				resolved.set(it.key, { id: row.id, kind: row.kind });
			}
			if (source === 'resume_pdf') {
				// Base order follows the request, not the parents-first order used above.
				const ids: number[] = [];
				for (const it of items) {
					const r = it.choice === 'skip' ? undefined : resolved.get(it.key);
					if (r && !ids.includes(r.id)) ids.push(r.id);
				}
				tx.update(profileFact).set({ base: false, basePosition: null }).run();
				ids.forEach((id, i) => {
					tx.update(profileFact)
						.set({ base: true, basePosition: i + 1 })
						.where(eq(profileFact.id, id))
						.run();
				});
			}
			// A blank field says nothing about the company: it never clears a saved value.
			const given = (s: string | undefined) => (s?.trim() ? s : undefined);
			for (const co of companies)
				upsertCompany(tx, {
					name: co.name,
					location: given(co.location),
					positioning: given(co.positioning),
				});
			if (contact) {
				const saved = readSettings(tx).contact;
				const fill = emptyFields(saved, contact);
				if (Object.keys(fill).length) writeSettingKey(tx, 'contact', { ...saved, ...fill }, t);
			}
		});
		return c.json({ facts: listFacts(db), companies: listCompanies(db) });
	});

	// Exempt from the global 256 KB limit and JSON-only check (app.ts); multipart only, 10 MB max.
	// Uploads are read in memory and never written to disk; nothing is saved until /import/apply.
	app.post('/import/resume', uploadLimit, async (c) => {
		const bytes = await importFile(c, '.pdf', PDF_MAGIC);
		if (bytes instanceof Response) return bytes;
		const text = await pdfText(bytes).catch(() => null);
		if (text === null || text.replace(/\s/g, '').length < MIN_RESUME_CHARS)
			return c.json({ error: 'bad_file' }, 400);
		const res = await runAi(deps, 'profile_import', {
			system: RESUME_SYSTEM,
			prompt: resumePrompt(text),
			schema: resumeSchema,
		});
		if (!res.ok) return c.json(aiErrorBody(res), aiErrorStatus(res.error));
		const items = untickUnfound(
			diffImport(listFacts(db), 'resume_pdf', resumeDrafts(res.data)),
			text,
		);
		const saved = listCompanies(db);
		const companies = resumeCompanies(res.data).map((co) => ({
			name: co.name,
			location: co.location ?? null,
			positioning: co.positioning ?? null,
			existing: saved.find((s) => s.name.toLowerCase() === co.name.toLowerCase()) ?? null,
		}));
		const contact = emptyFields(readSettings(db).contact, resumeContact(res.data));
		return c.json({
			source: 'resume_pdf',
			items,
			companies,
			contact: Object.keys(contact).length ? contact : null,
		});
	});

	// No AI: the LinkedIn export CSVs are read directly in code.
	app.post('/import/linkedin', uploadLimit, async (c) => {
		const bytes = await importFile(c, '.zip', ZIP_MAGIC);
		if (bytes instanceof Response) return bytes;
		const drafts = readLinkedInZip(bytes);
		if (drafts === null) return c.json({ error: 'bad_file' }, 400);
		const items = diffImport(listFacts(db), 'linkedin_export', drafts);
		return c.json({ source: 'linkedin_export', items, companies: [] });
	});

	return app;
}
