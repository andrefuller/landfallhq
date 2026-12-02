import { createHash } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { AiProvider } from '../../shared/ai.js';
import type { FactRow } from '../../shared/api.js';
import type {
	BriefContent,
	BriefHeader,
	BriefMatch,
	BriefResponse,
	StoredBrief,
} from '../../shared/brief.js';
import { dateIn } from '../../shared/dates.js';
import { modelName } from '../ai/models.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { logoUrl } from '../companies/logo.js';
import type { Db } from '../db/client.js';
import {
	company,
	contact,
	interaction,
	interview,
	interviewBrief,
	job,
	jobContact,
} from '../db/schema.js';
import { currentFactIds } from '../jobs/fit.js';
import { normalize } from '../jobs/paste.js';
import { factsForPrompt, hasProfile, listFacts } from '../profile/repo.js';
import { readSettings } from '../settings.js';

/** What the AI returns. Code checks every citation before anything is shown or stored. */
export const briefOutput = z.object({
	summary: z.object({ text: z.string(), factIds: z.array(z.number().int()) }),
	focus: z.string(),
	people: z.array(z.object({ name: z.string(), summary: z.string() })),
	roleNeeds: z.array(z.string()),
	matches: z.array(
		z.object({
			requirement: z.string(),
			result: z.enum(['met', 'partial', 'gap']),
			factIds: z.array(z.number().int()),
			note: z.string(),
		}),
	),
	questions: z.array(
		z.object({ question: z.string(), story: z.string(), factIds: z.array(z.number().int()) }),
	),
	askThem: z.array(z.string()),
});
export type BriefOutput = z.infer<typeof briefOutput>;

export function briefSystem(name: string): string {
	return `You write ${name}'s prep brief for a job interview. ${UNTRUSTED_RULE}
This brief is for ${name}, who reads it before the interview. Write to ${name} as "you" ("You led…"), and write each story in the first person, as ${name} would tell it aloud ("I led the migration…"). Never refer to ${name} in the third person.
- summary: one line on where ${name} is strong for this role, citing in factIds the profile fact ids that show it. If there is no profile or nothing to cite, leave text empty with no factIds.
- focus: one line on what this interview and role will focus on and what to prepare for. focus never describes ${name}, ${name}'s experience or ${name}'s strengths.
- people: one entry per person listed under "People", described only from the notes and interactions given for them. If nothing is given about a person, say nothing about them. Never add anything you know or guess about a person or the company from outside this prompt; there is no online lookup.
- roleNeeds: what the role needs, from the posting, the job notes and the interactions.
- matches: one per requirement, marked met, partial or gap. Cite in factIds the profile fact ids that show it, using only ids from the profile list. Never state anything about ${name} that is not in a fact you cite. If you are unsure, mark it gap. A gap is stated plainly with the advice to prepare an honest answer; never stretch a fact to cover it.
- questions: likely interview questions, each with ${name}'s best story, told in the first person. A story may use only ${name}'s profile facts and must cite them in factIds.
- askThem: good questions for ${name} to ask them.
If the profile says (no profile), return no matches and leave every story empty with no factIds.`;
}

const MAX_DESCRIPTION = 30_000;

export type BriefPersonRef = { name: string; contactId: number | null; known: boolean };

const list = (items: string[]) => (items.length ? items.map((s) => `- ${s}`).join('\n') : '(none)');

/** Names in the interview's People field: split on commas, semicolons and " and ". */
const splitNames = (people: string | null) =>
	(people ?? '')
		.split(/\s*[,;]\s*|\s+and\s+/i)
		.map((s) => s.trim())
		.filter(Boolean);

/** Everything the brief is made from, in a stable order so the same data gives the same prompt. */
export function briefContext(
	db: Db,
	interviewId: number,
): { prompt: string; people: BriefPersonRef[]; header: BriefHeader } | null {
	const found = db
		.select({ interview, job, company })
		.from(interview)
		.innerJoin(job, eq(interview.jobId, job.id))
		.innerJoin(company, eq(job.companyId, company.id))
		.where(eq(interview.id, interviewId))
		.get();
	if (!found) return null;
	const { interview: iv, job: j, company: co } = found;
	const timeZone = readSettings(db).dol.timeZone;

	const linked = db
		.select({ contact })
		.from(jobContact)
		.innerJoin(contact, eq(jobContact.contactId, contact.id))
		.where(eq(jobContact.jobId, j.id))
		.orderBy(asc(contact.id))
		.all()
		.map((r) => r.contact);
	const contactIds = linked.map((c) => c.id);
	const talks = contactIds.length
		? db
				.select()
				.from(interaction)
				.where(inArray(interaction.contactId, contactIds))
				.orderBy(asc(interaction.date), asc(interaction.id))
				.all()
		: [];
	const byName = new Map(linked.map((c) => [normalize(c.name), c]));

	// People named on the interview first, then the job's other linked contacts.
	const seen = new Set<string>();
	const people: (BriefPersonRef & { row: (typeof linked)[number] | null })[] = [];
	for (const name of [...splitNames(iv.people), ...linked.map((c) => c.name)]) {
		const key = normalize(name);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		const row = byName.get(key) ?? null;
		const known =
			!!row &&
			(!!row.title?.trim() || !!row.notes?.trim() || talks.some((t) => t.contactId === row.id));
		people.push({ name: row?.name ?? name, contactId: row?.id ?? null, known, row });
	}

	const personBlock = (p: (typeof people)[number]) => {
		if (!p.known || !p.row) return `- ${untrusted('person', p.name)}: (nothing known)`;
		const row = p.row;
		const lines = [`- ${untrusted('person', `${p.name}${row.title ? `, ${row.title}` : ''}`)}`];
		if (row.notes?.trim()) lines.push(untrusted('contact_notes', row.notes));
		const theirs = talks.filter((t) => t.contactId === row.id);
		if (theirs.length)
			lines.push(
				untrusted(
					'interactions',
					theirs.map((t) => `${t.date} ${t.kind}: ${t.summary}`).join('\n'),
				),
			);
		return lines.join('\n');
	};

	const jobTalks = db
		.select()
		.from(interaction)
		.where(eq(interaction.jobId, j.id))
		.orderBy(asc(interaction.date), asc(interaction.id))
		.all();

	const posting = [
		`Must-haves:\n${list(j.mustHaves)}`,
		`Nice-to-haves:\n${list(j.niceToHaves)}`,
		`Description:\n${(j.description ?? '').slice(0, MAX_DESCRIPTION)}`,
	].join('\n\n');
	const companyText = [
		`Name: ${co.name}`,
		co.size ? `Size: ${co.size}` : '',
		co.industry ? `Industry: ${co.industry}` : '',
		co.description ? `Description: ${co.description}` : '',
	]
		.filter(Boolean)
		.join('\n');

	const sections = [
		`Profile (cite these ids):\n${hasProfile(db) ? factsForPrompt(db) : '(no profile)'}`,
		`Interview: round ${iv.round ?? 1}, ${iv.kind}${iv.startsAt ? `, on ${dateIn(iv.startsAt, timeZone)}` : ''}`,
		`Job:\n${untrusted('job', `Title: ${j.title}\nCompany: ${co.name}`)}`,
		untrusted('posting', posting),
		`Company:\n${untrusted('company', companyText)}`,
		j.notes?.trim() ? `Job notes:\n${untrusted('job_notes', j.notes)}` : '',
		jobTalks.length
			? `Interactions about this job:\n${untrusted(
					'job_interactions',
					jobTalks.map((t) => `${t.date} ${t.kind}: ${t.summary}`).join('\n'),
				)}`
			: '',
		`People:\n${people.length ? people.map(personBlock).join('\n') : '(none)'}`,
		iv.prepNotes?.trim() ? `Their prep notes:\n${untrusted('prep_notes', iv.prepNotes)}` : '',
	];

	return {
		prompt: sections.filter(Boolean).join('\n\n'),
		people: people.map(({ name, contactId, known }) => ({ name, contactId, known })),
		header: {
			company: co.name,
			logoUrl: logoUrl(co.id, co.logoStoredName, co.logoUpdatedAt),
			jobTitle: j.title,
			round: iv.round ?? 1,
			kind: iv.kind,
			startsAt: iv.startsAt ?? '',
			location: iv.location,
			timeZone,
		},
	};
}

export const briefHash = (prompt: string): string =>
	createHash('sha256').update(prompt).digest('hex');

/** The AI's output or a stored brief: both are checked the same way. */
type CheckInput = (
	| { summary: { text: string; factIds: number[] } }
	| { claim: { text: string; factIds: number[] } | null }
) & {
	focus: string;
	people: { name: string; summary: string }[];
	roleNeeds: string[];
	matches: (BriefOutput['matches'][number] & { downgraded?: boolean })[];
	questions: { question: string; story: string | null; factIds: number[] }[];
	askThem: string[];
};

/**
 * H1: a claim about the applicant stands only when every id it cites is a real fact, and it cites one.
 * Otherwise a met or partial match becomes a gap, a story is dropped (its question stays) and the
 * summary falls back to `focus`, which never describes them. People are only the context's people.
 */
export function checkBrief(
	raw: CheckInput,
	validIds: Set<number>,
	people: BriefPersonRef[],
	profile: boolean,
): StoredBrief {
	// Any id that is not a fact (made up, or deleted since) makes the whole claim uncited.
	const cited = (ids: number[]) =>
		profile && ids.length > 0 && ids.every((id) => validIds.has(id)) ? [...new Set(ids)] : null;
	const said = new Map(raw.people.map((p) => [normalize(p.name), p.summary]));
	const matches: BriefMatch[] = profile
		? raw.matches.map((m) => {
				const ids = cited(m.factIds);
				const downgraded = m.result !== 'gap' && ids === null;
				const factIds = ids ?? [];
				return {
					requirement: m.requirement,
					result: downgraded ? 'gap' : m.result,
					factIds,
					// A downgraded claim loses its note: the note justified a claim with no valid citation.
					note: downgraded ? '' : m.note,
					downgraded: downgraded || !!m.downgraded,
				};
			})
		: [];
	const rawClaim = 'claim' in raw ? raw.claim : raw.summary;
	const claimIds = rawClaim?.text.trim() ? cited(rawClaim.factIds) : null;
	const claim = rawClaim && claimIds ? { text: rawClaim.text, factIds: claimIds } : null;
	return {
		summary: claim?.text ?? raw.focus,
		focus: raw.focus,
		claim,
		people: people.map((p) => ({
			...p,
			summary: p.known ? (said.get(normalize(p.name)) ?? '') : '',
		})),
		roleNeeds: raw.roleNeeds,
		matches,
		questions: raw.questions.map((q) => {
			const factIds = cited(q.factIds);
			const story = q.story?.trim() && factIds ? q.story : null;
			return { question: q.question, story, factIds: story && factIds ? factIds : [] };
		}),
		askThem: raw.askThem,
	};
}

/** Every fact id the brief cites. */
export const citedIds = (b: BriefContent): number[] => [
	...new Set([...b.matches.flatMap((m) => m.factIds), ...b.questions.flatMap((q) => q.factIds)]),
];

const MAX_BULLET_LABEL = 60;

/** A short evidence label: role → `Title · Company · 2021–2023`, bullet → its start, others → text. */
export function factLabel(f: FactRow): string {
	switch (f.kind) {
		case 'role': {
			const end = f.isCurrent ? 'present' : f.endYear;
			const years =
				f.startYear === null ? '' : end === null ? `${f.startYear}` : `${f.startYear}–${end}`;
			return [f.title, f.company, years].filter(Boolean).join(' · ');
		}
		case 'bullet':
			return (f.text ?? '').slice(0, MAX_BULLET_LABEL);
		default:
			return f.text ?? f.title ?? '';
	}
}

/**
 * The brief as the panel shows it: re-checked against the facts that exist now (Review Focus 5).
 * `startedAt` is when the generation now running began, or null when none is.
 */
export function readBrief(
	db: Db,
	interviewId: number,
	startedAt: number | null,
): BriefResponse | null {
	const ctx = briefContext(db, interviewId);
	if (!ctx) return null;
	const profile = hasProfile(db);
	const stored = db
		.select()
		.from(interviewBrief)
		.where(eq(interviewBrief.interviewId, interviewId))
		.get();
	let content: BriefContent | null = null;
	if (stored) {
		const {
			focus: _focus,
			claim: _claim,
			...shown
		} = checkBrief(stored.content, currentFactIds(db), ctx.people, profile);
		content = shown;
	}
	const cited = new Set(content ? citedIds(content) : []);
	const facts: Record<number, string> = {};
	for (const f of listFacts(db)) if (cited.has(f.id)) facts[f.id] = factLabel(f);
	return {
		header: ctx.header,
		brief:
			stored && content
				? {
						...content,
						createdAt: stored.createdAt,
						model: stored.model,
						modelName: modelName(db, stored.provider as AiProvider, stored.model),
					}
				: null,
		stale: !!stored && briefHash(ctx.prompt) !== stored.inputHash,
		generating: startedAt !== null,
		startedAt,
		noProfile: !profile,
		facts,
	};
}
