import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { company, contact, job } from '../db/schema.js';

/** Free mail, social and job-board domains say nothing about a company's own site. */
export const IGNORED_DOMAINS = [
	'gmail.com',
	'googlemail.com',
	'yahoo.com',
	'outlook.com',
	'hotmail.com',
	'live.com',
	'msn.com',
	'icloud.com',
	'me.com',
	'aol.com',
	'proton.me',
	'protonmail.com',
	'linkedin.com',
	'lnkd.in',
	'greenhouse.io',
	'lever.co',
	'ashbyhq.com',
	'myworkdayjobs.com',
	'workday.com',
	'smartrecruiters.com',
	'icims.com',
	'jobvite.com',
	'bamboohr.com',
	'workable.com',
	'recruitee.com',
	'breezy.hr',
	'rippling.com',
	'indeed.com',
	'glassdoor.com',
	'wellfound.com',
];

const ignored = (host: string) => IGNORED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));

const hostOf = (url: string | null) => {
	if (!url) return null;
	try {
		return new URL(url).hostname.toLowerCase().replace(/^www\./, '') || null;
	} catch {
		return null;
	}
};

/** Website candidates from evidence only (contact emails, job links); never from the name. */
export function suggestWebsites(
	db: Db,
	companyId: number,
): { website: string; evidence: string }[] {
	const co = db.select().from(company).where(eq(company.id, companyId)).get();
	if (!co) return [];
	const found = new Map<string, string>();
	const add = (host: string | null, evidence: string) => {
		if (!host || ignored(host)) return;
		const website = `https://${host}`;
		if (!found.has(website)) found.set(website, evidence);
	};

	const contacts = db
		.select()
		.from(contact)
		.where(sql`lower(${contact.company}) = lower(${co.name})`)
		.orderBy(contact.id)
		.all();
	for (const c of contacts) {
		const email = c.email?.trim();
		const at = email?.lastIndexOf('@') ?? -1;
		if (!email || at < 0) continue;
		add(email.slice(at + 1).toLowerCase() || null, `Email from ${c.name} (${email})`);
	}

	const jobs = db.select().from(job).where(eq(job.companyId, companyId)).orderBy(job.id).all();
	for (const j of jobs)
		for (const url of [j.sourceUrl, j.applyTarget]) {
			const host = hostOf(url);
			add(host, `Job link on ${host}`);
		}
	return [...found].map(([website, evidence]) => ({ website, evidence }));
}
