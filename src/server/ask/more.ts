// Ask's lookups for the rest of the app (spec §7): a job's fit, the Review queue, mail waiting on
// them, their profile, the DOL audit, a company, and the wrap-up after an accepted offer. Like
// lookups.ts: named fields only, free text scrubbed and marked untrusted, people by name only.
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ChatSource } from '../../shared/ask.js';
import { dateIn } from '../../shared/dates.js';
import type { ProposalItem } from '../../shared/mail.js';
import { MATCH_STATES } from '../../shared/matches.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { auditWeeks } from '../audit/weeks.js';
import type { Db } from '../db/client.js';
import { company, contact, job, mailMessage, match, status } from '../db/schema.js';
import { getJob } from '../jobs/repo.js';
import { listCards } from '../mail/cards.js';
import { listFacts } from '../profile/repo.js';
import { listWrapUps, wrapUpKeys } from '../routes/wrapup.js';
import { dayLabel } from './format.js';
import type { Lookup } from './lookups.js';
import { scrub } from './scrub.js';

const MAX_TEXT = 8_000;
const id = z.number().int().positive();

const cleanOrNull = (text: string | null | undefined) => (text?.trim() ? scrub(text) : null);
/** Free text from outside (a posting, an email, an import), scrubbed and marked untrusted. */
const outside = (label: string, text: string | null | undefined) =>
	text?.trim() ? untrusted(label, scrub(text).slice(0, MAX_TEXT)) : null;

/** What one of an email's suggestions asks them to confirm, in a few words. */
function asking(p: ProposalItem): string {
	switch (p.kind) {
		case 'status':
			return `move the job to ${p.payload.statusRole === 'offer' ? 'Offer' : p.payload.statusRole === 'rejected' ? 'Rejected' : 'Applied'}`;
		case 'interview':
			return 'add an interview round';
		case 'task':
			return `add the task "${scrub(p.payload.title)}"`;
		case 'contact':
			return `add ${p.payload.name} as a contact`;
		case 'link_round':
			return 'link the email to an interview round';
		case 'fill_contact':
			return "fill in a contact's details";
		case 'person_round':
			return 'add who is on an interview round';
		case 'prep':
			return 'note what they asked you to prepare';
	}
}

export function moreLookups(
	db: Db,
	now: number,
	tz: string,
	record: <T>(result: T, seen: ChatSource[]) => T,
): Record<string, Lookup> {
	const day = (ms: number | null | undefined) =>
		ms == null ? null : dayLabel(dateIn(new Date(ms).toISOString(), tz));
	const jobSource = (jobId: number, label: string): ChatSource => ({
		kind: 'job',
		id: jobId,
		label,
	});

	const get_job_fit: Lookup = {
		description: `Returns one job's fit: the score and, for each requirement of the posting (must-have or nice-to-have), whether the profile meets it, partly meets it or misses it, with the profile facts it rests on. Use it for how well they match a job. ${UNTRUSTED_RULE}`,
		input: z.object({ id: id.describe('The job id') }),
		run: (raw) => {
			const input = z.object({ id }).parse(raw);
			const j = getJob(db, input.id, now);
			if (!j) return { found: false };
			const facts = new Map(listFacts(db).map((f) => [f.id, f]));
			const factLabel = (factId: number) => {
				const f = facts.get(factId);
				if (!f) return null;
				const head = [f.title, f.company].filter(Boolean).join(', ');
				return scrub([head, f.text].filter((t) => t?.trim()).join(': ')).slice(0, 300);
			};
			const breakdown = j.fitBreakdown;
			return record(
				{
					found: true,
					job: { id: j.id, company: j.company.name, title: j.title },
					scored: breakdown !== null,
					fitScore: j.fitScore,
					scoredOn: day(j.fitScoredAt),
					requirements: (breakdown?.requirements ?? []).map((r) => ({
						requirement: outside('job_requirement', r.text),
						kind: r.kind === 'must' ? 'must-have' : 'nice-to-have',
						result: r.result,
						note: cleanOrNull(r.note),
						evidence: r.factIds.map(factLabel).filter(Boolean),
					})),
				},
				[jobSource(j.id, j.company.name)],
			);
		},
	};

	const list_matches: Lookup = {
		description:
			"Lists job-alert and watched-board matches on Review in one state (new by default; later, saved or dismissed), best quick fit first, with title, company, location, quick fit (0 to 100), why it scored so, and when it was first seen. Use it for what's new to review or what they saved or passed on.",
		input: z.object({
			state: z.enum(MATCH_STATES).default('new').describe("'new', 'later', 'saved' or 'dismissed'"),
			limit: z.number().int().min(1).max(25).default(15),
		}),
		run: (raw) => {
			const input = z
				.object({
					state: z.enum(MATCH_STATES).default('new'),
					limit: z.number().int().min(1).max(25).default(15),
				})
				.parse(raw);
			const total =
				db.select({ n: count() }).from(match).where(eq(match.state, input.state)).get()?.n ?? 0;
			const rows = db
				.select()
				.from(match)
				.where(eq(match.state, input.state))
				.orderBy(asc(match.outside), desc(match.quickFit), desc(match.firstSeenAt), asc(match.id))
				.limit(input.limit)
				.all();
			return record(
				{
					state: input.state,
					count: total,
					items: rows.map((m) => ({
						title: scrub(m.title),
						company: scrub(m.company),
						location: cleanOrNull(m.location),
						workplace: m.workplace,
						quickFit: m.quickFit,
						why: cleanOrNull(m.why),
						firstSeen: day(m.firstSeenAt),
						posted: day(m.postedAt),
						inPipeline: m.jobId ?? m.duplicateJobId ?? null,
					})),
				},
				rows
					.flatMap((m) => {
						const jobId = m.jobId ?? m.duplicateJobId;
						return jobId === null ? [] : [jobSource(jobId, scrub(m.company))];
					})
					.filter((s, i, all) => all.findIndex((o) => o.id === s.id) === i),
			);
		},
	};

	const list_waiting_mail: Lookup = {
		description: `Lists email waiting on them: emails on a job with suggestions to confirm (and what each asks), recruiter outreach not yet answered or set aside, replies not matched to a job, and replies on a job not read yet. People by name only. ${UNTRUSTED_RULE}`,
		input: z.object({}),
		run: () => {
			const cards = listCards(db);
			const outreachRows = db
				.select()
				.from(mailMessage)
				.where(and(eq(mailMessage.kind, 'outreach'), eq(mailMessage.state, 'new')))
				.orderBy(asc(mailMessage.date), asc(mailMessage.id))
				.all();
			// One card per thread, as the Outreach list shows them.
			const threads = new Map<string, typeof outreachRows>();
			for (const r of outreachRows)
				threads.set(r.threadId, [...(threads.get(r.threadId) ?? []), r]);
			const unmatched = db
				.select({
					fromName: mailMessage.fromName,
					subject: mailMessage.subject,
					date: mailMessage.date,
				})
				.from(mailMessage)
				.where(and(eq(mailMessage.kind, 'reply'), eq(mailMessage.state, 'unmatched')))
				.orderBy(desc(mailMessage.date))
				.all();
			const unread = db
				.select({
					subject: mailMessage.subject,
					date: mailMessage.date,
					state: mailMessage.state,
					jobId: job.id,
					title: job.title,
					company: company.name,
				})
				.from(mailMessage)
				.innerJoin(job, eq(job.id, mailMessage.jobId))
				.innerJoin(company, eq(company.id, job.companyId))
				.where(
					and(
						eq(mailMessage.kind, 'reply'),
						sql`(${mailMessage.state} = 'pending' or (${mailMessage.state} = 'failed' and ${mailMessage.handledAt} is null))`,
					),
				)
				.orderBy(desc(mailMessage.date))
				.all();
			return record(
				{
					toConfirm: cards.map((c) => ({
						job: `${c.job.company} · ${c.job.title}`,
						from: cleanOrNull(c.mail.fromName),
						subject: outside('email_subject', c.mail.subject),
						day: day(c.mail.date),
						asks: c.ask.map(asking),
						alreadyDone: c.done.length,
					})),
					outreach: [...threads.values()].map((group) => {
						const lead = group[0] as (typeof outreachRows)[number];
						const x = lead.extract;
						return {
							from: cleanOrNull(lead.fromName),
							company: cleanOrNull(x?.company),
							role: cleanOrNull(x?.role),
							agency: cleanOrNull(x?.agency),
							via: x?.via ?? 'email',
							subject: outside('email_subject', lead.subject),
							summary: outside('email_summary', lead.summary),
							day: day(lead.date),
							messages: group.length,
						};
					}),
					unmatchedReplies: unmatched.map((m) => ({
						from: cleanOrNull(m.fromName),
						subject: outside('email_subject', m.subject),
						day: day(m.date),
					})),
					unreadReplies: unread.map((m) => ({
						job: `${m.company} · ${m.title}`,
						subject: outside('email_subject', m.subject),
						day: day(m.date),
						why: m.state === 'pending' ? 'not read by the AI yet' : "the AI couldn't read it",
					})),
				},
				[
					...cards.map((c) => jobSource(c.job.id, c.job.company)),
					...unread.map((m) => jobSource(m.jobId, m.company)),
				].filter((s, i, all) => all.findIndex((o) => o.id === s.id) === i),
			);
		},
	};

	const get_profile: Lookup = {
		description: `Returns their profile: roles (title, company, dates) with their bullets, skills by group, education, projects, and their summary, headline and about text. Never their contact details. Use it for what experience or skills they have. ${UNTRUSTED_RULE}`,
		input: z.object({}),
		run: () => {
			const facts = listFacts(db);
			const when = (f: (typeof facts)[number]) => {
				const at = (y: number | null, m: number | null) =>
					y ? (m ? `${y}-${String(m).padStart(2, '0')}` : `${y}`) : null;
				const from = at(f.startYear, f.startMonth);
				const to = f.isCurrent ? 'now' : at(f.endYear, f.endMonth);
				return from || to ? [from, to].filter(Boolean).join(' to ') : null;
			};
			const text = (t: string | null) => outside('profile_text', t);
			const of = (kind: string) => facts.filter((f) => f.kind === kind);
			return record(
				{
					roles: of('role').map((r) => ({
						title: cleanOrNull(r.title),
						company: cleanOrNull(r.company),
						location: cleanOrNull(r.location),
						dates: when(r),
						bullets: facts
							.filter((b) => b.kind === 'bullet' && b.parentId === r.id)
							.map((b) => text(b.text)),
					})),
					skills: of('skill').map((s) => ({
						group: cleanOrNull(s.groupLabel),
						skill: cleanOrNull(s.text),
					})),
					education: of('education').map((e) => ({
						school: cleanOrNull(e.company),
						degree: cleanOrNull(e.title),
						dates: when(e),
						detail: text(e.text),
					})),
					projects: of('project').map((p) => ({
						name: cleanOrNull(p.title),
						detail: text(p.text),
					})),
					headline: of('headline').map((h) => text(h.text))[0] ?? null,
					summary: of('summary').map((h) => text(h.text))[0] ?? null,
					about: of('about').map((h) => text(h.text))[0] ?? null,
				},
				[],
			);
		},
	};

	const get_company: Lookup = {
		description: `Returns one company by id or name: industry, size and description (as read from its site), your jobs there with their status, and your contacts there. Use it for what a company is, or what you have going on with it. ${UNTRUSTED_RULE}`,
		input: z.object({
			id: id.optional().describe('The company id'),
			name: z.string().min(1).max(200).optional().describe('Its name, or part of it'),
		}),
		run: (raw) => {
			const input = z
				.object({ id: id.optional(), name: z.string().min(1).max(200).optional() })
				.parse(raw);
			const c =
				input.id !== undefined
					? db.select().from(company).where(eq(company.id, input.id)).get()
					: input.name
						? db
								.select()
								.from(company)
								.where(sql`lower(${company.name}) like ${`%${input.name.trim().toLowerCase()}%`}`)
								.orderBy(sql`length(${company.name})`)
								.get()
						: undefined;
			if (!c) return { found: false };
			const jobs = db
				.select({ id: job.id, title: job.title, status: status.label })
				.from(job)
				.innerJoin(status, eq(job.statusId, status.id))
				.where(eq(job.companyId, c.id))
				.orderBy(asc(job.id))
				.all();
			const people = db
				.select({ name: contact.name, title: contact.title })
				.from(contact)
				.where(eq(contact.companyId, c.id))
				.orderBy(asc(contact.name))
				.all();
			return record(
				{
					found: true,
					company: {
						id: c.id,
						name: c.name,
						industry: cleanOrNull(c.industry),
						size: cleanOrNull(c.size),
						description: outside('company_description', c.description),
						jobs: jobs.map((j) => ({ id: j.id, title: j.title, status: j.status })),
						contacts: people.map((p) => ({ name: p.name, title: cleanOrNull(p.title) })),
					},
				},
				jobs.map((j) => jobSource(j.id, c.name)),
			);
		},
	};

	const list_wrapups: Lookup = {
		description:
			"Lists the wrap-up after an accepted offer: for each accepted job, what's done and what's left (withdrawing from the other open jobs, pausing the job search, and the DOL step while tracking is on), and the open jobs it would withdraw from.",
		input: z.object({}),
		run: () => {
			const keys = wrapUpKeys(db);
			const label = {
				withdraw: 'withdraw from other open jobs',
				pause: 'pause the job search',
				dol: 'the DOL step',
			};
			const items = listWrapUps(db, now);
			return record(
				{
					count: items.length,
					items: items.map((w) => ({
						accepted: `${w.job.company} · ${w.job.title}`,
						done: w.done.map((k) => label[k]),
						left: keys
							.filter((k) => !w.done.includes(k) && (k !== 'withdraw' || w.open.length > 0))
							.map((k) => label[k]),
						openJobs: w.open.map((o) => `${o.company} · ${o.title} (${o.status})`),
					})),
				},
				items.map((w) => jobSource(w.job.id, w.job.company)),
			);
		},
	};

	const dol_audit: Lookup = {
		description:
			'Returns the DOL audit: every week since the audit start with its count, the requirement, whether it was met (or all on one day, or short once over), and how many activities found in their email are still to check. Use it for which past weeks are short or what the email scan found.',
		input: z.object({}),
		run: () => {
			const weeks = auditWeeks(db, now);
			return record(
				{
					weeks: weeks.map((w) => ({
						week: `${dayLabel(w.start)} to ${dayLabel(w.end)}`,
						count: w.count,
						required: w.required,
						met: w.met,
						allOnOneDay: w.sameDay,
						short: w.short,
						current: w.current,
						fromEmailToCheck: w.candidates.length,
					})),
					weeksShort: weeks.filter((w) => w.short).length,
					fromEmailToCheck: weeks.reduce((n, w) => n + w.candidates.length, 0),
				},
				[],
			);
		},
	};

	return {
		get_job_fit,
		list_matches,
		list_waiting_mail,
		get_profile,
		get_company,
		list_wrapups,
		dol_audit,
	};
}
