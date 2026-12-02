// A job and its company's details, as the cover letter and answers use them.

import { eq } from 'drizzle-orm';
import { readableAccent } from '../../shared/color.js';
import type { DocColor } from '../../shared/resume.js';
import { untrusted } from '../ai/prompt.js';
import type { Db } from '../db/client.js';
import { company, job } from '../db/schema.js';

export type JobForDocs = NonNullable<ReturnType<typeof jobFor>>;

export function jobFor(db: Db, jobId: number) {
	return db
		.select({
			title: job.title,
			company: company.name,
			description: job.description,
			mustHaves: job.mustHaves,
			niceToHaves: job.niceToHaves,
			companyDescription: company.description,
			industry: company.industry,
			applyMethod: job.applyMethod,
			applyTarget: job.applyTarget,
		})
		.from(job)
		.innerJoin(company, eq(company.id, job.companyId))
		.where(eq(job.id, jobId))
		.get();
}

/** The job's company color and Tailor's switch for it (spec: document color). */
export function docColorOf(db: Db, jobId: number): DocColor {
	const r = db
		.select({ company: company.name, color: company.docColor, on: job.useCompanyColor })
		.from(job)
		.innerJoin(company, eq(company.id, job.companyId))
		.where(eq(job.id, jobId))
		.get();
	return r ?? { company: '', color: null, on: false };
}

/** The accent the job's documents print with: the company color made readable, when switched on. */
export function accentFor(db: Db, jobId: number): string | undefined {
	const { color, on } = docColorOf(db, jobId);
	return (on && color && readableAccent(color)) || undefined;
}

/**
 * Every text field of the job and its company's details, one per line: the `jobText` for
 * checkFree, so terms the job or company names are listed "From the job" (spec M3 §9).
 */
export function jobText(j: JobForDocs): string {
	return [
		j.title,
		j.company,
		j.description,
		...j.mustHaves,
		...j.niceToHaves,
		j.companyDescription,
		j.industry,
	]
		.filter((v): v is string => Boolean(v))
		.join('\n');
}

const MAX_DESCRIPTION = 30_000;
const MAX_COMPANY_DESCRIPTION = 5_000;
/** Each list (must-haves, nice-to-haves) as a whole. */
const MAX_LIST = 5_000;
const MAX_INDUSTRY = 500;

/**
 * The job as prompt parts: the posting (title, company, description, must- and nice-to-haves)
 * and the company's details, each wrapped in untrusted() since they all come from the web.
 */
export function jobPromptParts(job: JobForDocs): string[] {
	const list = (items: string[]) =>
		items
			.map((i) => `- ${i}`)
			.join('\n')
			.slice(0, MAX_LIST) || '(none)';
	const posting = [
		`Title: ${job.title ?? ''}`,
		`Company: ${job.company ?? ''}`,
		`Description:\n${(job.description ?? '').slice(0, MAX_DESCRIPTION)}`,
		`Must-haves:\n${list(job.mustHaves)}`,
		`Nice-to-haves:\n${list(job.niceToHaves)}`,
	].join('\n');
	const details = [
		`Description: ${(job.companyDescription ?? '').slice(0, MAX_COMPANY_DESCRIPTION)}`,
		`Industry: ${(job.industry ?? '').slice(0, MAX_INDUSTRY)}`,
	].join('\n');
	return [
		`Job posting:\n${untrusted('job', posting)}`,
		`Company details:\n${untrusted('company', details)}`,
	];
}
