import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { JobInput, PipelineDuplicate } from '../../shared/api.js';
import { todayIn } from '../../shared/dates.js';
import type { Db } from '../db/client.js';
import { application, company, job, jobStatusEvent, status } from '../db/schema.js';

export const jobExtract = z.object({
	title: z.string(),
	company: z.string(),
	location: z.string().optional(),
	workMode: z.enum(['remote', 'hybrid', 'onsite']).optional(),
	salaryMin: z.number().int().min(0).optional(),
	salaryMax: z.number().int().min(0).optional(),
	description: z.string().optional(),
	mustHaves: z.array(z.string()),
	niceToHaves: z.array(z.string()),
	applyMethod: z.enum(['email', 'web', 'other']).optional(),
	applyTarget: z.string().optional(),
	/** Only when the posting itself states the company's site. */
	website: z.string().optional(),
});
export type JobExtract = z.infer<typeof jobExtract>;

export function normalize(s: string): string {
	return s
		.toLowerCase()
		.replaceAll('&', ' and ')
		.replace(/[^\p{L}\p{N}\s]/gu, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/** Same role for matching: equal or contained once normalized, or token Jaccard ≥ 0.6. */
export function similarTitle(a: string, b: string): boolean {
	const x = normalize(a);
	const y = normalize(b);
	if (!x || !y) return false;
	// Whole words only: 'staff engineer' is not inside 'staff engineering manager'.
	if (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `)) return true;
	const tx = new Set(x.split(' '));
	const ty = new Set(y.split(' '));
	const shared = [...tx].filter((t) => ty.has(t)).length;
	return shared / (tx.size + ty.size - shared) >= 0.6;
}

/** A posting URL without its hash, utm_ params or trailing slash, for comparing links. */
export function normalizeUrl(raw: string): string {
	try {
		const u = new URL(raw);
		u.hash = '';
		for (const k of [...u.searchParams.keys()]) if (k.startsWith('utm_')) u.searchParams.delete(k);
		return u.href.replace(/\/$/, '');
	} catch {
		return raw.replace(/\/$/, '');
	}
}

export function findDuplicates(
	db: Pick<Db, 'select'>,
	q: { company: string; title: string; location?: string; sourceUrl?: string },
): { id: number; title: string; company: string }[] {
	const rows = db
		.select({
			id: job.id,
			title: job.title,
			location: job.location,
			sourceUrl: job.sourceUrl,
			company: company.name,
		})
		.from(job)
		.innerJoin(company, eq(job.companyId, company.id))
		.all();
	const key = [q.company, q.title, q.location ?? ''].map(normalize).join('|');
	const url = q.sourceUrl ? normalizeUrl(q.sourceUrl) : null;
	return rows
		.filter(
			(r) =>
				[r.company, r.title, r.location ?? ''].map(normalize).join('|') === key ||
				(url !== null && r.sourceUrl !== null && normalizeUrl(r.sourceUrl) === url),
		)
		.map(({ id, title, company }) => ({ id, title, company }));
}

/**
 * Each job's status label and the day it got that status, for "Already in your pipeline:
 * {status} {YYYY-MM-DD}". Applied uses the application date; otherwise the last move into the
 * current status, or the day the job was saved if it never moved.
 */
export function pipelineOf(
	db: Pick<Db, 'select'>,
	ids: number[],
	timeZone: string,
): Map<number, { status: string; date: string }> {
	if (!ids.length) return new Map();
	const rows = db
		.select({
			id: job.id,
			statusId: job.statusId,
			status: status.label,
			role: status.role,
			createdAt: job.createdAt,
			applied: application.date,
		})
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.leftJoin(application, eq(application.jobId, job.id))
		.where(inArray(job.id, ids))
		.all();
	// One entry per job: the latest application date wins if there are ever several rows.
	const jobs = new Map<number, (typeof rows)[number]>();
	for (const r of rows) {
		const seen = jobs.get(r.id);
		if (!seen || (r.applied ?? '') > (seen.applied ?? '')) jobs.set(r.id, r);
	}
	// One query for every job's status moves, newest first.
	const moves = db
		.select({
			jobId: jobStatusEvent.jobId,
			toStatusId: jobStatusEvent.toStatusId,
			at: jobStatusEvent.at,
		})
		.from(jobStatusEvent)
		.where(inArray(jobStatusEvent.jobId, [...jobs.keys()]))
		.orderBy(desc(jobStatusEvent.at), desc(jobStatusEvent.id))
		.all();
	return new Map(
		[...jobs.values()].map((r) => {
			const moved = moves.find((m) => m.jobId === r.id && m.toStatusId === r.statusId);
			const date =
				(r.role === 'applied' && r.applied) ||
				todayIn(timeZone, new Date(moved?.at ?? r.createdAt));
			return [r.id, { status: r.status, date }];
		}),
	);
}

/** findDuplicates, with each job's pipeline status and date. */
export function pipelineDuplicates(
	db: Pick<Db, 'select'>,
	q: Parameters<typeof findDuplicates>[1],
	timeZone: string,
): PipelineDuplicate[] {
	const dups = findDuplicates(db, q);
	const info = pipelineOf(
		db,
		dups.map((d) => d.id),
		timeZone,
	);
	return dups.flatMap((d) => {
		const i = info.get(d.id);
		return i ? [{ ...d, ...i }] : [];
	});
}

const clip = (s: string | undefined, max: number): string | undefined => {
	const t = s?.trim().slice(0, max);
	return t ? t : undefined;
};
const clipList = (l: string[]): string[] =>
	l
		.map((s) => clip(s, 300))
		.filter((s): s is string => s !== undefined)
		.slice(0, 40);

/** The extraction as a JobInput that POST /api/jobs will accept: clamped, empties dropped. */
export function draftOf(x: JobExtract, sourceUrl: string | null): JobInput {
	const website = clip(x.website, 2000);
	const draft: JobInput = {
		title: clip(x.title, 200) ?? 'Untitled',
		company: clip(x.company, 200) ?? 'Unknown',
		location: clip(x.location, 500),
		workMode: x.workMode,
		salaryMin: x.salaryMin,
		salaryMax: x.salaryMax,
		description: clip(x.description, 50_000),
		applyMethod: x.applyMethod,
		applyTarget: clip(x.applyTarget, 500),
		website:
			website && /^https?:\/\//i.test(website) && URL.canParse(website) ? website : undefined,
		source: 'paste',
		sourceUrl: sourceUrl ?? undefined,
		mustHaves: clipList(x.mustHaves),
		niceToHaves: clipList(x.niceToHaves),
	};
	return Object.fromEntries(Object.entries(draft).filter(([, v]) => v !== undefined)) as JobInput;
}
