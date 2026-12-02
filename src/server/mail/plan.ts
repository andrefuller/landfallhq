import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { dateIn } from '../../shared/dates.js';
import type { GoogleSettings } from '../../shared/google.js';
import {
	ALWAYS_AUTO,
	AUTO_KINDS,
	type ContactPayload,
	type FillContactPayload,
	type InterviewPayload,
	type LinkRoundPayload,
	NEVER_AUTO,
	type PayloadOf,
	type PersonRoundPayload,
	type PrepPayload,
	type ProposalKind,
	type StatusPayload,
	type TaskPayload,
} from '../../shared/mail.js';
import { contactByEmail } from '../contacts/match.js';
import {
	company,
	contact,
	interview,
	job,
	jobContact,
	mailMessage,
	proposal,
	status,
	task,
} from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { readSettings } from '../settings.js';
import { alreadyOnJob, applyItem, namedIn, ROUND_WINDOW, type Tx } from './apply.js';
import {
	APPLIED_SUBJECT,
	isHiringSystem,
	isNoReply,
	sameDomain,
	senderDomain,
	websiteDomain,
} from './prefilter.js';
import { quotedIn, squash } from './quote.js';
import type { MailRow, ReplyRead } from './read.js';

/**
 * What a read reply means for its job (spec §4): matched against the rounds, people and tasks the
 * job already has, so nothing they have is proposed again. The safe kinds are applied at once.
 */

const isoWithOffset = z.string().datetime({ offset: true });
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
/** Words that make a round a phone screen, when nothing better says what kind it is. */
export const SCREEN = /\b(phone|screen)/i;
/** Squashed and without accents, so "Renee Martin" in a mail is still "Renée Martin". */
const unaccent = (s: string) => squash(s.normalize('NFD').replace(/\p{M}/gu, ''));

/** A signature's contact line ("Phone: …", "Mobile …"): says nothing about the kind of round. */
const CONTACT_LINE = /^[ \t]*(phone|mobile|cell|tel|telephone|fax|direct|office)\b[^\n]*$/gim;
/** Words that look back on an interview that already happened: a thank-you or a follow-up. */
const PAST_INTERVIEW =
	/\b(thanks?( you)? (so much |again )?for (interviewing|meeting|speaking|chatting|talking|your time)|follow(ing)?[- ]up (on|after|from)|(great|nice|good|lovely|a pleasure) (to )?(speak|speaking|meet|meeting|chat|chatting|talk|talking)|enjoyed (our|the|your|meeting|speaking|chatting|talking)|after (our|your|the) (interview|call|chat|conversation)|(yesterday|last week)('s)? (interview|call|chat|conversation))/i;

type Round = typeof interview.$inferSelect;
type Item = {
	[K in ProposalKind]: {
		kind: K;
		payload: PayloadOf[K];
		evidence: string;
		/** Waits for their OK even when its kind is set to automatic. */
		ask?: boolean;
	};
}[ProposalKind];
type Person = {
	name: string;
	email?: string;
	phone?: string;
	title?: string;
	role?: ContactPayload['role'];
	evidence: string;
	/** Named in the email (people[]), not only its sender. */
	named: boolean;
};

const has = (list: readonly string[], k: string) => list.includes(k);

/** Applied at once: the always-safe kinds, and those they set to automatic. Never a status change. */
const isAuto = (kind: ProposalKind, prefs: GoogleSettings['whenEmailArrives']): boolean =>
	!has(NEVER_AUTO, kind) &&
	(has(ALWAYS_AUTO, kind) ||
		(has(AUTO_KINDS, kind) && prefs[kind as keyof typeof prefs] === 'auto'));

/** The closest round within two hours of any of the times (one ahead at most), compared as instants. */
function roundAt(rounds: Round[], times: { startsAt: string; evidence: string }[]) {
	let best: { round: Round; evidence: string; off: number } | null = null;
	for (const t of times) {
		const at = Date.parse(t.startsAt);
		for (const r of rounds) {
			const off = Math.abs(Date.parse(r.startsAt ?? '') - at);
			if (off <= ROUND_WINDOW && (best === null || off < best.off))
				best = { round: r, evidence: t.evidence, off };
		}
	}
	return best;
}

/** An earlier email already asks for this status change and they haven't answered it yet. */
const statusAsked = (tx: Tx, jobId: number, statusRole: StatusPayload['statusRole']) =>
	tx
		.select({ payload: proposal.payload })
		.from(proposal)
		.where(and(eq(proposal.jobId, jobId), eq(proposal.kind, 'status'), eq(proposal.state, 'open')))
		.all()
		.some((r) => (r.payload as StatusPayload).statusRole === statusRole);

/**
 * Inserts the proposals a read reply implies and applies the automatic ones, each with its undo
 * record. Does nothing while the message has live (open, applied or confirmed) proposals on this
 * job; after Not this job undid them, attaching it again, to any job, starts over. The caller
 * owns the transaction.
 * `own` is your addresses; they, and your own name (DOL settings, accents ignored), are never a person.
 */
export function planReply(
	tx: Tx,
	deps: Pick<Deps, 'now'> & { own: ReadonlySet<string> },
	msg: MailRow,
	read: ReplyRead,
	prefs: GoogleSettings['whenEmailArrives'],
	tz: string,
): void {
	const jobId = msg.jobId;
	if (jobId === null) return;
	const at = (deps.now ?? Date.now)();
	// Planned now: its card shows on Today even when nothing beyond logging it was done.
	tx.update(mailMessage).set({ plannedAt: at }).where(eq(mailMessage.id, msg.id)).run();
	if (
		tx
			.select({ id: proposal.id })
			.from(proposal)
			.where(
				and(
					eq(proposal.mailMessageId, msg.id),
					eq(proposal.jobId, jobId),
					inArray(proposal.state, ['open', 'applied', 'confirmed']),
				),
			)
			.get()
	)
		return;
	const theJob = tx
		.select({
			companyId: job.companyId,
			company: company.name,
			website: company.website,
			statusId: job.statusId,
			statusRole: status.role,
		})
		.from(job)
		.innerJoin(company, eq(job.companyId, company.id))
		.innerJoin(status, eq(job.statusId, status.id))
		.where(eq(job.id, jobId))
		.get();
	if (!theJob) return;
	const items: Item[] = [];

	// A status change first: it matters most, and only they can make it.
	if (read.signal === 'rejection' || read.signal === 'offer') {
		const statusRole = read.signal === 'rejection' ? 'rejected' : 'offer';
		if (theJob.statusRole !== statusRole && !statusAsked(tx, jobId, statusRole))
			items.push({
				kind: 'status',
				// The status it moves from: confirming after they changed it themselves is a conflict.
				payload: { statusRole, fromStatusId: theJob.statusId } satisfies StatusPayload,
				evidence: read.evidence,
			});
	}

	// A hiring system's "Thank you for applying" for a job still Saved: they applied that day.
	if (
		theJob.statusRole === 'saved' &&
		(read.signal === 'none' || read.signal === 'request') &&
		APPLIED_SUBJECT.test(msg.subject) &&
		!statusAsked(tx, jobId, 'applied')
	)
		items.push({
			kind: 'status',
			payload: {
				statusRole: 'applied',
				fromStatusId: theJob.statusId,
				date: dateIn(new Date(msg.date).toISOString(), tz),
			} satisfies StatusPayload,
			evidence: msg.subject.trim(),
		});

	// The round: one at a time the email gives, else the next upcoming one it's about.
	const rounds = tx
		.select()
		.from(interview)
		.where(and(eq(interview.jobId, jobId), ne(interview.outcome, 'cancelled')))
		.orderBy(asc(interview.id))
		.all();
	const times = read.times.filter((t) => isoWithOffset.safeParse(t.startsAt).success);
	let round: Round | null = null;
	let roundEvidence = '';
	/** A new round to propose; `startsAt` null when it needs a time. */
	let newRound: { startsAt: string | null; evidence: string } | null = null;
	const upcoming = rounds.filter((r) => Date.parse(r.startsAt ?? '') > msg.date);
	// A time already gone that is no round's is never a new round, nor a reason to link the next.
	const ahead = times.filter((t) => Date.parse(t.startsAt) > msg.date);
	// Several times ahead are slots to choose from ("Tue 3pm or Wed 2pm?"), none of them agreed:
	// no round is linked or made at any of them, only one that needs a time.
	const offered = ahead.length > 1;
	const timed = offered ? null : roundAt(rounds, times);
	if (offered) {
		newRound = { startsAt: null, evidence: ahead.map((t) => t.evidence).join('\n') };
	} else if (timed) {
		round = timed.round;
		roundEvidence = timed.evidence;
	} else if (ahead[0]) {
		newRound = { startsAt: ahead[0].startsAt, evidence: ahead[0].evidence };
	} else if (times.length > 0) {
		// Only past times, none of them a round: nothing to link or add.
	} else if (
		read.aboutInterview &&
		(read.aboutInterview.past || PAST_INTERVIEW.test(read.aboutInterview.evidence))
	) {
		// A thank-you or follow-up: the round that happened last, never the next one.
		const last = rounds
			.filter((r) => Date.parse(r.startsAt ?? '') <= msg.date)
			.sort((a, b) => Date.parse(b.startsAt ?? '') - Date.parse(a.startsAt ?? ''))[0];
		if (last) {
			round = last;
			roundEvidence = read.aboutInterview.evidence;
		}
	} else if (read.aboutInterview) {
		// About "the interview" with no usable time: the one upcoming round. With several it can't
		// tell which, so nothing is linked and nothing new proposed; with none, a round needing a time.
		if (upcoming.length === 1 && upcoming[0]) {
			round = upcoming[0];
			roundEvidence = read.aboutInterview.evidence;
		} else if (upcoming.length === 0)
			newRound = { startsAt: null, evidence: read.aboutInterview.evidence };
	} else if (read.signal === 'interview') {
		// An invitation to schedule a new round: never linked to one already booked.
		newRound = { startsAt: null, evidence: read.evidence };
	}
	// What an earlier email already proposes and they haven't decided: the same new round or task.
	const waiting = tx
		.select({ kind: proposal.kind, payload: proposal.payload })
		.from(proposal)
		.where(
			and(
				eq(proposal.jobId, jobId),
				eq(proposal.state, 'open'),
				inArray(proposal.kind, ['interview', 'task']),
			),
		)
		.all();
	const sameTime = (a: string | undefined, b: string | null) =>
		a === undefined || b === null ? a === undefined && b === null : Date.parse(a) === Date.parse(b);
	const proposed = newRound?.startsAt;
	if (
		proposed !== undefined &&
		waiting.some(
			(w) => w.kind === 'interview' && sameTime((w.payload as InterviewPayload).startsAt, proposed),
		)
	)
		newRound = null;
	if (round) {
		items.push({
			kind: 'link_round',
			payload: {
				interviewId: round.id,
				round: round.round,
				startsAt: round.startsAt,
			} satisfies LinkRoundPayload,
			evidence: roundEvidence,
		});
	} else if (newRound) {
		const kind =
			read.roundKind ??
			(SCREEN.test(`${msg.subject}\n${msg.text.slice(0, 2_000).replace(CONTACT_LINE, '')}`)
				? 'phone_screen'
				: 'other');
		items.push({
			kind: 'interview',
			payload: {
				kind,
				...(newRound.startsAt ? { startsAt: newRound.startsAt } : {}),
			} satisfies InterviewPayload,
			evidence: newRound.evidence,
		});
	}

	const me = readSettings(tx).contact;
	// Your full name only: a first name alone would also match other people.
	const ownName = me.firstName.trim() && me.lastName.trim() ? `${me.firstName} ${me.lastName}` : '';
	items.push(...people(tx, deps.own, ownName, msg, read, jobId, theJob, round));

	// The next step, unless an open task already says the same.
	const title =
		read.nextStep?.title.trim() ||
		(read.signal === 'request'
			? read.request?.trim() || 'Reply to their request'
			: read.signal === 'assessment'
				? 'Complete the assessment'
				: '');
	const open = tx
		.select({ title: task.title })
		.from(task)
		.where(and(eq(task.jobId, jobId), isNull(task.doneAt)))
		.all();
	const asked = waiting
		.filter((w) => w.kind === 'task')
		.map((w) => (w.payload as TaskPayload).title);
	if (title && ![...open.map((t) => t.title), ...asked].some((t) => squash(t) === squash(title))) {
		const due = read.nextStep?.due?.trim();
		const dueDate = due
			? isoDay.test(due) || isoWithOffset.safeParse(due).success
				? due
				: undefined
			: (round?.startsAt ?? undefined);
		items.push({
			kind: 'task',
			payload: { title, ...(dueDate ? { dueDate } : {}) } satisfies TaskPayload,
			evidence: read.nextStep?.evidence ?? read.evidence,
		});
	}

	// The tips, unless an earlier email's copy already put them there.
	const prep = {
		interviewId: round?.id ?? null,
		tips: read.prepTips.map((t) => t.text),
	} satisfies PrepPayload;
	if (read.prepTips.length > 0 && !alreadyOnJob(tx, jobId, 'prep', prep))
		items.push({
			kind: 'prep',
			payload: prep,
			evidence: read.prepTips.map((t) => t.evidence).join('\n'),
		});

	for (const it of items) {
		const row = tx
			.insert(proposal)
			.values({
				mailMessageId: msg.id,
				jobId,
				kind: it.kind,
				payload: it.payload,
				evidence: it.evidence,
				createdAt: at,
			})
			.returning()
			.get();
		if (it.ask || !isAuto(it.kind, prefs)) continue;
		if (it.kind === 'interview' && !it.payload.startsAt) continue;
		try {
			// Its own savepoint: an item that fails stays open for them, and the rest still land.
			tx.transaction((inner) => {
				const undo = applyItem(inner, row, msg, at, tz);
				inner
					.update(proposal)
					.set({ state: 'applied', undo, decidedAt: at })
					.where(eq(proposal.id, row.id))
					.run();
			});
		} catch (e) {
			// Left open: they see it under Your OK. Never the email's contents in the log.
			console.error(
				`mail: automatic ${it.kind} (proposal ${row.id}) failed; left for their OK:`,
				e instanceof Error ? e.message : e,
			);
		}
	}
}

const digits = (s: string) => s.replace(/\D/g, '');

/** True when a phone number's digits are one of the email's numbers (or within one, or it within them). */
function phoneIn(phone: string, all: string): boolean {
	const want = digits(phone);
	if (want.length < 7) return false;
	return (all.match(/[\d+(][\d\s().+-]*\d/g) ?? [])
		.map(digits)
		.some((run) => run.length >= 7 && (run.includes(want) || want.includes(run)));
}

/**
 * A person's details as the email itself gives them (final review I3): an email, phone or title
 * the AI returned is kept only when that value appears in the subject or text (spacing and case
 * aside; a phone by its digits). The sender's address comes from the From header and stands.
 */
function stated(p: Person, msg: MailRow): Person {
	if (!p.named) return p;
	const all = `${msg.subject}\n${msg.text}`;
	const inText = (v: string | undefined) => {
		const x = v?.trim();
		return x && quotedIn(x, msg.subject, msg.text) ? x : undefined;
	};
	const phone = p.phone?.trim();
	return {
		...p,
		email: inText(p.email),
		phone: phone && phoneIn(phone, all) ? phone : undefined,
		title: inText(p.title),
	};
}

/** The people the email names, and its sender, matched against their contacts. */
function people(
	tx: Tx,
	own: ReadonlySet<string>,
	ownName: string,
	msg: MailRow,
	read: ReplyRead,
	jobId: number,
	theJob: { companyId: number; company: string; website: string | null },
	round: Round | null,
): Item[] {
	const lower = (s: string | undefined) => s?.trim().toLowerCase() ?? '';
	const sender = lower(msg.fromEmail);
	// Mail from an address they don't know (not a contact, the company's domain or a hiring system)
	// can name anyone: what it says about people is only offered, never done on its own.
	const trusted =
		(sender !== '' && contactByEmail(tx, sender) !== null) ||
		isHiringSystem(sender) ||
		sameDomain(websiteDomain(theJob.website), senderDomain(sender));
	// Their own address is never a person, even when the email doesn't spell it out.
	const all: Person[] = read.people
		.filter((p) => !own.has(lower(p.email)))
		.map((p) => stated({ ...p, named: true }, msg));
	// Hiring systems and no-reply senders aren't people; people they name still are.
	if (!isHiringSystem(sender) && !isNoReply(sender))
		all.push({
			name: msg.fromName.trim() || msg.fromEmail,
			email: msg.fromEmail,
			evidence: msg.fromEmail,
			named: false,
		});

	const onJob = new Set(
		tx
			.select({ id: jobContact.contactId })
			.from(jobContact)
			.where(eq(jobContact.jobId, jobId))
			.all()
			.map((r) => r.id),
	);
	const everyone = tx.select().from(contact).orderBy(asc(contact.id)).all();
	const atCompany = (c: (typeof everyone)[number]) =>
		onJob.has(c.id) ||
		c.companyId === theJob.companyId ||
		squash(c.company ?? '') === squash(theJob.company);
	const pending = tx
		.select({ payload: proposal.payload })
		.from(proposal)
		.where(and(eq(proposal.jobId, jobId), eq(proposal.kind, 'contact'), eq(proposal.state, 'open')))
		.all()
		.map((r) => r.payload as ContactPayload);

	const items: Item[] = [];
	const seenIds = new Set<number>();
	// The sender writes about the round; they go on it only when the email says they interview.
	const senderId = (sender ? contactByEmail(tx, sender) : null) ?? msg.contactId;
	const seenKeys = new Set<string>();
	for (const p of all) {
		const email = lower(p.email);
		const name = p.name.trim();
		if (!name || (email && own.has(email))) continue;
		if (unaccent(ownName) !== '' && unaccent(name) === unaccent(ownName)) continue;
		const id =
			(email ? contactByEmail(tx, email) : null) ??
			everyone.find((c) => atCompany(c) && squash(c.name) === squash(name))?.id ??
			null;
		if (id === null) {
			const key = email || squash(name);
			if (seenKeys.has(key) || seenKeys.has(squash(name))) continue;
			seenKeys.add(key).add(squash(name));
			// One open proposal per person per job, across emails.
			const already = pending.some((c) =>
				email ? lower(c.email) === email : !c.email && squash(c.name) === squash(name),
			);
			if (already) continue;
			items.push({
				kind: 'contact',
				payload: {
					name,
					email: p.email?.trim() ?? '',
					...(p.title?.trim() ? { title: p.title.trim() } : {}),
					...(p.role ? { role: p.role } : {}),
				} satisfies ContactPayload,
				evidence: p.evidence,
				ask: !trusted,
			});
			continue;
		}
		if (seenIds.has(id)) continue;
		seenIds.add(id);
		seenKeys.add(squash(name));
		if (email) seenKeys.add(email);
		const c = everyone.find((r) => r.id === id);
		if (!c) continue;

		// Only empty fields, and never an address another contact already has.
		const fields: FillContactPayload['fields'] = {};
		// An unknown sender changes no one, and puts no one on a round.
		const blank = (s: string | null) => !s?.trim();
		if (email && blank(c.email) && contactByEmail(tx, email) === null)
			fields.email = p.email?.trim();
		if (p.phone?.trim() && blank(c.phone)) fields.phone = p.phone.trim();
		if (p.title?.trim() && blank(c.title)) fields.title = p.title.trim();
		if (trusted && Object.keys(fields).length > 0)
			items.push({
				kind: 'fill_contact',
				payload: { contactId: id, name: c.name, fields } satisfies FillContactPayload,
				evidence: p.evidence,
			});

		// Someone named for the round (a recruiter only arranges it) goes on it.
		const forRound =
			trusted &&
			round !== null &&
			p.named &&
			p.role !== 'recruiter' &&
			(id !== senderId || p.role === 'interviewer');
		if (round && forRound) {
			if (!(onJob.has(id) && namedIn(round.people, c.name)))
				items.push({
					kind: 'person_round',
					payload: {
						contactId: id,
						name: c.name,
						interviewId: round.id,
						addToJob: !onJob.has(id),
					} satisfies PersonRoundPayload,
					evidence: p.evidence,
				});
		} else if (!onJob.has(id)) {
			// Known, but not on this job yet: their OK links them.
			if (pending.some((x) => x.existingContactId === id)) continue;
			items.push({
				kind: 'contact',
				payload: {
					name: c.name,
					email: p.email?.trim() || c.email || '',
					existingContactId: id,
					...(p.role ? { role: p.role } : {}),
				} satisfies ContactPayload,
				evidence: p.evidence,
				ask: !trusted,
			});
		}
	}
	return items;
}
