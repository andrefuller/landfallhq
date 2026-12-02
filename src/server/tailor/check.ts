// The H1 term check: code, never the AI, decides whether tailored text claims anything their
// cited facts don't support. Strict on purpose (spec M3 §5, main spec §7): some valid
// rewording is flagged, and they resolve it by removing it or adding it to their profile.

import type { FactRow } from '../../shared/api.js';
import type { CheckIssue } from '../../shared/resume.js';
import everydayWords from './everyday-words.json' with { type: 'json' };
import knownTerms from './known-terms.json' with { type: 'json' };
import { asciiDigits, numbersIn } from './numbers.js';

export type CheckContext = {
	facts: Map<number, FactRow>;
	profileTerms: Set<string>;
	/**
	 * Words that may stand alone as a name (step 4): every word of a one-word skill and of the
	 * group labels. A word of a multi-word skill ("Google" of "Google Cloud") is not one; the whole
	 * skill is, through `skillPhrases`.
	 */
	profileNames: Set<string>;
	skillPhrases: RegExp[];
	now: Date;
};

/**
 * Bundled terms that are also everyday English words a resume uses in lowercase. In tailored
 * text they count as terms only when capitalized and not an exempt first word ("in Go", but not
 * "go live"). Each entry names the everyday use that would otherwise be flagged. Any other
 * bundled term (docker, pandas, snowflake, ruby, node, rust, helm, flux, crystal, spark, …) is
 * checked in lowercase too: when a word is ambiguous, the check fails safe (rulings R12, R13),
 * so "per node" or "helm charts" is flagged and resolved by hand.
 */
const CAPITALIZED_ONLY = new Set([
	'go', // "go live", "go-to-market"
	'swift', // "swift delivery"
	'express', // "express interest"
	'spring', // "spring release"
	'rails', // "guard rails"
	'make', // "make decisions"
	'echo', // "echo the design"
	'fiber', // "fiber network" (telecom)
	'sketch', // "sketch out a plan"
	'notion', // "the notion of"
	'excel', // "excel at"
	'solid', // "solid foundation"
	'less', // "less toil"
	'sanity', // "sanity checks"
	'relay', // "relay feedback"
	'segment', // "customer segment"
	'linear', // "linear growth"
	'render', // "render pages"
	'combine', // "combine teams"
	'assembly', // "assembly line"
	'agile', // "agile teams"
	'react', // "react quickly"
	'rest', // "the rest of"
	'bootstrap', // "bootstrap a team"
]);

/** Words that may start the text or a sentence without being checked as a name. */
const STARTERS = new Set(knownTerms.sentenceStarters);
/**
 * Everyday words ("Removing", "Earlier", "However") that may start a sentence without being
 * checked as a name. Only in the name check: a bundled term at a sentence start keeps the
 * stricter STARTERS rule, so "React powers it." is still checked.
 */
export const EVERYDAY = new Set(everydayWords.extra);
export const DICTIONARY = new Set([...everydayWords.dictionary, ...everydayWords.modern]);

/**
 * An everyday word: hand-picked, or an -ing, -ed or -ly form whose word or stem is in the
 * dictionary ("Promoted": promote, "Shipped": ship, "Happily": happy). Nouns and names
 * ("Apple", "Globex") have no such ending, so they stay checked.
 */
function everyday(lower: string): boolean {
	if (EVERYDAY.has(lower)) return true;
	const m = /^([a-z]{2,}?)(ing|ed|ly)$/.exec(lower);
	if (!m) return false;
	const stem = m[1] as string;
	return [lower, stem, `${stem}e`, stem.slice(0, -1), stem.replace(/i$/, 'y')].some(
		(w) => w.length >= 3 && DICTIONARY.has(w),
	);
}
/**
 * A lowercase word that is plain English: two letters or fewer ("ve" of "I've"), with a digit
 * (a number, checked in step 5), in the dictionary, an everyday form, or the plural or
 * comparative of one ("services", "companies", "cheaper", "easiest"). Any other lowercase word
 * ("phd", "mit", "walmart") is checked as a name.
 */
function common(lower: string): boolean {
	if (lower.length <= 2 || /\p{N}/u.test(lower) || DICTIONARY.has(lower) || everyday(lower))
		return true;
	const m = /^(\p{L}{2,}?)(ies|iest|ier|es|est|er|s)$/u.exec(lower);
	if (!m) return false;
	const stem = m[1] as string;
	const y = m[2]?.startsWith('i') ? [`${stem}y`] : [];
	return [stem, `${stem}e`, stem.slice(0, -1), ...y].some(
		(w) => w.length >= 3 && (DICTIONARY.has(w) || everyday(w)),
	);
}
/** Teams and functions ("worked with Product and Design"): never a name to prove. */
const DEPARTMENTS = new Set([
	'product',
	'design',
	'engineering',
	'sales',
	'marketing',
	'finance',
	'legal',
	'operations',
	'support',
	'research',
	'analytics',
	'data',
	'security',
	'infrastructure',
	'platform',
	'people',
	'recruiting',
	'partnerships',
	'growth',
	'brand',
	'content',
	'compliance',
	'procurement',
	'accounting',
	'customer',
	'success',
	'hr',
	'it',
	'qa',
	'ux',
	'ui',
]);
const TITLES = new Set(knownTerms.titles.map((t) => t.toLowerCase()));

// Marks a bundled term found in the profile, as opposed to a plain word of it.
const TERM = 'term:';
const SYNTAX = /[\\^$.*+?()[\]{}|/]/g;
export const escapeRe = (s: string) => s.replace(SYNTAX, '\\$&');
const WORD_CHAR = '[\\p{L}\\p{N}]';
/** `body` as a whole word or phrase: no letter or digit right before or after it. */
export const bounded = (body: string, flags: string) =>
	new RegExp(`(?<!${WORD_CHAR})${body}(?!${WORD_CHAR})`, flags);

const terms = [
	...new Set([...knownTerms.technologies, ...knownTerms.titles].map((t) => t.toLowerCase())),
].sort((a, b) => b.length - a.length);
// Longest first, so "React Native" wins over "React" and "C++" over a shorter match.
const TERM_RE = bounded(`(${terms.map(escapeRe).join('|')})(s?)`, 'giu');

/** The bundled terms (technologies and titles) in `s`, lowercase: "Moved to Kubernetes" → ["kubernetes"]. */
export const termsIn = (s: string) =>
	[...s.matchAll(TERM_RE)].map((m) => (m[1] as string).toLowerCase());

/** `s` with its bundled technologies blanked out, titles kept: "Senior Rust Engineer" → "Senior   Engineer". */
export const withoutTechnologies = (s: string) =>
	s.replace(TERM_RE, (m, t: string) => (TITLES.has(t.toLowerCase()) ? m : ' '));

const isUpper = (c: string | undefined) => c !== undefined && /\p{Lu}/u.test(c);

const ABBREVIATIONS = new Set([
	'vs',
	'etc',
	'inc',
	'ltd',
	'co',
	'corp',
	'approx',
	'incl',
	'dept',
	'no',
	'st',
	'mr',
	'ms',
	'mrs',
	'dr',
	'jr',
	'sr',
	'esp',
	'ca',
]);

/** Where the word at `index` sits: first word of the text, first of a later sentence, or neither. */
function position(text: string, index: number): 'text' | 'sentence' | null {
	const before = text.slice(0, index);
	const stripped = before.replace(/[\s"'“”‘’([•*\-–—]+$/u, '');
	if (stripped === '') return 'text';
	const gap = before.slice(stripped.length);
	if (gap.includes('\n')) return 'sentence';
	if (!/\s/.test(gap) || !/[.!?]$/.test(stripped)) return null;
	if (!stripped.endsWith('.')) return 'sentence';
	// The letters right before the period. None means a number, "%" or ")": a sentence end.
	const run = /(\p{L}*)\.$/u.exec(stripped)?.[1] ?? '';
	if (run === '') return 'sentence';
	// "e.g. Globex", "U.S. Bank": one letter after a period is an initialism, not a sentence end.
	if (run.length === 1 && stripped[stripped.length - 3] === '.') return null;
	return ABBREVIATIONS.has(run.toLowerCase()) ? null : 'sentence';
}

/**
 * The first word of the text or of a sentence is exempt only when it is a common sentence
 * starter ("Led", "The"), never a name like "Globex" (rulings R9, R11).
 */
function exempt(text: string, index: number, word: string): boolean {
	return position(text, index) !== null && STARTERS.has(word.toLowerCase());
}

type TermMatch = { term: string; canonical: string; start: number; end: number; skip: boolean };

// "with a senior QA engineer", "alongside our Staff Engineer", "with several other Principal
// Engineers": only determiners, possessives and a few short adjectives may sit between the cue
// and the title. "by", "across", "as" and "to" are not cues: "promoted by leadership into
// Principal Engineer", "as a QA Engineer" and "promoted to Principal Engineer" are their own titles.
const BETWEEN =
	'(?:a|an|the|our|my|his|her|their|its|your|other|another|fellow|several|many|some|both|two|three|four|senior|junior|lead|dedicated)';
const COLLABORATOR_CUE = new RegExp(
	`(?:^|[^\\p{L}])(?:with|alongside|among|between|other|fellow)\\s+(?:${BETWEEN}\\s+){0,3}$`,
	'iu',
);

/** A title naming others: plural ("QA engineers"), or after a cue like "with" in its sentence. */
function collaborator(text: string, m: TermMatch): boolean {
	if (m.term.length > m.canonical.length && /s$/i.test(m.term)) return true;
	const before =
		text
			.slice(0, m.start)
			.split(/[.!?;\n]/)
			.pop() ?? '';
	return COLLABORATOR_CUE.test(before);
}

function termMatches(text: string): TermMatch[] {
	const out: TermMatch[] = [];
	for (const m of text.matchAll(TERM_RE)) {
		const term = m[1] as string;
		const canonical = term.toLowerCase();
		const skip =
			CAPITALIZED_ONLY.has(canonical) && (!isUpper(term[0]) || exempt(text, m.index, term));
		out.push({ term: m[0], canonical, start: m.index, end: m.index + m[0].length, skip });
	}
	return out;
}

/** The bundled terms and plain words a set of strings supports. */
function claimable(values: string[]): Set<string> {
	const out = new Set<string>();
	for (const value of values) {
		for (const m of value.matchAll(TERM_RE)) {
			const term = m[1] as string;
			const canonical = term.toLowerCase();
			// Here a capitalized "Go" counts anywhere, even as a skill's only word.
			if (CAPITALIZED_ONLY.has(canonical) && !isUpper(term[0])) continue;
			out.add(TERM + canonical);
		}
		for (const w of value.matchAll(/[\p{L}\p{N}]+/gu)) out.add(w[0].toLowerCase());
	}
	return out;
}

/**
 * The terms and plain words the job's text supports. A capitalized-only term counts only when
 * capitalized and not the first word of a sentence, since there it is capitalized anyway: "Go
 * live in Q1." or "React quickly to incidents." never clears "Go" or "React". A line that is
 * just the term (a must-have such as "Go" or "- Go") still counts; a term that only ends its
 * line ("Ready? Go!") does not. Fails safe: a skipped job term is
 * flagged, and they resolve it by hand.
 */
function jobClaimable(text: string): Set<string> {
	const out = new Set<string>();
	for (const m of termMatches(text)) {
		if (CAPITALIZED_ONLY.has(m.canonical)) {
			if (!isUpper(m.term[0])) continue;
			const lineStart = text.lastIndexOf('\n', m.start - 1) + 1;
			const alone =
				/^[\s"'“”‘’([•*\-–—]*$/u.test(text.slice(lineStart, m.start)) &&
				/^[\s.,;:!?)]*(?:\n|$)/.test(text.slice(m.end));
			if (position(text, m.start) !== null && !alone) continue;
		}
		out.add(TERM + m.canonical);
	}
	for (const w of text.matchAll(/[\p{L}\p{N}]+/gu)) out.add(w[0].toLowerCase());
	return out;
}

const supports = (set: Set<string>, canonical: string) =>
	set.has(TERM + canonical) || (!CAPITALIZED_ONLY.has(canonical) && set.has(canonical));

// Folds fullwidth letters and drops invisible characters (zero-width space, soft hyphen), so
// "kuber​netes" or "ｋｕｂｅｒｎｅｔｅｓ" can't slip a term past the match; digits of any
// script become ASCII, so "٩٠%" is checked as 90%.
export const clean = (s: string) => asciiDigits(s.normalize('NFKC').replace(/\p{Cf}/gu, ''));

const FIELDS = ['text', 'company', 'title', 'groupLabel'] as const;
const fieldsOf = (f: FactRow) =>
	FIELDS.map((k) => f[k])
		.filter((v): v is string => Boolean(v))
		.map(clean);

/**
 * `profileTerms` holds only their skill facts (text and group label): a skill may be named in any
 * bullet. Everything else must come from the cited facts (ruling R8: the spec's "in the cited
 * facts or in the profile's skill list"), so a bullet can't borrow another role's company,
 * title or prose.
 */
export function checkContext(facts: FactRow[], now: Date): CheckContext {
	const skillFacts = facts.filter((f) => f.kind === 'skill');
	const present = (v: string | null): v is string => Boolean(v);
	const skills = skillFacts
		.flatMap((f) => [f.text, f.groupLabel])
		.filter(present)
		.map(clean);
	const profileNames = new Set<string>();
	const skillPhrases: RegExp[] = [];
	const addWords = (s: string) => {
		for (const w of s.matchAll(/[\p{L}\p{N}]+/gu)) profileNames.add(w[0].toLowerCase());
	};
	skillFacts
		.map((f) => f.groupLabel)
		.filter(present)
		.map(clean)
		.forEach(addWords);
	// "Terraform (IaC)" or "AWS / GCP" lists one-word skills; "Google Cloud" is one name.
	for (const text of skillFacts
		.map((f) => f.text)
		.filter(present)
		.map(clean)) {
		for (const part of text.split(/[()/,;|&]+/)) {
			const words = part.trim().split(/\s+/).filter(Boolean);
			if (words.length === 1) addWords(part);
			else if (words.length > 1)
				skillPhrases.push(bounded(words.map(escapeRe).join('\\s+'), 'giu'));
		}
	}
	return {
		facts: new Map(facts.map((f) => [f.id, f])),
		profileTerms: claimable(skills),
		profileNames,
		skillPhrases,
		now,
	};
}

/** Months covered by the roles, start and end month included, overlaps counted once. */
function roleMonths(roles: FactRow[], now: Date): number {
	const months = new Set<number>();
	for (const r of roles) {
		if (!r.startYear) continue;
		const start = r.startYear * 12 + (r.startMonth ?? 1) - 1;
		let end: number;
		if (r.isCurrent) end = now.getUTCFullYear() * 12 + now.getUTCMonth();
		else if (r.endYear) end = r.endYear * 12 + (r.endMonth ?? 12) - 1;
		else continue;
		for (let m = start; m <= end; m++) months.add(m);
	}
	return months.size;
}

/**
 * `spanRoleIds` are roles whose dates count for spans only (rule 6), never as name or number
 * evidence: buildReview passes every base role for the summary, so "10 years" can state their
 * career length (ruling R22).
 */
export function checkText(
	rawText: string,
	factIds: number[],
	ctx: CheckContext,
	spanRoleIds: number[] = [],
): CheckIssue[] {
	// 1. Citations.
	const cited = factIds.map((id) => ctx.facts.get(id));
	if (cited.length === 0 || cited.some((f) => f === undefined)) return [{ kind: 'uncited' }];

	// 2. Evidence: the cited facts, plus a bullet's own role.
	const evidence = new Map<number, FactRow>();
	for (const f of cited as FactRow[]) {
		evidence.set(f.id, f);
		const parent = f.parentId === null ? undefined : ctx.facts.get(f.parentId);
		if (parent) evidence.set(parent.id, parent);
	}
	const spanRoles = new Map([...evidence.values()].filter(isRole).map((r) => [r.id, r]));
	for (const id of spanRoleIds) {
		const r = ctx.facts.get(id);
		if (r && isRole(r)) spanRoles.set(r.id, r);
	}
	const scope = {
		evidence: [...evidence.values()],
		spanRoles: [...spanRoles.values()],
		stated: cited as FactRow[],
	};
	return check(clean(rawText), scope, ctx).issues;
}

/**
 * Text that need not cite: the cover letter opening and close, and "why here" answers (M3 spec
 * §9, §10). Every fact is evidence, spans are measured against all their roles together, and no
 * text is ever `uncited`. With `jobText`, a bundled term or capitalized name their profile doesn't
 * support but the job names passes and is listed in `fromJob`, so the UI marks it "From the
 * job". Numbers never come from the job: the opening is about the company, so it fails safe.
 */
export function checkFree(
	text: string,
	ctx: CheckContext,
	opts: { jobText?: string } = {},
): { issues: CheckIssue[]; fromJob: string[] } {
	const all = [...ctx.facts.values()];
	const scope = { evidence: all, spanRoles: all.filter(isRole), stated: all };
	return check(clean(text), scope, ctx, opts.jobText);
}

const isRole = (f: FactRow) => f.kind === 'role';

/** A web link (with a scheme or www.) or an email address. */
const LINK = /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/giu;

type Scope = {
	/** Supports names, terms and numbers; its roles' years count as numbers (R10). */
	evidence: FactRow[];
	/** Roles whose dates bound a span (rule 6). */
	spanRoles: FactRow[];
	/** Facts that may state a span outright, if their summary or made by hand (R22, R24). */
	stated: FactRow[];
};

/** Steps 3 to 6, shared by checkText and checkFree so the two can't drift. */
function check(
	text: string,
	scope: Scope,
	ctx: CheckContext,
	jobText?: string,
): { issues: CheckIssue[]; fromJob: string[] } {
	const evidenceValues = scope.evidence.flatMap(fieldsOf);
	const evidence = evidenceValues.join('\n¦\n');
	const evidenceLower = evidence.toLowerCase();
	const evidenceTerms = claimable(evidenceValues);
	const inEvidence = (word: string) =>
		bounded(escapeRe(word.toLowerCase()), 'u').test(evidenceLower);

	// The job's terms and words, matched the same way as their profile's.
	const job = jobText === undefined ? undefined : clean(jobText);
	const jobLower = job?.toLowerCase() ?? '';
	const jobTerms = job === undefined ? new Set<string>() : jobClaimable(job);
	const inJob = (word: string) =>
		job !== undefined && bounded(escapeRe(word.toLowerCase()), 'u').test(jobLower);
	const fromJob: { term: string; index: number }[] = [];

	const issues: CheckIssue[] = [];
	const seen = new Set<string>();
	const report = (issue: Exclude<CheckIssue, { kind: 'uncited' | 'stock_phrase' }>) => {
		const key = `${issue.kind}:${issue.term.toLowerCase()}`;
		if (seen.has(key)) return;
		seen.add(key);
		issues.push(issue);
	};

	// Links and email addresses must be in the evidence word for word. The job never vouches for
	// one: a posting or email that asks for a link in the reply is how a stranger's link gets in.
	const links = [...text.matchAll(LINK)].map((m) => ({
		term: m[0].replace(/[.,;:!?]+$/, ''),
		start: m.index,
		end: m.index + m[0].length,
	}));
	for (const l of links)
		if (!evidenceLower.includes(l.term.toLowerCase()))
			report({ kind: 'unknown_term', term: l.term });
	const inLink = (i: number) => links.some((l) => i >= l.start && i < l.end);

	// 3. Bundled terms: a title must be in the evidence; a technology in it or a skill. A title
	// that names the people they worked with ("QA engineers", "with a Staff Engineer") isn't theirs.
	const matches = termMatches(text).filter((m) => !m.skip);
	for (const m of matches) {
		if (TITLES.has(m.canonical) && collaborator(text, m)) continue;
		const ok =
			supports(evidenceTerms, m.canonical) ||
			(!TITLES.has(m.canonical) && supports(ctx.profileTerms, m.canonical));
		if (ok) continue;
		if (job !== undefined && supports(jobTerms, m.canonical)) {
			fromJob.push({ term: m.term, index: m.start });
		} else report({ kind: 'unknown_term', term: m.term });
	}
	const inTerm = (i: number) => matches.some((m) => i >= m.start && i < m.end);

	// 4. Capitalized names and acronyms, and lowercase words that aren't plain English ("phd",
	// "walmart"), must be in the evidence or a skill.
	const numbers = numbersIn(text);
	const phrases = ctx.skillPhrases.flatMap((re) =>
		[...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length] as const),
	);
	const inSkill = (i: number) => phrases.some(([start, end]) => i >= start && i < end);
	const inNumber = (i: number) => numbers.some((n) => i >= n.index && i < n.index + n.raw.length);
	const unresolved: { word: string; index: number }[] = [];
	for (const w of text.matchAll(/[\p{L}\p{N}]+/gu)) {
		const word = w[0];
		const i = w.index;
		if (/^\p{N}/u.test(word) || word === 'I') continue;
		if (!/\p{Lu}/u.test(word) && common(word)) continue;
		if (inTerm(i) || inNumber(i) || inLink(i)) continue;
		// A letter of an initialism like "U.S.".
		const initialism =
			word.length === 1 &&
			text[i + 1] === '.' &&
			(text[i - 1] === '.' || /^\.\p{L}\./u.test(text.slice(i + 1)));
		if (initialism) continue;
		const titleCase = !/\p{Lu}/u.test(word.slice(1));
		if (titleCase && exempt(text, i, word)) continue;
		const lower = word.toLowerCase();
		if (titleCase && everyday(lower) && position(text, i) !== null) continue;
		if (DEPARTMENTS.has(lower)) continue;
		if (inEvidence(word) || ctx.profileNames.has(lower) || inSkill(i)) continue;
		unresolved.push({ word, index: i });
	}
	// Adjacent unresolved words on one line ("Brightline Cloud") are one name: the job must use
	// the whole name, not just each word somewhere, as with multi-word skills. Without a job,
	// each word is reported as before.
	const names: { words: string[]; index: number; end: number }[] = [];
	for (const u of unresolved) {
		const last = names.at(-1);
		const end = u.index + u.word.length;
		if (job !== undefined && last && /^[^\S\n]+$/u.test(text.slice(last.end, u.index))) {
			last.words.push(u.word);
			last.end = end;
		} else names.push({ words: [u.word], index: u.index, end });
	}
	for (const n of names) {
		if (n.words.length === 1) {
			const [word] = n.words as [string];
			if (inJob(word)) fromJob.push({ term: word, index: n.index });
			else report({ kind: 'unknown_term', term: word });
			continue;
		}
		const term = text.slice(n.index, n.end);
		const phrase = bounded(n.words.map((w) => escapeRe(w.toLowerCase())).join('\\s+'), 'u');
		if (phrase.test(jobLower)) fromJob.push({ term, index: n.index });
		else report({ kind: 'unknown_term', term });
	}

	// 5 and 6. Numbers must be in the evidence; spans must fit the roles' dates. In free text
	// given the job (a cover letter's opening and close), a number the job states ("7,500+
	// companies") is about the company and is marked "From the job"; a span never is.
	const jobNumbers = job === undefined ? [] : numbersIn(job).filter((n) => !n.span);
	const statedByJob = (n: ReturnType<typeof numbersIn>[number]) =>
		Number.isNaN(n.value)
			? inJob(n.raw)
			: jobNumbers.some(
					(e) =>
						e.percent === n.percent && Math.abs(e.value - n.value) < 1e-9 * Math.max(1, n.value),
				);
	// An evidence role's years count as evidence ("since 2019"), ruling R10.
	const evidenceNumbers = [
		...numbersIn(evidence),
		...scope.evidence
			.filter(isRole)
			.flatMap((r) => [r.startYear, r.endYear])
			.filter((y): y is number => y !== null)
			.map((value) => ({ value, percent: false })),
	];
	const months = roleMonths(scope.spanRoles, ctx.now);
	// A span a cited fact states ("10 years of Python"), compared on value and unit (R22).
	// Only their summary or a fact they created by hand counts: an unrelated imported line like
	// "Archived 10 years of billing records" must not clear "Led teams for 10 years" (R24), and
	// editing an imported fact (which makes its source manual) doesn't make it trusted.
	const statedSpans = numbersIn(
		scope.stated
			.filter((f) => f.kind === 'summary' || f.handMade)
			.map((f) => clean(f.text ?? ''))
			.join('\n¦\n'),
	).filter((e) => e.span);
	for (const n of numbers) {
		if (inTerm(n.index)) continue;
		if (n.span) {
			const limit = n.span === 'year' ? Math.floor(months / 12) : months;
			const stated = statedSpans.some((e) => e.span === n.span && e.value === n.value);
			// Written so a vague span ("decades", NaN) fails too.
			if (!(n.value <= limit) && !stated) report({ kind: 'bad_span', term: n.raw, months });
			continue;
		}
		// NaN (a vague "hundreds") never equals anything.
		const ok = evidenceNumbers.some(
			(e) => e.percent === n.percent && Math.abs(e.value - n.value) < 1e-9 * Math.max(1, n.value),
		);
		if (ok) continue;
		if (job !== undefined && statedByJob(n)) fromJob.push({ term: n.raw, index: n.index });
		else report({ kind: 'unknown_number', term: n.raw });
	}

	// Unique ignoring case, in order of first appearance, spelled as written.
	const listed = new Set<string>();
	const unique: string[] = [];
	for (const { term } of fromJob.sort((a, b) => a.index - b.index)) {
		const key = term.toLowerCase();
		if (listed.has(key)) continue;
		listed.add(key);
		unique.push(term);
	}
	return { issues, fromJob: unique };
}
