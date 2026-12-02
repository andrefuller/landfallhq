// Applying (spec M3 §11): the read-only apply package, the pins of the approved versions they sent,
// and the job detail's application info. Nothing is sent from here (H3); only
// POST /api/jobs/:id/applied writes the application and its DOL row (H2).

import { eq } from 'drizzle-orm';
import type { AnswerSet } from '../../shared/answers.js';
import {
	type AppliedBody,
	type FactRow,
	STANDARD_ANSWER_LABELS,
	type StandardAnswers,
} from '../../shared/api.js';
import type { AppliedInfo, ApplyDoc, ApplyPackage } from '../../shared/apply.js';
import type { DocKind } from '../../shared/resume.js';
import type { Db } from '../db/client.js';
import { application } from '../db/schema.js';
import { applicationOf } from '../jobs/applied.js';
import { listFacts } from '../profile/repo.js';
import { readSettings } from '../settings.js';
import { findVersion, latestVersion, type VersionRow } from '../tailor/versions.js';
import { jobFor } from './job-text.js';
import { DOC_KINDS } from './kinds.js';
import './all-kinds.js';

type Reader = Pick<Db, 'select'>;
/** The versions "I submitted it" sends, as POST /applied takes them. */
export type Pins = NonNullable<AppliedBody['pins']>;

const docOf = (r: Pick<VersionRow, 'id' | 'n' | 'pdfStoredName'>): ApplyDoc => ({
	versionId: r.id,
	n: r.n,
	hasPdf: r.pdfStoredName !== null,
});

/**
 * True when the H1 check of `content` blocks on current facts (an unknown kind blocks). `facts`:
 * the profile, read once by the caller so the kinds checked together share it.
 */
function nowBlocks(
	db: Db,
	jobId: number,
	kind: DocKind,
	row: VersionRow,
	now: number,
	facts: FactRow[],
) {
	const spec = DOC_KINDS[kind];
	return (
		!spec ||
		spec.blocking(db, jobId, row.content, now, facts).blocking > 0 ||
		!!spec.stale?.(db, jobId, row)
	);
}

/**
 * True when every pin is the newest version of its kind for this job, approved, and still
 * passing the H1 check on current facts: what they send is what Apply showed them as ready.
 */
export function pinsValid(db: Db, jobId: number, pins: Pins, now: number): boolean {
	const want: [number | undefined, DocKind][] = [
		[pins.resume, 'resume'],
		[pins.cover, 'cover_letter'],
		[pins.answers, 'answers'],
	];
	const facts = listFacts(db);
	return want.every(([id, kind]) => {
		if (id === undefined) return true;
		const v = findVersion(db, id);
		if (!v || v.jobId !== jobId || v.kind !== kind || v.row.approvedAt === null) return false;
		const newest = latestVersion(db, jobId, kind);
		return newest?.id === id && !nowBlocks(db, jobId, kind, newest, now, facts);
	});
}

const logged = (db: Reader, jobId: number) => applicationOf(db, jobId)?.logged === true;

/** The stored standard answers Apply shows to copy: the non-empty ones, labelled. */
export const standardShown = (answers: StandardAnswers) =>
	(Object.keys(STANDARD_ANSWER_LABELS) as (keyof StandardAnswers)[])
		.map((key) => ({ label: STANDARD_ANSWER_LABELS[key], text: answers[key] }))
		.filter((s) => s.text.trim() !== '');

/** The job's application with each pin resolved (null when unpinned or the version is gone). */
export function appliedInfo(db: Reader, jobId: number): AppliedInfo | null {
	const row = db.select().from(application).where(eq(application.jobId, jobId)).get();
	if (!row) return null;
	const pin = (id: number | null) => {
		const v = id === null ? undefined : findVersion(db, id);
		return v ? docOf(v.row) : null;
	};
	return {
		date: row.date,
		method: row.method,
		resume: pin(row.resumeVersionId),
		cover: pin(row.coverVersionId),
		answers: pin(row.answersVersionId),
		standardAnswers: row.standardAnswers ?? null,
	};
}

type DocState =
	| { state: 'none' | 'unapproved' | 'blocked'; row: null }
	| { state: 'ok'; row: VersionRow };

/**
 * The newest version of `kind`: usable only when approved (an edit after approving un-readies
 * it) and still passing the H1 check on current facts (a deleted cited fact blocks it).
 */
function newest(db: Db, jobId: number, kind: DocKind, now: number, facts: FactRow[]): DocState {
	const v = latestVersion(db, jobId, kind);
	if (!v) return { state: 'none', row: null };
	if (v.approvedAt === null) return { state: 'unapproved', row: null };
	if (nowBlocks(db, jobId, kind, v, now, facts)) return { state: 'blocked', row: null };
	return { state: 'ok', row: v };
}

/** The job's newest version of `kind` when approved and passing the check on current facts. */
export const readyVersion = (db: Db, jobId: number, kind: DocKind, now: number) =>
	newest(db, jobId, kind, now, listFacts(db)).row;

function emailFor(title: string, company: string, name: string, withCover: boolean) {
	const attached = withCover ? 'resume and cover letter are' : 'resume is';
	const body = [
		'Hello,',
		'',
		`I'd like to apply for the ${title} role at ${company}. My ${attached} attached.`,
		'',
		'Thank you,',
		...(name ? [name] : []),
	].join('\n');
	return { subject: name ? `${title} application, ${name}` : `${title} application`, body };
}

export function applyPackage(db: Db, jobId: number, now: number): ApplyPackage | undefined {
	const found = jobFor(db, jobId);
	if (!found) return undefined;
	const settings = readSettings(db);
	// The profile is read once; each kind's newest version is checked once against it.
	const facts = listFacts(db);
	const resume = newest(db, jobId, 'resume', now, facts);
	const cover = newest(db, jobId, 'cover_letter', now, facts);
	const answersState = newest(db, jobId, 'answers', now, facts);
	const resumeRow = resume.row;
	const coverRow = cover.row;
	const answersRow = answersState.row;
	const ready = resumeRow !== null && (cover.state === 'none' || coverRow !== null);
	const toApprove = (s: DocState) => s.state === 'none' || s.state === 'unapproved';
	const blocked = (
		[
			['resume', resume],
			['cover_letter', cover],
		] as const
	)
		.filter(([, s]) => s.state === 'blocked')
		.map(([k]) => k);
	// What still needs approving; a resume that only fails the check is named in `blocked`.
	const notReady = ready
		? null
		: toApprove(resume)
			? cover.state === 'unapproved'
				? 'resume_and_cover'
				: 'resume'
			: cover.state === 'unapproved'
				? 'cover'
				: 'blocked';

	const answers = answersRow
		? (() => {
				const set = answersRow.content as AnswerSet;
				const items = [
					...set.factual.map((f) => ({ label: f.label, text: f.text })),
					...set.written.map((w) => ({ label: w.question, text: w.text })),
				].filter((i) => i.text.trim() !== '');
				return { versionId: answersRow.id, n: answersRow.n, items };
			})()
		: null;
	const standard = standardShown(settings.answers);

	const email =
		found.applyMethod === 'email'
			? {
					to: found.applyTarget ?? '',
					...emailFor(found.title, found.company, settings.contact.name.trim(), coverRow !== null),
				}
			: null;

	return {
		applyMethod: found.applyMethod,
		applyTarget: found.applyTarget,
		ready,
		notReady,
		blocked,
		resume: resumeRow ? docOf(resumeRow) : null,
		cover: coverRow ? docOf(coverRow) : null,
		answers,
		answersWaiting: answersState.state === 'unapproved' || answersState.state === 'blocked',
		standard,
		email,
		application: logged(db, jobId) ? appliedInfo(db, jobId) : null,
	};
}
