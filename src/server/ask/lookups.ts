// The chat's read-only lookups (spec §7). Each builds its result from named fields only, never a
// spread row, so nothing private rides along; free text goes through scrub() first.
import { asc, desc, eq, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ANALYTICS_RANGES, STAGE_LABELS } from '../../shared/analytics.js';
import type { AnswerSet } from '../../shared/answers.js';
import type { InterviewKind, JobListItem, OfferItem } from '../../shared/api.js';
import { isoDate } from '../../shared/api.js';
import { CHANNEL_LABELS } from '../../shared/api-values.js';
import type { ChatSource } from '../../shared/ask.js';
import type { CoverLetter } from '../../shared/cover.js';
import { dateIn, todayIn } from '../../shared/dates.js';
import { formatDollars, type LineKey, lineValue } from '../../shared/offers.js';
import type { TailoredResume } from '../../shared/resume.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { analyticsFor } from '../analytics/index.js';
import type { Db } from '../db/client.js';
import {
	application,
	company,
	contact,
	interaction,
	interview,
	job,
	jobContact,
	mailMessage,
	offerWeigh,
	status,
	task,
} from '../db/schema.js';
import { dolOn } from '../dol/enabled.js';
import { readBrief } from '../interviews/brief.js';
import { methodFor } from '../interviews/create.js';
import { getJob, listJobs } from '../jobs/repo.js';
import { listOfferItems } from '../offers/repo.js';
import { weighInputs } from '../offers/weigh.js';
import { listFacts } from '../profile/repo.js';
import { weekView } from '../routes/dol.js';
import { readSettings } from '../settings.js';
import { latestVersion, type VersionRow } from '../tailor/versions.js';
import { dayLabel, lengthLabel, timeLabel } from './format.js';
import { searchGuides } from './guides.js';
import { moreLookups } from './more.js';
import { scrub } from './scrub.js';

export type Lookup = { description: string; input: z.ZodType; run: (input: unknown) => unknown };
export type LookupName =
	| 'list_jobs'
	| 'get_job'
	| 'get_job_drafts'
	| 'get_job_activity'
	| 'get_analytics'
	| 'list_contacts'
	| 'get_contact'
	| 'search_guides'
	| 'get_job_fit'
	| 'list_matches'
	| 'list_waiting_mail'
	| 'get_profile'
	| 'get_company'
	| 'list_wrapups'
	| 'dol_audit'
	| 'list_rounds'
	| 'get_prep_brief'
	| 'list_tasks'
	| 'dol_week'
	| 'list_offers';

const MAX_DESCRIPTION = 8_000;
/** The newest this many items of a job's activity log. */
const MAX_ACTIVITY = 40;
const id = z.number().int().positive();
const day = isoDate.describe('A day as YYYY-MM-DD');

const kindLabel = (kind: InterviewKind) => kind.replace('_', ' ');
const cleanOrNull = (text: string | null | undefined) => (text?.trim() ? scrub(text) : null);
const dayOrNull = (d: string | null | undefined) => (d ? dayLabel(d) : null);
const roundLabel = (companyName: string, round: number | null) =>
	`${companyName} · Round ${round ?? 1}`;

type RoundRow = {
	id: number;
	jobId: number;
	round: number | null;
	kind: InterviewKind;
	startsAt: string | null;
	durationMin: number | null;
	location: string | null;
	people: string | null;
	askedFor: string | null;
	outcome: string;
	company: string;
	title: string;
};

type TaskRow = {
	id: number;
	title: string;
	dueDate: string | null;
	doneAt: number | null;
	jobId: number | null;
	company: string | null;
	jobTitle: string | null;
	contact: string | null;
};

// The money lines the Offers page works out, compared pair by pair. A blank field is no value.
const MONEY_LINES = [
	'firstYear',
	'averageYear',
	'base',
	'signing',
	'bonus',
	'equityPerYear',
	'match',
] as const satisfies readonly LineKey[];

export function createLookups(
	db: Db,
	now: number,
): {
	lookups: Partial<Record<LookupName, Lookup>>;
	returned(): { text: string; sources: ChatSource[] };
} {
	const settings = readSettings(db);
	const tz = settings.dol.timeZone;
	// Resume file names usually carry the user's name, which Ask is never sent.
	const ownNames = [settings.contact.firstName, settings.contact.lastName]
		.map((n) => n.trim())
		.filter((n) => n.length > 1)
		.map((n) => new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'));
	/** An email's attachments, scrubbed and without the user's name; null while not yet checked. */
	const attachmentsOf = (names: string[] | null | undefined) =>
		names == null
			? null
			: names.map((n) => ownNames.reduce((t, re) => t.replace(re, 'your name'), scrub(n)));
	const texts: string[] = [];
	const sources = new Map<string, ChatSource>();

	const record = <T>(result: T, seen: ChatSource[]): T => {
		texts.push(JSON.stringify(result));
		for (const s of seen) {
			const key = `${s.kind}:${s.id}:${s.week ?? ''}`;
			if (!sources.has(key)) sources.set(key, s);
		}
		return result;
	};

	const jobItem = (j: JobListItem, applied: Map<number, string>) => ({
		id: j.id,
		company: j.company.name,
		title: j.title,
		status: j.status.label,
		daysQuiet: j.daysQuiet,
		lastContact: dayLabel(j.lastContact),
		applied: dayOrNull(applied.get(j.id)),
		nextStep: cleanOrNull(j.nextStep),
		source: cleanOrNull(j.source),
	});
	const jobSource = (j: JobListItem): ChatSource => ({
		kind: 'job',
		id: j.id,
		label: j.company.name,
	});
	const appliedDays = () =>
		new Map(
			db
				.select({ jobId: application.jobId, date: application.date })
				.from(application)
				.all()
				.map((a) => [a.jobId, a.date]),
		);

	const rounds = (jobId?: number): RoundRow[] =>
		db
			.select({
				id: interview.id,
				jobId: interview.jobId,
				round: interview.round,
				kind: interview.kind,
				startsAt: interview.startsAt,
				durationMin: interview.durationMin,
				location: interview.location,
				people: interview.people,
				askedFor: interview.askedFor,
				outcome: interview.outcome,
				company: company.name,
				title: job.title,
			})
			.from(interview)
			.innerJoin(job, eq(interview.jobId, job.id))
			.innerJoin(company, eq(job.companyId, company.id))
			.where(jobId === undefined ? undefined : eq(interview.jobId, jobId))
			.all()
			.sort(
				(a, b) =>
					(a.startsAt === null ? 1 : 0) - (b.startsAt === null ? 1 : 0) ||
					Date.parse(a.startsAt ?? '') - Date.parse(b.startsAt ?? '') ||
					a.id - b.id,
			);
	// The location is read only to name the method; it never goes into the result.
	const roundItem = (r: RoundRow) => ({
		id: r.id,
		jobId: r.jobId,
		job: `${r.company} · ${r.title}`,
		round: r.round,
		kind: kindLabel(r.kind),
		day: r.startsAt ? dayLabel(dateIn(r.startsAt, tz)) : null,
		time: r.startsAt ? timeLabel(r.startsAt, tz) : null,
		length: r.durationMin ? lengthLabel(r.durationMin) : null,
		people: cleanOrNull(r.people),
		method: methodFor(r.kind, r.location),
		askedFor: cleanOrNull(r.askedFor),
		outcome: r.outcome,
	});
	const roundSource = (r: RoundRow): ChatSource => ({
		kind: 'round',
		id: r.id,
		jobId: r.jobId,
		label: roundLabel(r.company, r.round),
	});

	const tasks = (where: {
		jobId?: number;
		contactId?: number;
		openOnly: boolean;
		dueBy?: string;
	}): TaskRow[] =>
		db
			.select({
				id: task.id,
				title: task.title,
				dueDate: task.dueDate,
				doneAt: task.doneAt,
				jobId: task.jobId,
				contactId: task.contactId,
				company: company.name,
				jobTitle: job.title,
				contact: contact.name,
			})
			.from(task)
			.leftJoin(job, eq(task.jobId, job.id))
			.leftJoin(company, eq(job.companyId, company.id))
			.leftJoin(contact, eq(task.contactId, contact.id))
			.orderBy(sql`${task.dueDate} is null`, asc(task.dueDate), asc(task.createdAt), asc(task.id))
			.all()
			.filter(
				(t) =>
					(where.jobId === undefined || t.jobId === where.jobId) &&
					(where.contactId === undefined || t.contactId === where.contactId) &&
					(!where.openOnly || t.doneAt === null) &&
					(where.dueBy === undefined || (t.dueDate !== null && t.dueDate <= where.dueBy)),
			);
	const taskItem = (t: TaskRow) => ({
		id: t.id,
		title: scrub(t.title),
		due: dayOrNull(t.dueDate),
		done: t.doneAt !== null,
		jobId: t.jobId,
		job: t.company === null ? null : `${t.company} · ${t.jobTitle ?? ''}`,
		contact: t.contact,
	});
	const taskSource = (t: TaskRow): ChatSource => ({
		kind: 'task',
		id: t.id,
		label: scrub(t.title),
		...(t.jobId === null ? {} : { jobId: t.jobId }),
	});

	const jobsInput = z.object({
		status: z
			.string()
			.optional()
			.describe('A status role or label: saved, applied, screen, interviewing, offer, ...'),
		openOnly: z
			.boolean()
			.optional()
			.describe('Leave out jobs in an end status (the default); false includes closed jobs'),
		minQuiet: z.number().int().min(0).optional().describe('At least this many days quiet'),
	});
	const list_jobs: Lookup = {
		description:
			'Lists open jobs in the pipeline (closed ones too with openOnly false) with status, days quiet, last contact, applied day and next step; use it to find jobs by status or how long they have been quiet.',
		input: jobsInput,
		run: (raw) => {
			const input = jobsInput.parse(raw);
			const want = input.status?.trim().toLowerCase();
			const openOnly = input.openOnly ?? true;
			const found = listJobs(db, now).filter(
				(j) =>
					(!want || j.status.role === want || j.status.label.toLowerCase() === want) &&
					(!openOnly || !j.status.isEnd) &&
					(input.minQuiet === undefined || j.daysQuiet >= input.minQuiet),
			);
			const applied = appliedDays();
			// The filters go back too, so "quiet 14 days or more" is a number the lookup gave.
			const filters = {
				...(want ? { status: want } : {}),
				openOnly,
				...(input.minQuiet === undefined ? {} : { minQuiet: input.minQuiet }),
			};
			return record(
				{ filters, count: found.length, items: found.map((j) => jobItem(j, applied)) },
				found.map(jobSource),
			);
		},
	};

	const get_job: Lookup = {
		description: `Returns one job with its contacts, rounds, open tasks, notes and description; use it for details about a single job. ${UNTRUSTED_RULE}`,
		input: z.object({ id: id.describe('The job id') }),
		run: (raw) => {
			const input = z.object({ id }).parse(raw);
			const j = getJob(db, input.id, now);
			if (!j) return { found: false };
			const itsRounds = rounds(j.id);
			const open = tasks({ jobId: j.id, openOnly: true });
			const description = j.description?.trim()
				? untrusted('job_description', scrub(j.description).slice(0, MAX_DESCRIPTION))
				: null;
			return record(
				{
					found: true,
					job: {
						...jobItem(j, appliedDays()),
						contacts: j.contacts.map((c) => ({
							name: c.name,
							title: cleanOrNull(c.title),
							role: c.role,
						})),
						rounds: itsRounds.map(roundItem),
						openTasks: open.map(taskItem),
						notes: cleanOrNull(j.notes),
						description,
					},
				},
				[jobSource(j), ...itsRounds.map(roundSource), ...open.map(taskSource)],
			);
		},
	};

	const get_job_activity: Lookup = {
		description: `Returns one job's activity log, newest first, as its Activity tab shows it: emails sent and received (with their attachments' file names: null while not yet checked, [] for none; deletedFromGmail when the email was deleted, so its attachments can't be known), calls, meetings and messages (who with, what was said, next steps), and its status changes. Use it for what has happened with a job: the latest contact, replies, follow-ups, or when its status changed. ${UNTRUSTED_RULE}`,
		input: z.object({ id: id.describe('The job id') }),
		run: (raw) => {
			const input = z.object({ id }).parse(raw);
			const j = getJob(db, input.id, now);
			if (!j) return { found: false };
			const labels = new Map(
				db
					.select({ id: status.id, label: status.label })
					.from(status)
					.all()
					.map((s) => [s.id, s.label]),
			);
			// Names only, never an email address.
			const person = (contactId: number | null) =>
				j.contacts.find((c) => c.id === contactId)?.name ?? null;
			const items = [
				...j.interactions.map((i) => {
					const inbound =
						i.direction === 'inbound' || (i.mail !== null && i.direction !== 'outbound');
					return {
						order: i.createdAt,
						date: i.date,
						item: {
							day: dayLabel(i.date),
							what: i.mail
								? inbound
									? 'Email received'
									: 'Email sent'
								: i.channel
									? CHANNEL_LABELS[i.channel]
									: i.kind,
							direction: i.direction,
							with:
								person(i.contactId) ?? (i.mail && inbound ? cleanOrNull(i.mail.fromName) : null),
							summary: i.summary.trim()
								? untrusted('activity', scrub(i.summary).slice(0, MAX_DESCRIPTION))
								: null,
							nextSteps: cleanOrNull(i.nextSteps),
							...(i.mail
								? {
										attachments: attachmentsOf(i.mail.attachments),
										...(i.mail.deletedFromGmail ? { deletedFromGmail: true } : {}),
									}
								: {}),
						},
					};
				}),
				...j.history.map((h) => {
					const date = dateIn(new Date(h.at).toISOString(), tz);
					return {
						order: h.at,
						date,
						item: {
							day: dayLabel(date),
							what: h.reason === 'undo' ? 'Status put back' : 'Status changed',
							from: h.fromStatusId === null ? null : (labels.get(h.fromStatusId) ?? null),
							to: labels.get(h.toStatusId) ?? null,
						},
					};
				}),
			].sort((a, b) => b.date.localeCompare(a.date) || b.order - a.order);
			return record(
				{
					found: true,
					job: { id: j.id, company: j.company.name, title: j.title, status: j.status.label },
					count: items.length,
					items: items.slice(0, MAX_ACTIVITY).map((x) => x.item),
					...(items.length > MAX_ACTIVITY ? { older: items.length - MAX_ACTIVITY } : {}),
				},
				[jobSource(j)],
			);
		},
	};

	const get_analytics: Lookup = {
		description:
			"Returns the Analytics page's numbers for the last 4 weeks, 8 weeks or since the layoff: DOL activities and weeks met, applications, replies, response rate, median days to a reply, how far jobs got (started, recruiter screen, interviews, offer), and response rates by source and by fit. Use it for counts, totals and rates over time instead of working them out.",
		input: z.object({
			range: z
				.enum(ANALYTICS_RANGES)
				.default('4w')
				.describe("'4w', '8w' or 'layoff' (since the layoff)"),
		}),
		run: (raw) => {
			const input = z.object({ range: z.enum(ANALYTICS_RANGES).default('4w') }).parse(raw);
			const a = analyticsFor(db, input.range, now);
			const rate = (r: {
				label: string;
				n: number;
				replied: number;
				rate: number | null;
				few: boolean;
			}) => ({
				group: r.label,
				applications: r.n,
				replied: r.replied,
				ratePercent: r.rate,
				tooFewToCompare: r.few,
			});
			return record(
				{
					range:
						input.range === 'layoff'
							? 'since the layoff'
							: input.range === '8w'
								? 'last 8 weeks'
								: 'last 4 weeks',
					from: dayOrNull(a.weeks[0]?.start),
					to: dayLabel(a.today),
					applications: a.tiles.applications,
					replies: a.tiles.replies,
					responseRatePercent: a.tiles.rate,
					medianDaysToReply: a.tiles.medianDays,
					repliesWithKnownWait: a.tiles.medianFrom,
					...(a.dolOn
						? {
								dol: {
									requiredPerWeek: a.required,
									activitiesThisWeek: a.tiles.activitiesThisWeek,
									activitiesLastWeek: a.tiles.activitiesLastWeek,
									weeksMet: a.tiles.weeksMet,
									weeks: a.tiles.weeks,
								},
							}
						: {}),
					howFarJobsGot: a.funnel.map((s) => ({ stage: STAGE_LABELS[s.key], jobs: s.total })),
					recruiter: a.recruiter,
					bySource: a.bySource.map(rate),
					byFit: a.byFit.map(rate),
					weeks: a.weeks.map((w) => ({
						week: `${dayLabel(w.start)} to ${dayLabel(w.end)}`,
						...(a.dolOn ? { activities: w.activities, met: w.met } : {}),
						applications: w.applications,
						replies: w.replies,
					})),
				},
				[],
			);
		},
	};

	// A contact's jobs, as "Company · Title (role)".
	const contactJobs = (contactId: number) =>
		db
			.select({ id: job.id, title: job.title, company: company.name, role: jobContact.role })
			.from(jobContact)
			.innerJoin(job, eq(jobContact.jobId, job.id))
			.innerJoin(company, eq(job.companyId, company.id))
			.where(eq(jobContact.contactId, contactId))
			.orderBy(job.id)
			.all();
	const lastContactOf = (contactId: number) =>
		db
			.select({ last: max(interaction.date) })
			.from(interaction)
			.where(eq(interaction.contactId, contactId))
			.get()?.last ?? null;

	const list_contacts: Lookup = {
		description:
			'Lists contacts (recruiters, hiring managers, interviewers and others) with title, company, their jobs and the last day you were in touch; filter by part of a name or company. Use it to find a person, or who you know at a company.',
		input: z.object({
			name: z.string().max(100).optional().describe('Part of their name'),
			company: z.string().max(100).optional().describe('Part of their company'),
		}),
		run: (raw) => {
			const input = z
				.object({ name: z.string().max(100).optional(), company: z.string().max(100).optional() })
				.parse(raw);
			const has = (v: string | null, part?: string) =>
				!part?.trim() || (v ?? '').toLowerCase().includes(part.trim().toLowerCase());
			const people = db
				.select({
					id: contact.id,
					name: contact.name,
					title: contact.title,
					company: contact.company,
				})
				.from(contact)
				.orderBy(asc(contact.name))
				.all()
				.map((c) => ({ ...c, jobs: contactJobs(c.id) }))
				.filter(
					(c) =>
						has(c.name, input.name) &&
						(has(c.company, input.company) || c.jobs.some((j) => has(j.company, input.company))),
				);
			const items = people.slice(0, 25).map((c) => ({
				id: c.id,
				name: c.name,
				title: cleanOrNull(c.title),
				company: cleanOrNull(c.company),
				jobs: c.jobs.map(
					(j) => `${j.company} · ${j.title}${j.role ? ` (${j.role.replace('_', ' ')})` : ''}`,
				),
				lastContact: dayOrNull(lastContactOf(c.id)),
			}));
			const seen = people.slice(0, 25).flatMap((c) => c.jobs);
			return record(
				{ count: people.length, items },
				seen.map((j) => ({ kind: 'job' as const, id: j.id, label: j.company })),
			);
		},
	};

	const get_contact: Lookup = {
		description: `Returns one contact: title, company, notes, their jobs, your contact with them (emails with their attachments' file names, calls, meetings and messages, newest first) and open tasks for them. Never their email address or phone number. ${UNTRUSTED_RULE}`,
		input: z.object({ id: id.describe('The contact id') }),
		run: (raw) => {
			const input = z.object({ id }).parse(raw);
			const c = db.select().from(contact).where(eq(contact.id, input.id)).get();
			if (!c) return { found: false };
			const jobs = contactJobs(c.id);
			const talks = db
				.select({
					date: interaction.date,
					kind: interaction.kind,
					channel: interaction.channel,
					direction: interaction.direction,
					summary: interaction.summary,
					nextSteps: interaction.nextSteps,
					jobId: interaction.jobId,
					mailId: mailMessage.id,
					attachments: mailMessage.attachments,
					goneAt: mailMessage.goneAt,
				})
				.from(interaction)
				.leftJoin(mailMessage, eq(mailMessage.gmailId, interaction.gmailMessageId))
				.where(eq(interaction.contactId, c.id))
				.orderBy(desc(interaction.date), desc(interaction.id))
				.all();
			const open = tasks({ contactId: c.id, openOnly: true });
			return record(
				{
					found: true,
					contact: {
						id: c.id,
						name: c.name,
						title: cleanOrNull(c.title),
						company: cleanOrNull(c.company),
						notes: c.notes?.trim()
							? untrusted('contact_notes', scrub(c.notes).slice(0, MAX_DESCRIPTION))
							: null,
						jobs: jobs.map((j) => ({ id: j.id, job: `${j.company} · ${j.title}`, role: j.role })),
						contact: talks.slice(0, MAX_ACTIVITY).map((t) => ({
							day: dayLabel(t.date),
							what: t.channel ? CHANNEL_LABELS[t.channel] : t.kind,
							direction: t.direction,
							job: jobs.find((j) => j.id === t.jobId)?.company ?? null,
							summary: t.summary.trim()
								? untrusted('activity', scrub(t.summary).slice(0, MAX_DESCRIPTION))
								: null,
							nextSteps: cleanOrNull(t.nextSteps),
							...(t.mailId !== null
								? {
										attachments: attachmentsOf(t.attachments),
										...(t.goneAt !== null ? { deletedFromGmail: true } : {}),
									}
								: {}),
						})),
						...(talks.length > MAX_ACTIVITY ? { older: talks.length - MAX_ACTIVITY } : {}),
						openTasks: open.map(taskItem),
					},
				},
				[
					...jobs.map((j) => ({ kind: 'job' as const, id: j.id, label: j.company })),
					...open.map(taskSource),
				],
			);
		},
	};

	const search_guides: Lookup = {
		description:
			"Searches the app's user guides and returns the best-matching sections. Use it for how to do something in the app, where a setting is, or what a feature does.",
		input: z.object({
			query: z.string().min(1).max(200).describe('What to look for, in a few words'),
		}),
		run: (raw) => {
			const input = z.object({ query: z.string().min(1).max(200) }).parse(raw);
			const found = searchGuides(input.query);
			return record(
				{
					count: found.length,
					sections: found.map((s) => ({ guide: s.guide, section: s.heading, text: s.text })),
				},
				[],
			);
		},
	};

	/** A tailored version's number, whether it is approved, and its text, scrubbed and marked untrusted. */
	const draftItem = (row: VersionRow | undefined, label: string, text: (c: unknown) => string) =>
		row
			? {
					version: row.n,
					approved: row.approvedAt !== null,
					text: untrusted(label, scrub(text(row.content)).slice(0, MAX_DESCRIPTION)),
				}
			: null;
	const resumeText = (c: unknown) => {
		const r = c as TailoredResume;
		const facts = new Map(listFacts(db).map((f) => [f.id, f]));
		const roleName = (id: number) => {
			const f = facts.get(id);
			return f ? [f.title, f.company].filter(Boolean).join(', ') : '';
		};
		return [
			r.headline,
			r.summary?.text,
			...r.roles
				.filter((role) =>
					r.omittedRoles
						? !r.omittedRoles.includes(role.roleFactId)
						: !facts.get(role.roleFactId)?.onlyWhenRelevant,
				)
				.flatMap((role) => [
					roleName(role.roleFactId),
					...role.bullets.filter((b) => b.swap !== 'rejected').map((b) => `- ${b.text}`),
				]),
			...r.skillGroups.map(
				(g) =>
					`${g.label ? `${g.label}: ` : ''}${g.skillIds
						.map((id) => facts.get(id)?.text ?? '')
						.filter(Boolean)
						.join(', ')}`,
			),
			...(r.projects ?? []).map((p) => `Project: ${facts.get(p.factId)?.title ?? ''}. ${p.text}`),
		]
			.filter((line) => line?.trim())
			.join('\n');
	};
	const coverText = (c: unknown) => {
		const l = c as CoverLetter;
		return [l.opening, ...l.proofs.map((p) => p.text), l.close]
			.filter((t) => t.trim())
			.join('\n\n');
	};

	/** The application answers: the standard ones (work authorization, salary, start, relocation) and the written ones. */
	const answersItem = (row: VersionRow | undefined) => {
		if (!row) return null;
		const set = row.content as AnswerSet;
		return {
			version: row.n,
			approved: row.approvedAt !== null,
			standard: set.factual.map((f) => ({ question: f.label, answer: cleanOrNull(f.text) })),
			written: set.written.map((w) => ({
				question: untrusted('application_question', scrub(w.question)),
				answer: untrusted('application_answer', scrub(w.text).slice(0, MAX_DESCRIPTION)),
			})),
		};
	};

	const get_job_drafts: Lookup = {
		description: `Returns one job's tailored resume, cover letter and application answers: the latest version of each, its number, whether it is approved, and its text (null when there is none). Use it only when the question is about what one of them says. ${UNTRUSTED_RULE}`,
		input: z.object({ id: id.describe('The job id') }),
		run: (raw) => {
			const input = z.object({ id }).parse(raw);
			const j = getJob(db, input.id, now);
			if (!j) return { found: false };
			return record(
				{
					found: true,
					job: `${j.company.name} · ${j.title}`,
					resume: draftItem(latestVersion(db, j.id, 'resume'), 'resume', resumeText),
					coverLetter: draftItem(
						latestVersion(db, j.id, 'cover_letter'),
						'cover_letter',
						coverText,
					),
					applicationAnswers: answersItem(latestVersion(db, j.id, 'answers')),
				},
				[jobSource(j)],
			);
		},
	};

	const roundsInput = z.object({
		from: day.optional().describe('First day, YYYY-MM-DD'),
		to: day.optional().describe('Last day, YYYY-MM-DD'),
	});
	const list_rounds: Lookup = {
		description:
			'Lists interview rounds between two days (or all rounds) with day, time, length, people, how it happens and outcome; use it for questions about interviews.',
		input: roundsInput,
		run: (raw) => {
			const { from, to } = roundsInput.parse(raw);
			const found = rounds().filter((r) => {
				if (!from && !to) return true;
				if (!r.startsAt) return false;
				const d = dateIn(r.startsAt, tz);
				return (!from || d >= from) && (!to || d <= to);
			});
			return record({ count: found.length, items: found.map(roundItem) }, found.map(roundSource));
		},
	};

	const get_prep_brief: Lookup = {
		description:
			"Returns the saved prep brief for one interview round, or brief null when there isn't one yet; use it to answer what to prepare for a round.",
		input: z.object({ roundId: id.describe('The round id') }),
		run: (raw) => {
			const { roundId } = z.object({ roundId: id }).parse(raw);
			const row = rounds().find((r) => r.id === roundId);
			const read = row ? readBrief(db, roundId, null) : null;
			if (!row || !read) return { found: false };
			if (!read.brief) return record({ found: true, brief: null }, [roundSource(row)]);
			const b = read.brief;
			return record(
				{
					found: true,
					round: roundItem(row),
					stale: read.stale,
					brief: {
						summary: scrub(b.summary),
						people: b.people.map((p) => ({ name: p.name, summary: scrub(p.summary) })),
						roleNeeds: b.roleNeeds.map(scrub),
						matches: b.matches.map((m) => ({
							requirement: scrub(m.requirement),
							result: m.result,
							note: scrub(m.note),
						})),
						questions: b.questions.map((q) => ({
							question: scrub(q.question),
							story: cleanOrNull(q.story),
						})),
						askThem: b.askThem.map(scrub),
					},
				},
				[roundSource(row)],
			);
		},
	};

	const tasksInput = z.object({
		dueBy: day.optional().describe('Only tasks due on or before this day, YYYY-MM-DD'),
		openOnly: z.boolean().optional().describe('Only tasks not done yet (the default)'),
	});
	const list_tasks: Lookup = {
		description:
			'Lists tasks with title, due day and the job or contact they are for; use it for what is due or still to do.',
		input: tasksInput,
		run: (raw) => {
			const input = tasksInput.parse(raw);
			const found = tasks({ openOnly: input.openOnly ?? true, dueBy: input.dueBy });
			return record({ count: found.length, items: found.map(taskItem) }, found.map(taskSource));
		},
	};

	const dolInput = z.object({
		day: day.optional().describe('Any day in the week, YYYY-MM-DD; this week when left out'),
	});
	const dol_week: Lookup = {
		description:
			'Returns one DOL work-search week: its dates, logged and suggested entries, the count, how many are still needed and the target; use it for DOL questions.',
		input: dolInput,
		run: (raw) => {
			const input = dolInput.parse(raw);
			const view = weekView(db, input.day ?? todayIn(tz, new Date(now)), now);
			const target = readSettings(db).dol.required;
			const entry = (r: { type: string; date: string; employer: string; position: string }) => ({
				type: r.type,
				date: dayLabel(r.date),
				employer: scrub(r.employer),
				position: scrub(r.position),
			});
			const start = dayLabel(view.week.start);
			const end = dayLabel(view.week.end);
			return record(
				{
					// What to put in sources for this week.
					source: { kind: 'dol_week', id: 0, week: view.week.start },
					week: { start, end },
					logged: view.rows.map(entry),
					suggested: view.suggested.map(entry),
					count: view.summary.count,
					needed: Math.max(0, target - view.summary.count),
					target,
				},
				[{ kind: 'dol_week', id: 0, week: view.week.start, label: `${start} – ${end}` }],
			);
		},
	};

	const list_offers: Lookup = {
		description:
			'Lists the current offers and the baseline with their numbers, dates and worked-out totals, plus the difference in each total between every pair and which is higher; use it to compare offers.',
		input: z.object({}),
		run: () => {
			const items = listOfferItems(db);
			const current = items.filter((o) => o.kind === 'offer' && !o.job?.past);
			const baseline = items.find((o) => o.kind === 'baseline') ?? null;
			const shown = [...current, ...(baseline ? [baseline] : [])];
			const companies = current.map((o) => o.job?.company ?? '');
			const nameOf = (o: OfferItem) => {
				if (!o.job) return cleanOrNull(o.label) ?? 'Baseline';
				const twice = companies.filter((c) => c === o.job?.company).length > 1;
				return twice ? `${o.job.company} · ${o.job.title}` : o.job.company;
			};
			const differences: {
				a: string;
				b: string;
				line: (typeof MONEY_LINES)[number];
				difference: string;
				higher: string | null;
			}[] = [];
			const compare = (a: OfferItem, b: OfferItem) => {
				for (const line of MONEY_LINES) {
					const va = lineValue(a, line);
					const vb = lineValue(b, line);
					if (va == null || vb == null) continue;
					// As the Offers page: round each total to whole dollars, then subtract.
					const gap = Math.round(va) - Math.round(vb);
					const higher = gap === 0 ? null : gap > 0 ? nameOf(a) : nameOf(b);
					const difference = formatDollars(Math.abs(gap));
					differences.push({ a: nameOf(a), b: nameOf(b), line, difference, higher });
				}
			};
			current.forEach((a, i) => {
				for (const b of current.slice(i + 1)) compare(a, b);
			});
			if (baseline) for (const a of current) compare(a, baseline);
			const usd = (n: number | null) => (n == null ? null : formatDollars(n));
			const pct = (n: number | null) => (n == null ? null : `${n}%`);
			const offerItem = (o: OfferItem) => {
				return {
					id: o.id,
					kind: o.kind,
					name: nameOf(o),
					jobId: o.jobId,
					jobTitle: o.job?.title ?? null,
					baseSalary: usd(o.baseSalary),
					signingBonus: usd(o.signingBonus),
					bonusTarget: pct(o.bonusTargetPct),
					equityGrant: usd(o.equityGrant),
					vestYears: o.vestYears,
					cliffMonths: o.cliffMonths,
					match: pct(o.matchPct),
					matchCap: usd(o.matchCap),
					healthPremiumMonthly: usd(o.healthPremiumMonthly),
					ptoDays: o.ptoDays,
					workMode: o.workMode,
					workNote: cleanOrNull(o.workNote),
					start: dayOrNull(o.startDate),
					answerBy: dayOrNull(o.answerBy),
					notes: cleanOrNull(o.notes),
					totals: Object.fromEntries(MONEY_LINES.map((line) => [line, usd(lineValue(o, line))])),
				};
			};
			// The Offers page's "weigh them up", as last made: its points, and whether the offers changed since.
			const stored = db.select().from(offerWeigh).where(eq(offerWeigh.id, 1)).get();
			const byId = new Map(items.map((o) => [o.id, o]));
			const weighing = stored
				? {
						made: dayLabel(dateIn(new Date(stored.at).toISOString(), tz)),
						outOfDate:
							stored.inputsHash !== weighInputs(current, baseline, todayIn(tz, new Date(now))).hash,
						points: stored.points.map((p) => ({
							point: scrub(p.text),
							offers: p.offerIds.flatMap((oid) => {
								const o = byId.get(oid);
								return o ? [nameOf(o)] : [];
							}),
						})),
					}
				: null;
			return record(
				{ count: shown.length, items: shown.map(offerItem), differences, weighing },
				shown.map(
					(o): ChatSource => ({
						kind: 'offer',
						id: o.id,
						label: nameOf(o),
						...(o.jobId === null ? {} : { jobId: o.jobId }),
					}),
				),
			);
		},
	};

	const { dol_audit, ...rest } = moreLookups(db, now, tz, record);
	// The DOL audit only while tracking is on, like dol_week.
	const more = dolOn(db) ? { ...rest, dol_audit } : rest;
	return {
		// While DOL tracking is off the model isn't offered the DOL week at all.
		lookups: {
			list_jobs,
			get_job,
			get_job_activity,
			get_job_drafts,
			list_contacts,
			get_contact,
			list_rounds,
			get_prep_brief,
			list_tasks,
			...(dolOn(db) ? { dol_week } : {}),
			list_offers,
			get_analytics,
			search_guides,
			...more,
		},
		returned: () => ({ text: texts.join('\n'), sources: [...sources.values()] }),
	};
}
