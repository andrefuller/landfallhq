import { and, asc, eq, ne } from 'drizzle-orm';
import type { FactDraft, FactRow, FactSource, ResumeCompanyRow } from '../../shared/api.js';
import type { Db } from '../db/client.js';
import { profileFact, resumeCompany } from '../db/schema.js';

export function listFacts(db: Db): FactRow[] {
	return db.select().from(profileFact).orderBy(asc(profileFact.id)).all();
}

export function listCompanies(db: Db): ResumeCompanyRow[] {
	return db.select().from(resumeCompany).orderBy(asc(resumeCompany.id)).all();
}

/**
 * Create or update a company's layout details, matched by name ignoring case. Compared in
 * JavaScript: SQLite's lower() folds only ASCII, so "Élan" and "élan" wouldn't match. A blank
 * value is stored as null (it clears the field); an absent one leaves it alone.
 */
export function upsertCompany(
	db: Pick<Db, 'select' | 'insert' | 'update'>,
	co: { name: string; location?: string; positioning?: string },
): void {
	const name = co.name.toLowerCase();
	const found = db
		.select()
		.from(resumeCompany)
		.all()
		.find((c) => c.name.toLowerCase() === name);
	const value = (s: string) => (s.trim() ? s : null);
	const set = {
		...(co.location !== undefined && { location: value(co.location) }),
		...(co.positioning !== undefined && { positioning: value(co.positioning) }),
	};
	if (!found)
		db.insert(resumeCompany)
			.values({ name: co.name, ...set })
			.run();
	else if (Object.keys(set).length)
		db.update(resumeCompany).set(set).where(eq(resumeCompany.id, found.id)).run();
}

export function getFact(db: Db, id: number): FactRow | undefined {
	return db.select().from(profileFact).where(eq(profileFact.id, id)).get();
}

const columns = (d: FactDraft) => ({
	kind: d.kind,
	company: d.company ?? null,
	title: d.title ?? null,
	text: d.text ?? null,
	startYear: d.startYear ?? null,
	startMonth: d.startMonth ?? null,
	endYear: d.endYear ?? null,
	endMonth: d.endMonth ?? null,
	isCurrent: d.isCurrent ?? null,
	groupLabel: d.groupLabel ?? null,
	location: d.location ?? null,
	onlyWhenRelevant: d.kind === 'role' && d.onlyWhenRelevant === true,
});

export function insertFact(
	db: Pick<Db, 'insert'>,
	draft: FactDraft,
	source: FactSource,
	parentId: number | null,
	now: number,
): FactRow {
	return db
		.insert(profileFact)
		.values({
			...columns(draft),
			parentId,
			source,
			handMade: source === 'manual',
			createdAt: now,
			updatedAt: now,
		})
		.returning()
		.get();
}

/** Full replace of a fact's content. An edit makes it `manual`, so re-imports leave it alone. */
export function updateFact(
	db: Db,
	id: number,
	draft: FactDraft,
	now: number,
	parentId?: number | null,
): FactRow | undefined | 'bad_kind' {
	const current = getFact(db, id);
	if (current && current.kind !== draft.kind) {
		const hasChildren = !!db
			.select({ id: profileFact.id })
			.from(profileFact)
			.where(eq(profileFact.parentId, id))
			.limit(1)
			.get();
		if (hasChildren || (current.kind === 'bullet' && current.parentId !== null)) return 'bad_kind';
	}
	return db
		.update(profileFact)
		.set({
			...columns(draft),
			...(parentId === undefined ? {} : { parentId }),
			source: 'manual',
			updatedAt: now,
		})
		.where(eq(profileFact.id, id))
		.returning()
		.get();
}

/**
 * Makes this summary or headline the one tailoring starts from: on the base resume, in the
 * place the previous one held; the others of its kind stay on the profile, off the base.
 */
export function setOnResumes(db: Db, fact: FactRow, now: number): void {
	db.transaction((tx) => {
		const was = tx
			.select({ position: profileFact.basePosition })
			.from(profileFact)
			.where(and(eq(profileFact.kind, fact.kind), eq(profileFact.base, true)))
			.get();
		tx.update(profileFact)
			.set({ base: false, basePosition: null })
			.where(and(eq(profileFact.kind, fact.kind), ne(profileFact.id, fact.id)))
			.run();
		tx.update(profileFact)
			.set({ base: true, basePosition: was?.position ?? fact.basePosition ?? 0, updatedAt: now })
			.where(eq(profileFact.id, fact.id))
			.run();
	});
}

export function deleteFact(db: Db, id: number): void {
	db.delete(profileFact).where(eq(profileFact.id, id)).run();
}

export function hasProfile(db: Db): boolean {
	return !!db
		.select({ id: profileFact.id })
		.from(profileFact)
		.where(ne(profileFact.kind, 'about'))
		.limit(1)
		.get();
}

const ym = (year: number | null, month: number | null) =>
	year === null ? '' : month === null ? `${year}` : `${year}-${String(month).padStart(2, '0')}`;

function roleDates(f: FactRow): string {
	const start = ym(f.startYear, f.startMonth);
	if (!start) return '';
	const end = f.isCurrent ? 'present' : ym(f.endYear, f.endMonth);
	return ` (${end ? `${start}–${end}` : start})`;
}

function describe(f: FactRow): string {
	const text = f.text ?? '';
	switch (f.kind) {
		case 'role':
			return `${f.title ?? ''}${f.company ? ` at ${f.company}` : ''}${roleDates(f)}`;
		case 'education':
			return `${f.title ?? ''}${f.company ? ` at ${f.company}` : ''}${text ? ` (${text})` : ''}`;
		case 'project':
			return `${f.title ?? ''}${text ? ` — ${text}` : ''}`;
		default:
			return text;
	}
}

/** One line per fact for AI prompts: `[id] kind: …`, bullets indented under their role. */
export function factsForPrompt(db: Db): string {
	const facts = listFacts(db);
	const line = (f: FactRow, indent: string) => `${indent}[${f.id}] ${f.kind}: ${describe(f)}`;
	const roleIds = new Set(facts.filter((f) => f.kind === 'role').map((f) => f.id));
	const lines: string[] = [];
	const orphans: string[] = [];
	for (const f of facts) {
		if (f.parentId !== null && roleIds.has(f.parentId)) continue;
		if (f.kind === 'bullet') {
			orphans.push(line(f, ''));
			continue;
		}
		lines.push(line(f, ''));
		if (f.kind === 'role')
			for (const b of facts) if (b.parentId === f.id) lines.push(line(b, '  '));
	}
	return [...lines, ...orphans].join('\n');
}

/**
 * Merge an import's defined fields into an existing fact and take the incoming source.
 * A year change without an incoming month clears the stale month.
 */
export function mergeImported(
	db: Pick<Db, 'update'>,
	existing: FactRow,
	draft: FactDraft,
	source: FactSource,
	now: number,
): void {
	const set: Partial<typeof profileFact.$inferInsert> = { source, updatedAt: now };
	if (draft.text !== undefined) set.text = draft.text;
	if (draft.company !== undefined) set.company = draft.company;
	if (draft.title !== undefined) set.title = draft.title;
	if (draft.isCurrent !== undefined) set.isCurrent = draft.isCurrent;
	if (draft.groupLabel !== undefined) set.groupLabel = draft.groupLabel;
	if (draft.location !== undefined) set.location = draft.location;
	if (draft.startYear !== undefined) {
		set.startYear = draft.startYear;
		set.startMonth =
			draft.startMonth ?? (draft.startYear === existing.startYear ? existing.startMonth : null);
	}
	if (draft.endYear !== undefined) {
		set.endYear = draft.endYear;
		set.endMonth =
			draft.endMonth ?? (draft.endYear === existing.endYear ? existing.endMonth : null);
	}
	db.update(profileFact).set(set).where(eq(profileFact.id, existing.id)).run();
}
