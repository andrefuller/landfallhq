// Every tailored document version is kept (spec M3 §7), numbered per job and kind. A version is
// never modified after it is saved, except to stamp its approval and attach its PDF; edits and
// restores save a new one.

import { and, desc, eq, max } from 'drizzle-orm';
import type { FactRow } from '../../shared/api.js';
import type {
	BaseChoices,
	BaseResume,
	DocKind,
	Resume,
	ResumeReview,
	TailoredResume,
	VersionSummary,
	VersionView,
} from '../../shared/resume.js';
import type { Db } from '../db/client.js';
import { tailoredDoc, tailoredDocVersion } from '../db/schema.js';
import { accentFor } from '../docs/job-text.js';
import { listFacts } from '../profile/repo.js';
import { buildBase, toResume } from './base.js';
import { checkContext } from './check.js';
import { buildReview, tailoredForRender } from './tailor.js';

export type VersionRow = typeof tailoredDocVersion.$inferSelect;
type Cause = VersionRow['cause'];

/** With no base resume nothing can be cited: the review blocks (the headline is not allowed). */
const EMPTY_BASE: BaseResume = {
	identity: {
		name: '',
		title: '',
		location: '',
		email: '',
		website: '',
		websiteUrl: '',
		linkedin: '',
		linkedinUrl: '',
	},
	headline: null,
	headlineOptions: [],
	summary: null,
	roles: [],
	companies: {},
	skillGroups: [],
	education: [],
	projects: [],
	candidates: [],
};

const reviewWith = (
	db: Db,
	base: BaseResume,
	content: TailoredResume,
	now: number,
	facts = listFacts(db),
) => buildReview(base, content, checkContext(facts, new Date(now)));

/** The review of `content` against the current profile facts (`facts`, if already read). */
export function reviewNow(
	db: Db,
	content: TailoredResume,
	now: number,
	facts?: FactRow[],
): ResumeReview {
	return reviewWith(db, buildBase(db) ?? EMPTY_BASE, content, now, facts);
}

/** The headline options and base summary of `base` (empty with no base resume). */
export const choicesOf = (base: BaseResume | null): BaseChoices => ({
	headlineOptions: base?.headlineOptions ?? [],
	baseSummary: base?.summary ?? null,
});

export function saveVersion(
	db: Db,
	jobId: number,
	kind: DocKind,
	content: unknown,
	cause: Cause,
	meta: { now: number; restoredFrom?: number; provider?: string; model?: string },
): VersionRow {
	return db.transaction((tx) => {
		const doc =
			tx
				.select()
				.from(tailoredDoc)
				.where(and(eq(tailoredDoc.jobId, jobId), eq(tailoredDoc.kind, kind)))
				.get() ??
			tx.insert(tailoredDoc).values({ jobId, kind, createdAt: meta.now }).returning().get();
		const last = tx
			.select({ n: max(tailoredDocVersion.n) })
			.from(tailoredDocVersion)
			.where(eq(tailoredDocVersion.docId, doc.id))
			.get();
		return tx
			.insert(tailoredDocVersion)
			.values({
				docId: doc.id,
				n: (last?.n ?? 0) + 1,
				content,
				cause,
				restoredFrom: meta.restoredFrom ?? null,
				provider: meta.provider ?? null,
				model: meta.model ?? null,
				createdAt: meta.now,
			})
			.returning()
			.get();
	});
}

/** What every kind's view and the versions list show of a version. */
export const versionSummary = (r: VersionRow, kind: DocKind): VersionSummary => ({
	id: r.id,
	kind,
	n: r.n,
	cause: r.cause,
	restoredFrom: r.restoredFrom,
	createdAt: r.createdAt,
	approvedAt: r.approvedAt,
	hasPdf: r.pdfStoredName !== null,
});

const versionsOf = (db: Db, jobId: number, kind: DocKind) =>
	db
		.select({ v: tailoredDocVersion })
		.from(tailoredDocVersion)
		.innerJoin(tailoredDoc, eq(tailoredDoc.id, tailoredDocVersion.docId))
		.where(and(eq(tailoredDoc.jobId, jobId), eq(tailoredDoc.kind, kind)))
		.orderBy(desc(tailoredDocVersion.n));

/** The job's versions of `kind`, newest first. */
export function listVersions(db: Db, jobId: number, kind: DocKind): VersionSummary[] {
	return versionsOf(db, jobId, kind)
		.all()
		.map(({ v }) => versionSummary(v, kind));
}

/** The job's newest version of `kind`, or undefined. */
export function latestVersion(db: Db, jobId: number, kind: DocKind): VersionRow | undefined {
	return versionsOf(db, jobId, kind).limit(1).get()?.v;
}

/** A version of any kind, with its job and kind, or undefined. */
export function findVersion(
	db: Pick<Db, 'select'>,
	id: number,
): { row: VersionRow; jobId: number; kind: DocKind } | undefined {
	const found = db
		.select({ row: tailoredDocVersion, jobId: tailoredDoc.jobId, kind: tailoredDoc.kind })
		.from(tailoredDocVersion)
		.innerJoin(tailoredDoc, eq(tailoredDoc.id, tailoredDocVersion.docId))
		.where(eq(tailoredDocVersion.id, id))
		.get();
	return found ?? undefined;
}

/**
 * The resume a version renders from the live profile and the job's company color; null with no
 * base resume.
 */
export function liveResume(
	db: Db,
	jobId: number,
	row: VersionRow,
	base = buildBase(db),
): Resume | null {
	if (!base) return null;
	const resume = toResume(base, tailoredForRender(row.content as TailoredResume));
	const accent = accentFor(db, jobId);
	return accent ? { ...resume, accent } : resume;
}

/**
 * Everything a resume claims, plus the name at its top and its document color. Other contact
 * details are left out, as they claim nothing; a changed name (an accent added, say) or color is
 * approved again so it reaches the PDF.
 */
const claims = (r: Resume) =>
	JSON.stringify([
		r.accent ?? null,
		r.identity.name.trim(),
		r.identity.title,
		r.summary,
		r.experience,
		r.skills,
		r.education,
		r.projects ?? [],
	]);

/**
 * An approved resume whose snapshot claims something the live profile no longer renders: a role,
 * bullet, skill or education entry was changed or deleted after approval (Copilot, PR #2). The
 * H1 check reads the tailored content, which can't see a deleted role, so this compares what
 * would print. A version approved before snapshots existed renders live and is never stale.
 */
export function profileChanged(
	db: Db,
	jobId: number,
	row: VersionRow,
	base = buildBase(db),
): boolean {
	const snap = row.approvedAt === null ? null : (row.renderSnapshot as Resume | null);
	if (!snap) return false;
	const live = liveResume(db, jobId, row, base);
	return !live || claims(live) !== claims(snap);
}

export function toView(
	db: Db,
	jobId: number,
	row: VersionRow,
	now: number,
	base: BaseResume | null = buildBase(db),
): VersionView {
	const content = row.content as TailoredResume;
	return {
		...versionSummary(row, 'resume'),
		...choicesOf(base),
		content,
		review: reviewWith(db, base ?? EMPTY_BASE, content, now),
		pdfSource: row.pdfSource,
		profileChanged: profileChanged(db, jobId, row, base),
	};
}

/** A resume version, rechecked against the current profile facts (`base`, if already built). */
export function viewVersion(
	db: Db,
	id: number,
	now: number,
	base?: BaseResume | null,
): VersionView | null {
	const found = findVersion(db, id);
	return found?.kind === 'resume' ? toView(db, found.jobId, found.row, now, base) : null;
}
