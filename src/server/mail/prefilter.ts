import { eq } from 'drizzle-orm';
import type { SkipReason } from '../../shared/mail.js';
import { company, contact, draft, job, status } from '../db/schema.js';
import type { MailParts } from '../google/gmail.js';
import { readTokens } from '../google/oauth.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';

/**
 * The code filter every email passes before any AI may read it (Global Constraints, "Code filters
 * before AI"). It looks at headers, labels and the opening only. Used by the mail check (replies),
 * sent mail (Task 8) and the audit scan (Task 10).
 */

export const HIRING_DOMAINS = [
	'greenhouse.io',
	'greenhouse-mail.io',
	'lever.co',
	'hire.lever.co',
	'myworkday.com',
	'workday.com',
	'ashbyhq.com',
	'smartrecruiters.com',
	'icims.com',
	'bamboohr.com',
	'workablemail.com',
	'workable.com',
	'jobvite.com',
	'teamtailor.com',
	'teamtailor-mail.com',
	'recruitee.com',
	'breezy.hr',
	'applytojob.com',
	'taleo.net',
	'successfactors.com',
	'successfactors.eu',
	'pinpointhq.com',
	'dover.com',
	'rippling.com',
	'rippling-ats.com',
] as const;

/** Words that make sent or audited mail job-search mail (Ruling 2; Task 10 reuses them). */
export const JOB_SEARCH_WORDS =
	/application|applied|candidacy|position|role|opening|interview|recruit|resume|cv|opportunit|follow(ing)? up|thank you for/i;
/** Subjects hiring systems send about an application (Ruling 2; Task 10 reuses them). */
export const HIRING_SUBJECT =
	/thank you for (applying|your application)|application (received|confirmation)|interview/i;
/** A hiring system's acknowledgement that an application arrived. */
export const APPLIED_SUBJECT =
	/thank you for (applying|your application)|application (received|confirmation)|we('ve| have) received your application/i;

const CALENDAR_SENDER = 'calendar-notification@google.com';
const NO_REPLY = /^(no-?reply|notifications)@/i;
export const isNoReply = (email: string) => NO_REPLY.test(email);
const OPENING = 500;

export type PrefilterCtx = {
	/** Their addresses: the connected Gmail account and their From address. */
	own: Set<string>;
	alertSenders: Set<string>;
	hiringDomains: readonly string[];
	/** Every contact's email and other addresses, lowercased. */
	contactEmails: Set<string>;
	/** Website domains (no `www.`) of companies with an open job. */
	companyDomains: Set<string>;
	/** Gmail threads of their follow-up and thank-you drafts: a reply in one is kept (spec §8). */
	draftThreads?: Set<string>;
};

export type PrefilterResult = { keep: true } | { keep: false; reason: SkipReason };

export const senderDomain = (email: string): string => {
	const at = email.lastIndexOf('@');
	return at < 0 ? '' : email.slice(at + 1).toLowerCase();
};

/**
 * Mail, social, job-board and hosting domains (and their subdomains) that never identify one
 * company: a website on one (`acme.webflow.io`) gives no domain, so it matches no mail.
 */
const SHARED_DOMAINS = new Set([
	'gmail.com',
	'googlemail.com',
	'outlook.com',
	'hotmail.com',
	'live.com',
	'yahoo.com',
	'icloud.com',
	'me.com',
	'aol.com',
	'proton.me',
	'protonmail.com',
	'linkedin.com',
	'github.com',
	'github.io',
	'google.com',
	'x.com',
	'twitter.com',
	'facebook.com',
	'instagram.com',
	'crunchbase.com',
	'glassdoor.com',
	'indeed.com',
	'wellfound.com',
	'angel.co',
	'builtin.com',
	'webflow.io',
	'substack.com',
	'notion.site',
	'vercel.app',
	'netlify.app',
	'wixsite.com',
	'medium.com',
]);

/**
 * Suffixes under which anyone can register a name: a company website that is only one of these
 * (a typo like `co.uk`) would match every sender under it. A short list; a bare TLD is caught by
 * having no dot.
 */
const PUBLIC_SUFFIXES = new Set([
	'co.uk',
	'org.uk',
	'ac.uk',
	'gov.uk',
	'me.uk',
	'ltd.uk',
	'plc.uk',
	'com.au',
	'net.au',
	'org.au',
	'co.nz',
	'co.jp',
	'co.in',
	'co.za',
	'co.kr',
	'com.br',
	'com.mx',
	'com.cn',
	'com.sg',
	'com.hk',
	'com.tr',
	'co.il',
]);

/** The host or any domain it is under is shared (`sites.google.com` is under `google.com`). */
const isShared = (host: string) =>
	[...SHARED_DOMAINS].some((d) => host === d || host.endsWith(`.${d}`));

/**
 * `https://www.acme.com/careers` → `acme.com`; '' when it isn't a URL, is a shared domain, or is a
 * hiring system or one of its subdomains (`boards.greenhouse.io`, `acme.wd5.myworkday.com`), whose
 * mail is about many companies.
 */
export function websiteDomain(website: string | null | undefined): string {
	const raw = website?.trim();
	if (!raw) return '';
	try {
		const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
		const host = u.hostname.toLowerCase().replace(/^www\./, '');
		if (!host.includes('.') || PUBLIC_SUFFIXES.has(host)) return '';
		return isShared(host) || isHiringSystem(`@${host}`) ? '' : host;
	} catch {
		return '';
	}
}

/** Equal, or one a subdomain of the other (`mail.acme.com` ↔ `acme.com`); never `notacme.com`. */
export const sameDomain = (a: string, b: string): boolean =>
	a !== '' && b !== '' && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));

/** The domain or any subdomain of it (`us.greenhouse-mail.io`). */
export const isHiringSystem = (email: string, domains: readonly string[] = HIRING_DOMAINS) => {
	const d = senderDomain(email);
	return domains.some((h) => d === h || d.endsWith(`.${h}`));
};

/** Jobs open in the pipeline (status not an end state), with their company. */
export const openJobs = (db: Deps['db']) =>
	db
		.select({
			id: job.id,
			companyId: job.companyId,
			company: company.name,
			website: company.website,
		})
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.where(eq(status.isEnd, false))
		.all();

/** Built once per run. */
/** Their addresses, lowercased: the connected Gmail account and their From address. */
export function ownAddresses(deps: Deps): Set<string> {
	const own = new Set<string>();
	const account = readTokens(deps)?.email;
	if (account) own.add(account.toLowerCase());
	const from = readSettings(deps.db).google.fromAddress;
	if (from) own.add(from.toLowerCase());
	return own;
}

export function prefilterCtx(deps: Deps): PrefilterCtx {
	const { db } = deps;
	const g = readSettings(db).google;
	const own = ownAddresses(deps);
	const contactEmails = new Set(
		db
			.select({ email: contact.email, otherEmails: contact.otherEmails })
			.from(contact)
			.all()
			.flatMap((r) => [r.email ?? '', ...r.otherEmails])
			.map((e) => e.trim().toLowerCase())
			.filter(Boolean),
	);
	const companyDomains = new Set(
		openJobs(db)
			.map((j) => websiteDomain(j.website))
			.filter(Boolean),
	);
	const draftThreads = new Set(
		db
			.select({ t: draft.gmailThreadId })
			.from(draft)
			.all()
			.flatMap((d) => (d.t ? [d.t] : [])),
	);
	return {
		own,
		alertSenders: new Set(g.alertSenders.map((s) => s.toLowerCase())),
		hiringDomains: HIRING_DOMAINS,
		contactEmails,
		companyDomains,
		draftThreads,
	};
}

/** Keep or skip, in the order of the Task 6 rules. Pure: headers, labels and the opening only. */
export function prefilter(
	m: MailParts,
	ctx: PrefilterCtx,
	mode: 'reply' | 'sent' | 'audit',
): PrefilterResult {
	const skip = (reason: SkipReason): PrefilterResult => ({ keep: false, reason });
	const from = m.from.email.toLowerCase();
	const hiring = isHiringSystem(from, ctx.hiringDomains);
	const domain = senderDomain(from);
	const fromCompany = [...ctx.companyDomains].some((d) => sameDomain(d, domain));
	// An open job's company may write from a no-reply address ("not moving forward"); its product
	// notifications (a deploy failed) use one too, so only mail with job words gets through.
	const jobWords = () =>
		JOB_SEARCH_WORDS.test(m.subject) || JOB_SEARCH_WORDS.test(m.text.slice(0, OPENING));
	const companyNews = fromCompany && jobWords();

	if (m.labels.includes('CATEGORY_PROMOTIONS')) return skip('promotions');
	if (m.labels.includes('CATEGORY_SOCIAL')) return skip('social');
	if (ctx.alertSenders.has(from)) return skip('alert_sender');
	if (!hiring) {
		if (m.headers['list-unsubscribe'] !== undefined) return skip('newsletter');
		if (NO_REPLY.test(from) && !companyNews) return skip('no_reply');
	}
	if (from === CALENDAR_SENDER) return skip('calendar_notice');
	if (ctx.own.has(from)) {
		// Their own mail is never a company reply; sent mail (Task 8) keeps what went to others.
		if (mode === 'reply' || m.to.every((t) => ctx.own.has(t.toLowerCase())))
			return skip('own_address');
	}

	if (mode === 'reply') {
		// A coarse form of matchMessage's rules; the check then runs matchMessage itself.
		const known =
			ctx.contactEmails.has(from) ||
			fromCompany ||
			hiring ||
			ctx.draftThreads?.has(m.threadId) === true;
		return known ? { keep: true } : skip('unknown_sender');
	}

	if (m.to.some((t) => ctx.contactEmails.has(t.toLowerCase()))) return { keep: true };
	if (ctx.contactEmails.has(from)) return { keep: true };
	// A hiring system writes about many things with job words in them; the audit keeps only its
	// application and interview mail, by subject (Task 10).
	if (hiring && mode === 'audit')
		return HIRING_SUBJECT.test(m.subject) ? { keep: true } : skip('no_job_words');
	if (jobWords()) return { keep: true };
	if (hiring && HIRING_SUBJECT.test(m.subject)) return { keep: true };
	return skip('no_job_words');
}
