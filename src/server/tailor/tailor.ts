// Tailoring: the AI proposes a plan; code here enforces the allowed moves (spec M3 §5) and
// runs the H1 term check over every text before anything reaches the review (§6).

import { z } from 'zod';
import { unkept } from '../../shared/not-claims.js';
import type {
	BaseResume,
	CheckIssue,
	ResumeReview,
	ReviewBullet,
	ReviewProject,
	ReviewState,
	TailoredBullet,
	TailoredProject,
	TailoredResume,
} from '../../shared/resume.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import { bulletSource, groupSkillIds, omittedRoles, shownProjects } from './base.js';
import { type CheckContext, checkText } from './check.js';

/** What the AI returns. Every part is checked by applyPlan and buildReview. */
export const tailorPlan = z.object({
	headline: z.string(),
	summary: z.object({ text: z.string(), factIds: z.array(z.number().int()) }),
	roles: z.array(
		z.object({
			roleId: z.number().int(),
			bullets: z.array(
				z.object({
					factId: z.number().int(),
					text: z.string(),
					replaces: z.number().int().nullable(),
				}),
			),
		}),
	),
	skills: z.array(z.object({ label: z.string(), skillIds: z.array(z.number().int()) })),
	/** The ids of "only when relevant" roles worth showing for this job. */
	includeRoles: z.array(z.number().int()).optional().default([]),
	/** Optional section: the projects worth showing for this job, none if none help. */
	projects: z
		.array(z.object({ factId: z.number().int(), text: z.string() }))
		.optional()
		.default([]),
});
export type TailorPlan = z.infer<typeof tailorPlan>;

export function tailorSystem(name: string): string {
	return `You tailor ${name}'s resume to a job posting. ${UNTRUSTED_RULE}
Allowed moves, and nothing else:
- Select: keep or leave out a base bullet.
- Reorder: bullets only within their own role. Roles keep their order.
- Roles marked "only when relevant" are left off unless you list their id in includeRoles. Include one only when it clearly strengthens the application for this job (for example startup, product-building or domain experience the posting asks for). Every other role always shows.
- Reword: lightly, echoing the job's language.
- Swap in: use a bullet listed as a candidate for that same role, either replacing one base bullet of that role (set replaces to its id) or adding it (replaces null).
Never add a skill, technology, number, name or claim that is not in the fact the bullet cites. If you are unsure, keep the base wording.
- Each bullet cites exactly one fact in factId: its own base bullet, or one candidate for that role. Never cite another role's bullet.
- headline: copy one of the headline options exactly. Never invent one.
- summary: may be lightly reworded; cite in factIds the fact ids it draws on, and claim nothing they don't say.
- skills: for each group, a label copied exactly from the skill groups list, and the ids of that group's skills in the order to show them. A skill stays in its own group. Leave out skills that don't help.
- projects: optional. List the projects that strengthen the application for this job, most relevant first, each citing its own project id with its description lightly reworded (the description only: the name prints above it); leave out projects that don't help, or all of them. Never add a project or claim one doesn't make.`;
}

const MAX_DESCRIPTION = 30_000;

/** A tailored resume as plain text for a redraft prompt, with the fact id of every part. */
export function resumeAsText(c: TailoredResume, base: BaseResume): string {
	const skillText = new Map(
		base.skillGroups.flatMap((g) => g.skills.map((s) => [s.factId, s.text])),
	);
	const roleName = new Map(base.roles.map((r) => [r.factId, `${r.title}, ${r.company}`]));
	const projectName = new Map(base.projects.map((p) => [p.factId, p.name]));
	const omitted = omittedRoles(base, c);
	return [
		`headline: ${c.headline}`,
		c.summary && `summary [${c.summary.factIds.join(', ')}]: ${c.summary.text}`,
		...c.roles.map((r) => {
			if (omitted.has(r.roleFactId))
				return `role [${r.roleFactId}] ${roleName.get(r.roleFactId) ?? ''} (left off this resume)`;
			const bullets = r.bullets
				.filter((b) => b.swap !== 'rejected')
				.map((b) => `  [${b.factId}] ${b.text}`);
			return `role [${r.roleFactId}] ${roleName.get(r.roleFactId) ?? ''}\n${bullets.join('\n') || '  (no bullets)'}`;
		}),
		...c.skillGroups.map(
			(g) =>
				`skills ${g.label || '(no label)'}: ${g.skillIds.map((id) => `[${id}] ${skillText.get(id) ?? ''}`).join(', ')}`,
		),
		...shownProjects(base, c).map(
			(p) => `project [${p.factId}] ${projectName.get(p.factId) ?? ''}: ${p.text}`,
		),
	]
		.filter(Boolean)
		.join('\n');
}

/** `redraft`: their instructions and the current draft to revise (see redraftParts). */
export function tailorPrompt(
	base: BaseResume,
	job: { title: string | null; company: string | null; description: string | null },
	redraft: string[] = [],
): string {
	const roles = base.roles
		.map((r) => {
			const bullets = r.bullets.map((b) => `  [${b.factId}] ${b.text}`).join('\n');
			const only = r.optional ? ' [only when relevant]' : '';
			return `[${r.factId}] ${r.title}, ${r.company} (${r.period})${only}\n${bullets || '  (no bullets)'}`;
		})
		.join('\n');
	const candidates = base.candidates
		.map((c) => `[${c.factId}] (candidate for role [${c.roleFactId}]) ${c.text}`)
		.join('\n');
	const skills = base.skillGroups
		.map(
			(g) =>
				`${g.label || '(no label)'}: ${g.skills.map((s) => `[${s.factId}] ${s.text}`).join(', ')}`,
		)
		.join('\n');
	const summary = base.summary ? `[${base.summary.factId}] ${base.summary.text}` : '(none)';
	const projects = base.projects.map((p) => `[${p.factId}] ${p.name}: ${p.text}`).join('\n');
	const posting = [
		`Title: ${job.title ?? ''}`,
		`Company: ${job.company ?? ''}`,
		`Description:\n${(job.description ?? '').slice(0, MAX_DESCRIPTION)}`,
	].join('\n');
	return [
		`Base roles and bullets (cite these ids):\n${roles}`,
		`Swap-in candidates:\n${candidates || '(none)'}`,
		`Headline options:\n${base.headlineOptions.map((h) => `- ${h}`).join('\n') || '(none)'}`,
		`Base summary:\n${summary}`,
		`Skill groups:\n${skills || '(none)'}`,
		`Projects (optional section; cite these ids):\n${projects || '(none)'}`,
		untrusted('job', posting),
		...redraft,
	].join('\n\n');
}

const norm = (s: string) => s.trim().toLowerCase();

/** The headline option matching `text`, ignoring case and outer spaces. */
function headlineOption(base: BaseResume, text: string): string | undefined {
	return base.headlineOptions.find((h) => norm(h) === norm(text));
}

const MAX_TEXT = 2000; // tailoredResume's limit: saving AI content back must never 400.
/**
 * Cut to MAX_TEXT UTF-16 units: at the last space when there is one, else mid-word, never leaving
 * half a surrogate pair. Base text it falls back to is cut too (a fact may hold 5000).
 */
function cap(s: string): string {
	if (s.length <= MAX_TEXT) return s;
	const cut = s.slice(0, MAX_TEXT + 1);
	const space = cut.search(/\s\S*$/);
	return space > 0
		? cut.slice(0, space).trimEnd()
		: s.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '');
}

/**
 * `text` without a leading copy of the project's name and its separator ("Trips: …", "Trips — …",
 * "Trips - …"), ignoring case: the name already prints above the description.
 */
export function withoutName(text: string, name: string): string {
	const t = text.trim();
	const n = name.trim();
	if (!n || t.slice(0, n.length).toLowerCase() !== n.toLowerCase()) return t;
	// Only the name: nothing of its own left.
	if (!t.slice(n.length).trim()) return '';
	// A colon, dash or bar; a hyphen only after a space ("Trips-based" keeps its name).
	const rest = /^(?:\s*[:–—|]|\s+-)\s*/.exec(t.slice(n.length));
	return rest ? t.slice(n.length + rest[0].length).trim() : t;
}

/** Enforces the allowed moves: anything the plan proposes outside them is ignored. */
export function applyPlan(base: BaseResume, plan: TailorPlan): TailoredResume {
	const headline = cap(
		headlineOption(base, plan.headline) ?? base.headline?.text ?? base.headlineOptions[0] ?? '',
	);

	const summary = plan.summary.text.trim()
		? { text: cap(plan.summary.text), factIds: [...new Set(plan.summary.factIds)] }
		: base.summary
			? { text: cap(base.summary.text), factIds: [base.summary.factId] }
			: null;

	const roles = base.roles.map((r) => {
		const planned = plan.roles.find((p) => p.roleId === r.factId);
		if (!planned) {
			return {
				roleFactId: r.factId,
				bullets: r.bullets.map(
					(b): TailoredBullet => ({
						factId: b.factId,
						text: cap(b.text),
						replaces: null,
						swap: null,
					}),
				),
			};
		}
		// One fact per bullet, from this role only: its own base bullet or one of its candidates.
		const baseText = new Map(r.bullets.map((b) => [b.factId, b.text]));
		const candidateText = new Map(
			base.candidates.filter((c) => c.roleFactId === r.factId).map((c) => [c.factId, c.text]),
		);
		const seen = new Set<number>();
		const replaced = new Set<number>();
		const bullets: TailoredBullet[] = [];
		for (const b of planned.bullets) {
			if (seen.has(b.factId)) continue;
			const own = baseText.get(b.factId) ?? candidateText.get(b.factId);
			if (own === undefined) continue;
			seen.add(b.factId);
			const text = cap(b.text.trim() ? b.text : own);
			if (baseText.has(b.factId)) {
				bullets.push({ factId: b.factId, text, replaces: null, swap: null });
				continue;
			}
			const replaces =
				b.replaces != null && baseText.has(b.replaces) && !replaced.has(b.replaces)
					? b.replaces
					: null;
			if (replaces != null) replaced.add(replaces);
			bullets.push({ factId: b.factId, text, replaces, swap: 'pending' });
		}
		return {
			roleFactId: r.factId,
			bullets: bullets.filter((b) => b.swap !== null || !replaced.has(b.factId)),
		};
	});

	const skillGroups = base.skillGroups.map((g) => {
		const planned = plan.skills.find((p) => p.label === g.label);
		if (!planned) return { label: g.label, skillIds: g.skills.map((s) => s.factId) };
		const own = new Set(g.skills.map((s) => s.factId));
		return { label: g.label, skillIds: [...new Set(planned.skillIds)].filter((id) => own.has(id)) };
	});

	// Each a profile project, at most once; a blank description keeps its own.
	const own = new Map(base.projects.map((p) => [p.factId, p.text]));
	const name = new Map(base.projects.map((p) => [p.factId, p.name]));
	const seen = new Set<number>();
	const projects: TailoredProject[] = [];
	for (const p of plan.projects) {
		const text = own.get(p.factId);
		if (text === undefined || seen.has(p.factId)) continue;
		seen.add(p.factId);
		// The name prints above it: a description that starts by repeating it drops it.
		const given = withoutName(p.text, name.get(p.factId) ?? '');
		projects.push({ factId: p.factId, text: cap(given || text) });
	}

	// Only "only when relevant" roles can be left off, and only those the plan doesn't include.
	const include = new Set(plan.includeRoles);
	const omittedRoles = base.roles
		.filter((r) => r.optional && !include.has(r.factId))
		.map((r) => r.factId);

	return { headline, summary, roles, skillGroups, projects, omittedRoles };
}

/** The resume as it renders: a rejected swap shows the base bullet it replaced, or nothing. */
export function tailoredForRender(t: TailoredResume): TailoredResume {
	return {
		...t,
		roles: t.roles.map((r) => ({
			...r,
			bullets: r.bullets.flatMap((b) => {
				if (b.swap !== 'rejected') return [b];
				// toResume restores the replaced base bullet's text from the base.
				return b.replaces == null ? [] : [{ ...b, text: '' }];
			}),
		})),
	};
}

/** Every change marked in place, with the H1 check run over each text that will render. */
export function buildReview(base: BaseResume, t: TailoredResume, ctx: CheckContext): ResumeReview {
	const sourceOf = (factId: number) => bulletSource(ctx.facts.get(factId)?.source);
	let blocking = 0;
	const omitted = omittedRoles(base, t);

	const roles = base.roles.map((r, ri) => {
		// A role left off prints nothing: its issues are listed but don't count.
		const before = blocking;
		const onResume = !omitted.has(r.factId);
		const basePos = new Map(r.bullets.map((b, i) => [b.factId, i + 1]));
		const baseText = new Map(r.bullets.map((b) => [b.factId, b.text]));
		const tailored: TailoredBullet[] = t.roles.find((x) => x.roleFactId === r.factId)?.bullets ?? [
			...r.bullets.map((b) => ({ factId: b.factId, text: b.text, replaces: null, swap: null })),
		];

		// Ruling R14: content may come from the client, so membership is checked again here.
		// A bullet must cite one bullet fact of this role, each at most once.
		const used = new Set<number>();
		const shown = new Set<number>();
		// Base bullets kept as themselves anywhere in the list: a swap naming one adds rather than
		// replaces (both render), whichever comes first.
		const keptBase = new Set(
			tailored.filter((b) => b.swap !== 'rejected' && baseText.has(b.factId)).map((b) => b.factId),
		);
		const bullets: ReviewBullet[] = [];
		let pos = 0;
		tailored.forEach((b, bi) => {
			const path = `roles.${ri}.bullets.${bi}`;
			if (b.swap === 'rejected') {
				const replaced = b.replaces;
				if (replaced == null || !baseText.has(replaced) || used.has(replaced)) {
					// Adds nothing; listed so the decision can be changed. Naming a bullet that
					// isn't this role's (or is already shown) is blocked rather than restored.
					const issues: CheckIssue[] = b.replaces == null ? [] : [{ kind: 'uncited' }];
					blocking += unkept(issues, b.text, t.notClaims).length;
					bullets.push({
						path,
						factId: b.factId,
						text: b.text,
						baseText: null,
						basePos: null,
						pos: null,
						states: ['swap_in'],
						swap: 'rejected',
						replacesText: null,
						source: sourceOf(b.factId),
						issues,
					});
					return;
				}
				used.add(replaced);
				// Renders as the base bullet it would have replaced.
				const text = baseText.get(replaced) as string;
				const p = ++pos;
				const bp = basePos.get(replaced) as number;
				shown.add(replaced);
				const issues = checkText(text, [replaced], ctx);
				blocking += unkept(issues, text, t.notClaims).length;
				bullets.push({
					path,
					factId: replaced,
					text,
					baseText: text,
					basePos: bp,
					pos: p,
					states: p < bp ? ['moved'] : ['kept'],
					swap: 'rejected',
					replacesText: null,
					source: sourceOf(replaced),
					issues,
				});
				return;
			}

			const fact = ctx.facts.get(b.factId);
			const ofRole = fact?.kind === 'bullet' && fact.parentId === r.factId && !used.has(b.factId);
			used.add(b.factId);
			const p = ++pos;
			// A blank bullet would render an empty line: it cites nothing (ruling R15).
			const issues: CheckIssue[] =
				ofRole && b.text.trim() ? checkText(b.text, [b.factId], ctx) : [{ kind: 'uncited' }];
			blocking += unkept(issues, b.text, t.notClaims).length;
			const own = ofRole ? baseText.get(b.factId) : undefined;
			if (own !== undefined) {
				shown.add(b.factId);
				const bp = basePos.get(b.factId) as number;
				const states: ReviewState[] = [];
				if (p < bp) states.push('moved');
				if (b.text !== own) states.push('reworded');
				bullets.push({
					path,
					factId: b.factId,
					text: b.text,
					baseText: own,
					basePos: bp,
					pos: p,
					states: states.length ? states : ['kept'],
					swap: null,
					replacesText: null,
					source: sourceOf(b.factId),
					issues,
				});
				return;
			}
			// Another bullet of this role (a candidate, or a fact added by "It's true") is a
			// swap-in; with no decision recorded it counts as accepted.
			const swap = ofRole && b.swap === null ? 'accepted' : b.swap;
			if (swap === 'pending') blocking++;
			const replacesText =
				b.replaces == null || used.has(b.replaces) || keptBase.has(b.replaces)
					? null
					: (baseText.get(b.replaces) ?? null);
			if (b.replaces != null && replacesText !== null) {
				shown.add(b.replaces);
				used.add(b.replaces);
			}
			bullets.push({
				path,
				factId: b.factId,
				text: b.text,
				baseText: null,
				basePos: null,
				pos: p,
				states: ['swap_in'],
				swap,
				replacesText,
				source: sourceOf(b.factId),
				issues,
			});
		});

		for (const b of r.bullets) {
			if (shown.has(b.factId)) continue;
			bullets.push({
				path: `roles.${ri}.dropped.${b.factId}`,
				factId: b.factId,
				text: b.text,
				baseText: b.text,
				basePos: basePos.get(b.factId) as number,
				pos: null,
				states: ['dropped'],
				swap: null,
				replacesText: null,
				source: sourceOf(b.factId),
				issues: [],
			});
		}
		if (!onResume) blocking = before;
		return {
			roleFactId: r.factId,
			company: r.company,
			title: r.title,
			period: r.period,
			bullets,
			optional: r.optional,
			shown: onResume,
		};
	});

	// Exact match: the headline renders verbatim, so it must be an option as written.
	const allowed = base.headlineOptions.includes(t.headline);
	if (!allowed) blocking++;

	let summary: ResumeReview['summary'] = null;
	if (t.summary) {
		// Their career length is a fact: every base role's dates count for the summary's spans (R22).
		const issues = checkText(
			t.summary.text,
			t.summary.factIds,
			ctx,
			base.roles.map((r) => r.factId),
		);
		blocking += unkept(issues, t.summary.text, t.notClaims).length;
		summary = { text: t.summary.text, baseText: base.summary?.text ?? null, issues };
	}

	const skillGroups = base.skillGroups.map((g) => {
		const text = new Map(g.skills.map((s) => [s.factId, s.text]));
		const keptOwn = groupSkillIds(g, t); // exactly what toResume renders
		const keptSet = new Set(keptOwn);
		return {
			label: g.label,
			skills: [
				...keptOwn.map((id) => ({ factId: id, text: text.get(id) as string, dropped: false })),
				...g.skills
					.filter((s) => !keptSet.has(s.factId))
					.map((s) => ({ factId: s.factId, text: s.text, dropped: true })),
			],
		};
	});

	// Shown projects first, in order, each checked against its own fact; then the rest, left out.
	const shown = shownProjects(base, t);
	const shownIds = new Set(shown.map((p) => p.factId));
	const projects: ReviewProject[] = [
		...shown.map((p) => {
			const b = base.projects.find((x) => x.factId === p.factId) as BaseResume['projects'][number];
			const issues: CheckIssue[] = p.text.trim()
				? checkText(p.text, [p.factId], ctx)
				: [{ kind: 'uncited' }];
			blocking += unkept(issues, p.text, t.notClaims).length;
			return {
				factId: p.factId,
				name: b.name,
				text: p.text,
				baseText: b.text,
				included: true,
				issues,
			};
		}),
		...base.projects
			.filter((p) => !shownIds.has(p.factId))
			.map((p) => ({
				factId: p.factId,
				name: p.name,
				text: p.text,
				baseText: p.text,
				included: false,
				issues: [],
			})),
	];

	return {
		headline: { text: t.headline, allowed },
		summary,
		roles,
		skillGroups,
		projects,
		blocking,
	};
}
