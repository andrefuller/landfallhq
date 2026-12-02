import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { type InteractionChannel, isoDate, type Ws5Method } from '../../shared/api.js';
import { dateIn, zonedIso } from '../../shared/dates.js';
import type {
	CompanyProposal,
	ContactDraft,
	FieldConflict,
	JobChoice,
	ThreadDol,
	ThreadInteraction,
	ThreadReview,
} from '../../shared/thread.js';
import { linkCompanyId, matchContact } from '../contacts/match.js';
import type { Db } from '../db/client.js';
import { company, contact, interview, job, status, task as taskRow } from '../db/schema.js';
import { normalize, similarTitle } from '../jobs/paste.js';
import { ROUND_WINDOW } from '../mail/apply.js';
import { squash } from '../mail/quote.js';
import type { ThreadExtract } from './extract.js';

const clip = (s: string | null | undefined, max: number): string | undefined => {
	const t = s?.trim().slice(0, max);
	return t ? t : undefined;
};
const validDate = (s: string | null | undefined): string | null =>
	s && isoDate.safeParse(s).success ? s : null;
const validTime = (s: string | null | undefined): string | null =>
	s && /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : null;
const httpUrl = (s: string | undefined): string | null => {
	const t = clip(s, 2000);
	return t && z.url().safeParse(t).success && /^https?:\/\//i.test(t) ? t : null;
};
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const DAY = 24 * 60 * 60 * 1000;

// A video call names no service, and "other" no channel: they pick the real method.
const METHOD: Record<InteractionChannel, Ws5Method | ''> = {
	email: 'Email',
	linkedin: 'Web site',
	phone: 'Phone',
	video: '',
	in_person: 'In person',
	other: '',
};

const CONTACT_MAX: Record<keyof ContactDraft, number> = {
	name: 200,
	title: 200,
	company: 200,
	email: 320,
	phone: 100,
	linkedinUrl: 2000,
	bookingUrl: 2000,
};
const CONTACT_FIELDS = Object.keys(CONTACT_MAX) as (keyof ContactDraft)[];

/** Empty fields the incoming value would fill, and fields where both are set and differ. */
function compare<K extends string>(
	fields: readonly K[],
	existing: Partial<Record<K, string | null>>,
	incoming: Partial<Record<K, string | undefined | null>>,
): { fill: K[]; conflicts: FieldConflict[] } {
	const fill: K[] = [];
	const conflicts: FieldConflict[] = [];
	for (const field of fields) {
		const next = incoming[field];
		if (!next) continue;
		const prev = existing[field]?.trim();
		if (!prev) fill.push(field);
		else if (!same(prev, next)) conflicts.push({ field, existing: prev, incoming: next });
	}
	return { fill, conflicts };
}

function contactDraft(x: ThreadExtract['contact']): ContactDraft | null {
	const name = clip(x?.name, CONTACT_MAX.name);
	if (!x || !name) return null;
	const draft: ContactDraft = { name };
	for (const f of CONTACT_FIELDS) {
		const v = clip(x[f], CONTACT_MAX[f]);
		if (v) draft[f] = v;
	}
	return draft;
}

function companyProposal(
	db: Pick<Db, 'select'>,
	x: { name: string; website?: string } | null,
): CompanyProposal | null {
	const name = clip(x?.name, 200);
	if (!x || !name) return null;
	return { existingId: linkCompanyId(db, name), name, website: httpUrl(x.website) };
}

const NOTES_MAX = 10_000;

/** The lines joined, keeping only as many whole lines as fit in `max` characters. */
function wholeLines(lines: string[], max: number): string {
	let out = '';
	for (const line of lines) {
		const next = out ? `${out}\n${line}` : line;
		if (next.length > max) break;
		out = next;
	}
	return out;
}

/**
 * The employer's job with a similar title: an open one first (oldest), else the newest closed one,
 * so a second Confirm of a rejection reuses the job it just closed instead of adding another.
 */
export function matchJob(
	db: Pick<Db, 'select'>,
	companyId: number,
	title: string,
): typeof job.$inferSelect | undefined {
	const similar = db
		.select({ job, isEnd: status.isEnd })
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.companyId, companyId))
		.orderBy(job.id)
		.all()
		.filter((r) => similarTitle(r.job.title, title));
	return (similar.find((r) => !r.isEnd) ?? similar.filter((r) => r.isEnd).at(-1))?.job;
}

/** The employer's jobs, open ones first, then the most recently active. */
function jobsAt(db: Pick<Db, 'select'>, companyId: number): JobChoice[] {
	return db
		.select({
			id: job.id,
			title: job.title,
			status: status.label,
			isEnd: status.isEnd,
			at: job.lastActivityAt,
		})
		.from(job)
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.companyId, companyId))
		.all()
		.sort((a, b) => Number(a.isEnd) - Number(b.isEnd) || b.at - a.at)
		.map(({ id, title, status }) => ({ id, title, status }));
}

/** The interaction date: a stated or message-relative past date, else the paste date, flagged. */
function resolveDate(
	m: ThreadExtract['messages'][number],
	pasteDate: string,
): { date: string; dateFlagged: boolean } {
	const d = validDate(m.date);
	if (d && d <= pasteDate) {
		if (m.dateSource === 'stated' || m.dateSource === 'relative_to_message')
			return { date: d, dateFlagged: false };
		if (m.dateSource === 'relative_to_paste') return { date: d, dateFlagged: true };
	}
	return { date: pasteDate, dateFlagged: true };
}

/** Turns the AI's reading into proposals. All matching, dates and the H2 DOL rule live here. */
export function buildThreadReview(
	db: Pick<Db, 'select'>,
	out: ThreadExtract,
	ctx: {
		pasteDate: string;
		contactId?: number;
		jobId?: number;
		/** The stored email this paste contains (paste anyway); its message is marked already logged. */
		stored?: {
			/** The job the stored email is on. */
			jobId?: number;
			subject: string;
			date: number;
			fromEmail: string;
			fromName: string;
			timeZone: string;
		};
	},
): ThreadReview {
	const { pasteDate } = ctx;

	const draft = contactDraft(out.contact);
	const contactId =
		ctx.contactId ??
		(draft
			? matchContact(db, {
					...draft,
					company: draft.company || out.agency?.name || out.employer?.name,
				})
			: null);
	const existingContact =
		contactId === null
			? undefined
			: db.select().from(contact).where(eq(contact.id, contactId)).get();
	const reviewContact: ThreadReview['contact'] =
		draft || existingContact
			? {
					existingId: existingContact?.id ?? null,
					draft: draft ?? { name: existingContact?.name ?? '' },
					...(existingContact && draft
						? compare(CONTACT_FIELDS, existingContact, draft)
						: { fill: [], conflicts: [] }),
				}
			: null;
	// What is known of the person: the thread first, then the saved contact.
	const person = { ...existingContact, ...draft };

	const employer = companyProposal(db, out.employer);
	const agencyProposal = companyProposal(db, out.agency);
	const agency =
		agencyProposal && (!employer || normalize(agencyProposal.name) !== normalize(employer.name))
			? agencyProposal
			: null;

	const claims = out.recruiterClaims
		.map((c) => clip(c, 500))
		.filter((c): c is string => c !== undefined)
		.slice(0, 40);
	const notes = claims.length
		? wholeLines(
				[
					`Recruiter's claims (${person.name ?? 'recruiter'}, ${pasteDate}):`,
					...claims.map((c) => `- ${c}`),
				],
				NOTES_MAX,
			)
		: null;

	// No job title in the message (a rejection rarely names the role): the employer's only job, or
	// its jobs for them to pick from. Never nothing, which would save the email on no job at all.
	const employerJobs =
		ctx.jobId === undefined && !out.job && employer?.existingId != null
			? jobsAt(db, employer.existingId)
			: [];
	const existingJob =
		ctx.jobId !== undefined
			? db.select().from(job).where(eq(job.id, ctx.jobId)).get()
			: employer?.existingId != null && out.job
				? matchJob(db, employer.existingId, out.job.title)
				: employerJobs.length === 1
					? db
							.select()
							.from(job)
							.where(eq(job.id, (employerJobs[0] as JobChoice).id))
							.get()
					: undefined;
	const jobChoices = !existingJob && employerJobs.length > 1 ? employerJobs : undefined;
	const incomingJob = out.job
		? {
				title: clip(out.job.title, 200),
				location: clip(out.job.location, 500),
				workMode: out.job.workMode,
			}
		: null;
	const title = incomingJob?.title ?? existingJob?.title;
	const reviewJob: ThreadReview['job'] = title
		? {
				existingId: existingJob?.id ?? null,
				title,
				location: incomingJob?.location ?? existingJob?.location ?? null,
				workMode: incomingJob?.workMode ?? existingJob?.workMode ?? null,
				notes,
				...(existingJob && incomingJob
					? compare(['title', 'location', 'workMode'] as const, existingJob, incomingJob)
					: { fill: [], conflicts: [] }),
			}
		: null;
	const employerName =
		employer?.name ??
		(existingJob
			? db
					.select({ name: company.name })
					.from(company)
					.where(eq(company.id, existingJob.companyId))
					.get()?.name
			: undefined) ??
		'';

	const { stored } = ctx;
	const storedFrom = stored
		? [stored.fromEmail, stored.fromName.trim().split(/\s+/).length >= 2 ? stored.fromName : '']
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean)
		: [];
	const senderIsStored = [person.email, person.name].some(
		(s) => !!s && storedFrom.includes(s.trim().toLowerCase()),
	);
	const storedDay = stored ? dateIn(new Date(stored.date).toISOString(), stored.timeZone) : null;

	const interactions: ThreadInteraction[] = [];
	const dol: ThreadDol[] = [];
	out.messages.forEach((m, i) => {
		const key = `m${i}`;
		const { date, dateFlagged } = resolveDate(m, pasteDate);
		interactions.push({
			key,
			date,
			dateFlagged,
			kind: m.kind,
			channel: m.channel,
			direction: m.direction,
			summary: clip(m.summary, 5000) ?? 'Message',
			...(m.direction === 'inbound' && !dateFlagged && date === storedDay && senderIsStored
				? { alreadyLogged: true }
				: {}),
		});
		// H2 (raw AI date): a call/interview needs a valid date ≤ paste date; an outbound message any date but a future one; inbound messages never.
		// A date the AI marked "none" is a guess: it can't show that a call took place.
		const raw = m.dateSource === 'none' ? null : validDate(m.date);
		const eligible =
			m.kind === 'call' || m.kind === 'interview'
				? raw !== null && raw <= pasteDate
				: m.direction === 'outbound' && !(raw !== null && raw > pasteDate);
		if (!eligible) return;
		dol.push({
			interactionKey: key,
			date,
			dateFlagged,
			position: reviewJob?.title ?? '',
			employer: employerName,
			personNameTitle: person.name
				? person.title
					? `${person.name}, ${person.title}`
					: person.name
				: '',
			method: METHOD[m.channel],
			contactInfo: person.email || person.phone || person.linkedinUrl || '',
			result: '',
		});
	});

	const bookingUrl = person.bookingUrl ?? undefined;
	const taskTitle = clip(out.nextStep?.title, 500);
	const task = taskTitle
		? {
				title:
					bookingUrl && !taskTitle.includes(bookingUrl)
						? `${taskTitle} — ${bookingUrl}`.slice(0, 500)
						: taskTitle,
				dueDate: validDate(out.nextStep?.dueDate),
			}
		: null;

	const round = out.interview
		? {
				kind: out.interview.kind,
				date: validDate(out.interview.date),
				time: validTime(out.interview.time),
				people: clip(out.interview.people, 500) ?? '',
				location: clip(out.interview.location, 500) ?? '',
			}
		: null;

	// Paste anyway: the stored email's round and task are likely already on its job. A round of the
	// same kind within a day of the one read (the paste may read its time differently), any round
	// within two hours of it, or a task they already finished with the same title, is not offered.
	const onJob = stored ? (existingJob?.id ?? stored.jobId) : undefined;
	const roundHad = (r: NonNullable<typeof round>, jobId: number, tz: string): boolean => {
		if (!r.date) return false;
		const at = Date.parse(zonedIso(r.date, r.time ?? '12:00', tz));
		return db
			.select({ kind: interview.kind, startsAt: interview.startsAt })
			.from(interview)
			.where(and(eq(interview.jobId, jobId), ne(interview.outcome, 'cancelled')))
			.all()
			.some((x) => {
				const off = Math.abs(Date.parse(x.startsAt ?? '') - at);
				return off <= ROUND_WINDOW || (x.kind === r.kind && off <= DAY);
			});
	};
	const taskDone = (title: string, jobId: number): boolean =>
		db
			.select({ title: taskRow.title })
			.from(taskRow)
			.where(and(eq(taskRow.jobId, jobId), isNotNull(taskRow.doneAt)))
			.all()
			.some((t) => squash(t.title) === squash(title));

	return {
		pasteDate,
		channel: out.channel,
		direction: out.direction,
		contact: reviewContact,
		employer,
		agency,
		job: reviewJob,
		jobRole: 'recruiter',
		interactions,
		task:
			task && onJob !== undefined && stored && taskTitle && taskDone(taskTitle, onJob)
				? null
				: task,
		interview:
			round && onJob !== undefined && stored && roundHad(round, onJob, stored.timeZone)
				? null
				: round,
		rejection: out.rejection,
		dol,
		...(stored ? { storedSubject: stored.subject } : {}),
		...(jobChoices ? { jobChoices } : {}),
	};
}
