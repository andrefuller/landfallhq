import { eq } from 'drizzle-orm';
import { hasEmail } from '../contacts/match.js';
import { contact, draft, jobContact } from '../db/schema.js';
import type { MailParts } from '../google/gmail.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import { DICTIONARY, EVERYDAY } from '../tailor/check.js';
import { isHiringSystem, openJobs, sameDomain, senderDomain, websiteDomain } from './prefilter.js';

type Db = Deps['db'];

export type MailMatch = { jobId: number; contactId: number | null } | 'unmatched' | 'skip';

const OPENING = 500;
const LEGAL = new Set(['inc', 'llc', 'ltd', 'corp', 'corporation', 'co', 'group']);
/** Words that are never a company's name on their own. */
const STOP = new Set(['the', 'and', 'for', 'our', 'with', 'from', 'this', 'that']);

/**
 * Lowercased words: a possessive dropped (`Acme's` → `acme`), any other punctuation a word break
 * (`(Acme)` → `acme`, `Close.io` → `close io`). Unlike jobs' normalize, which deletes it.
 */
const words = (s: string) =>
	s
		.toLowerCase()
		.replaceAll('&', ' and ')
		.replace(/['’]s(?![\p{L}\p{N}])/gu, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();

/**
 * A company name for matching: its words, trailing legal suffixes dropped (`Acme, Inc.` → `acme`).
 * '' (never matched) when that is under 3 characters or a stop-word (`The Co` → '').
 */
export function companyKey(name: string): string {
	const w = words(name).split(' ').filter(Boolean);
	while (w.length > 1 && LEGAL.has(w.at(-1) ?? '')) w.pop();
	const key = w.join(' ');
	return key.length < 3 || STOP.has(key) || EVERYDAY.has(key) ? '' : key;
}

/**
 * The opening names the company. A one-word key that is also an everyday word ("Close",
 * "Notion") counts only written as a name: capitalized, and mid-sentence ("applying to Close") or
 * not followed by a lowercase word ("Close: your application", "Close's team"). So "Close out
 * your application" or "please close it" is not Close.
 */
function names(key: string, opening: string, hay: string): boolean {
	if (!hay.includes(` ${key} `)) return false;
	if (key.includes(' ') || !DICTIONARY.has(key)) return true;
	// The key is one dictionary word: lowercase letters only, nothing to escape.
	const re = new RegExp(`(?<![\\p{L}\\p{N}])${key}(?![\\p{L}\\p{N}])`, 'giu');
	return [...opening.matchAll(re)].some((m) => {
		const before = opening.slice(0, m.index);
		const after = opening.slice(m.index + key.length);
		const midSentence = /([\p{Ll}\p{N},;] |\()$/u.test(before);
		return /^\p{Lu}/u.test(m[0]) && (midSentence || !/^ \p{Ll}/u.test(after));
	});
}

/** Contacts linked to a job whose email or other addresses include `email` (lowercased). */
export const linkedWith = (db: Db, email: string) =>
	db
		.select({
			jobId: jobContact.jobId,
			contactId: contact.id,
			email: contact.email,
			otherEmails: contact.otherEmails,
		})
		.from(contact)
		.innerJoin(jobContact, eq(jobContact.contactId, contact.id))
		.orderBy(contact.id)
		.all()
		.filter((r) => hasEmail(r, email));

/** The sender's contact on `jobId`, if any. */
export function contactOn(db: Db, email: string, jobId: number): number | null {
	return linkedWith(db, email).find((r) => r.jobId === jobId)?.contactId ?? null;
}

/** The open job whose follow-up or thank-you draft is in this Gmail thread, if exactly one. */
export function draftThreadJob(db: Db, threadId: string, openIds: Set<number>): number | null {
	const ids = new Set(
		db
			.select({ jobId: draft.jobId })
			.from(draft)
			.where(eq(draft.gmailThreadId, threadId))
			.all()
			.map((d) => d.jobId)
			.filter((id) => openIds.has(id)),
	);
	return ids.size === 1 ? ([...ids][0] ?? null) : null;
}

/**
 * Which open job a received message belongs to (spec §7), in order: a contact on the job, the
 * company's website domain, a hiring system naming the company. Never guesses: more than one job
 * is 'unmatched', and so is hiring-system mail naming no open job's company. Rule 5 (spec §8): when
 * those give no single job, a reply in the thread of one of their drafts belongs to that draft's job.
 */
export function matchMessage(db: Db, m: MailParts, run: MatchRun = matchRun(db)): MailMatch {
	const r = matchByRules(db, m, run);
	if (typeof r === 'object' || r === 'skip-early') return r === 'skip-early' ? 'skip' : r;
	const jobId = draftThreadJob(db, m.threadId, run.openIds);
	if (jobId === null) return r;
	return { jobId, contactId: contactOn(db, m.from.email.toLowerCase(), jobId) };
}

/** What matchMessage reads that doesn't change during a mail check: built once per run. */
export type MatchRun = {
	alertSenders: Set<string>;
	open: ReturnType<typeof openJobs>;
	openIds: Set<number>;
};

export function matchRun(db: Db): MatchRun {
	const open = openJobs(db);
	return {
		alertSenders: new Set(readSettings(db).google.alertSenders.map((s) => s.toLowerCase())),
		open,
		openIds: new Set(open.map((j) => j.id)),
	};
}

/** Rules 1–4; 'skip-early' for mail rule 1 skips, which rule 5 never rescues. */
function matchByRules(db: Db, m: MailParts, run: MatchRun): MailMatch | 'skip-early' {
	const from = m.from.email.toLowerCase();
	if (m.labels.includes('CATEGORY_PROMOTIONS') || m.labels.includes('CATEGORY_SOCIAL'))
		return 'skip-early';
	if (run.alertSenders.has(from)) return 'skip-early';

	const { open, openIds } = run;
	const one = (jobIds: number[], contactId?: number | null): MailMatch => {
		const ids = [...new Set(jobIds)];
		if (ids.length > 1) return 'unmatched';
		const jobId = ids[0];
		if (jobId === undefined) return 'skip';
		return { jobId, contactId: contactId ?? contactOn(db, from, jobId) };
	};

	const byContact = linkedWith(db, from).filter((r) => openIds.has(r.jobId));
	if (byContact.length)
		return one(
			byContact.map((r) => r.jobId),
			byContact[0]?.contactId,
		);

	const domain = senderDomain(from);
	const byDomain = open.filter((j) => sameDomain(websiteDomain(j.website), domain));
	if (byDomain.length) return one(byDomain.map((j) => j.id));

	if (isHiringSystem(from)) {
		const opening = `${m.subject}\n${m.text.slice(0, OPENING)}`;
		const hay = ` ${words(opening)} `;
		const named = open.filter((j) => {
			const key = companyKey(j.company);
			return key !== '' && names(key, opening, hay);
		});
		const r = one(named.map((j) => j.id));
		return r === 'skip' ? 'unmatched' : r;
	}
	return 'skip';
}
