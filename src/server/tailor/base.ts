import type { FactRow } from '../../shared/api.js';
import type {
	BaseResume,
	BaseRole,
	Resume,
	ResumeCompany,
	TailoredProject,
	TailoredResume,
} from '../../shared/resume.js';
import type { Db } from '../db/client.js';
import { listCompanies, listFacts } from '../profile/repo.js';
import { readSettings } from '../settings.js';

export function formatPeriod(f: Pick<FactRow, 'startYear' | 'endYear' | 'isCurrent'>): string {
	if (f.startYear == null) return '';
	if (f.isCurrent) return `${f.startYear}–Present`;
	if (f.endYear == null || f.endYear === f.startYear) return `${f.startYear}`;
	return `${f.startYear}–${f.endYear}`;
}

type BulletSource = BaseResume['candidates'][number]['source'];
const BULLET_SOURCES: readonly string[] = ['resume_pdf', 'linkedin_export', 'manual'];
/** Where a bullet came from, for its tag; anything else (none expected) reads as manual. */
export const bulletSource = (s: string | undefined): BulletSource =>
	s !== undefined && BULLET_SOURCES.includes(s) ? (s as BulletSource) : 'manual';

const byPosition = (a: FactRow, b: FactRow) =>
	(a.basePosition ?? Number.MAX_SAFE_INTEGER) - (b.basePosition ?? Number.MAX_SAFE_INTEGER) ||
	a.id - b.id;

export function buildBase(db: Db): BaseResume | null {
	const facts = listFacts(db);
	const baseRoles = facts.filter((f) => f.kind === 'role' && f.base).sort(byPosition);
	if (!baseRoles.length) return null;
	const roleIds = new Set(baseRoles.map((r) => r.id));

	const roles: BaseRole[] = baseRoles.map((r) => ({
		factId: r.id,
		company: r.company ?? '',
		title: r.title ?? '',
		period: formatPeriod(r),
		bullets: facts
			.filter((f) => f.kind === 'bullet' && f.base && f.parentId === r.id)
			.sort(byPosition)
			.map((b) => ({ factId: b.id, text: b.text ?? '' })),
		optional: r.onlyWhenRelevant === true,
	}));

	// In the order they were added (id order), whatever order the facts were read in.
	const candidates = facts
		.filter((f) => f.kind === 'bullet' && !f.base && f.parentId != null && roleIds.has(f.parentId))
		.sort((a, b) => a.id - b.id)
		.map((f) => ({
			factId: f.id,
			text: f.text ?? '',
			roleFactId: f.parentId as number,
			source: bulletSource(f.source),
		}));

	const groups = new Map<string, { factId: number; text: string }[]>();
	for (const s of facts.filter((f) => f.kind === 'skill' && f.base).sort(byPosition)) {
		const label = s.groupLabel ?? '';
		groups.set(label, [...(groups.get(label) ?? []), { factId: s.id, text: s.text ?? '' }]);
	}
	const skillGroups = [...groups]
		.map(([label, skills]) => ({ label, skills }))
		.sort((a, b) => Number(a.label === '') - Number(b.label === ''));

	const education = facts
		.filter((f) => f.kind === 'education' && f.base)
		.sort(byPosition)
		.map((f) => ({
			factId: f.id,
			institution: f.company ?? '',
			degree: (f.title ?? '') + (f.text ? `, ${f.text}` : ''),
			location: f.location || null,
			// Imports often give only the graduation year.
			period: formatPeriod(f) || (f.endYear != null ? `${f.endYear}` : null),
		}));

	// Every project, base ones first: tailoring may show any of them.
	const projects = facts
		.filter((f) => f.kind === 'project' && (f.title ?? '').trim())
		.sort((a, b) => Number(b.base) - Number(a.base) || byPosition(a, b))
		.map((f) => ({ factId: f.id, name: f.title ?? '', text: f.text ?? '', base: f.base }));

	const baseOf = (kind: FactRow['kind']) => facts.find((f) => f.kind === kind && f.base);
	const hl = baseOf('headline');
	const sm = baseOf('summary');
	const headline = hl ? { factId: hl.id, text: hl.text ?? '' } : null;

	const seen = new Set<string>();
	const headlineOptions: string[] = [];
	const candidatesText = [
		...(headline ? [headline.text] : []),
		...facts.filter((f) => f.kind === 'headline' && f.id !== hl?.id).map((f) => f.text ?? ''),
		...roles.map((r) => r.title),
	];
	for (const t of candidatesText) {
		const key = t.trim().toLowerCase();
		if (!key || seen.has(key)) continue;
		seen.add(key);
		headlineOptions.push(t);
	}

	const companies: BaseResume['companies'] = {};
	for (const c of listCompanies(db))
		companies[c.name.toLowerCase()] = { location: c.location ?? '', positioning: c.positioning };

	const c = readSettings(db).contact;
	return {
		identity: {
			name: c.name,
			title: headline?.text ?? '',
			location: c.location,
			email: c.email,
			...(c.phone?.trim() && { phone: c.phone.trim() }),
			website: c.website,
			websiteUrl: c.websiteUrl,
			linkedin: c.linkedin,
			linkedinUrl: c.linkedinUrl,
			github: c.github,
			githubUrl: c.githubUrl,
		},
		headline,
		headlineOptions,
		summary: sm ? { factId: sm.id, text: sm.text ?? '' } : null,
		roles,
		companies,
		skillGroups,
		education,
		projects,
		candidates,
	};
}

/** The base roles a resume leaves off: its own choice, else the "only when relevant" ones. */
export function omittedRoles(base: BaseResume, t?: TailoredResume): Set<number> {
	return new Set(t?.omittedRoles ?? base.roles.filter((r) => r.optional).map((r) => r.factId));
}

/**
 * The projects a resume shows, in order: the tailored choice, or the base ones for the base
 * resume and versions from before projects. Each is a profile project, at most once.
 */
export function shownProjects(base: BaseResume, t?: TailoredResume): TailoredProject[] {
	const known = new Set(base.projects.map((p) => p.factId));
	const chosen =
		t?.projects ??
		base.projects.filter((p) => p.base).map((p) => ({ factId: p.factId, text: p.text }));
	const seen = new Set<number>();
	return chosen.filter((p) => known.has(p.factId) && !seen.has(p.factId) && !!seen.add(p.factId));
}

/**
 * The skill ids a base group shows (ruling R15): only that group's own skills, in the tailored
 * order, each once. A group the tailored resume doesn't name keeps all its base skills; groups
 * it adds or renames are never rendered. Review and render both use this.
 */
export function groupSkillIds(g: BaseResume['skillGroups'][number], t?: TailoredResume): number[] {
	const own = g.skills.map((s) => s.factId);
	const tg = t?.skillGroups.find((x) => x.label === g.label);
	if (!tg) return own;
	const ownSet = new Set(own);
	return [...new Set(tg.skillIds)].filter((id) => ownSet.has(id));
}

/** The render shape: the base as-is, or with a tailored resume's choices applied. */
export function toResume(base: BaseResume, t?: TailoredResume): Resume {
	const skillText = new Map<number, string>();
	for (const g of base.skillGroups) for (const s of g.skills) skillText.set(s.factId, s.text);

	const bulletsFor = (r: BaseRole): string[] => {
		const tr = t?.roles.find((x) => x.roleFactId === r.factId);
		if (!tr) return r.bullets.map((b) => b.text);
		return tr.bullets.flatMap((b) => {
			if (b.swap !== 'rejected') return [b.text];
			// Restore only a base bullet of this same role (ruling R14).
			const orig = r.bullets.find((x) => x.factId === b.replaces);
			return orig === undefined ? [] : [orig.text];
		});
	};

	const experience: ResumeCompany[] = [];
	const omitted = omittedRoles(base, t);
	for (const r of base.roles) {
		if (omitted.has(r.factId)) continue;
		const role = { title: r.title, period: r.period, bullets: bulletsFor(r) };
		const last = experience[experience.length - 1];
		if (last && last.company.toLowerCase() === r.company.toLowerCase()) last.roles.push(role);
		else {
			const info = base.companies[r.company.toLowerCase()];
			experience.push({
				company: r.company,
				location: info?.location ?? '',
				...(info?.positioning ? { positioning: info.positioning } : {}),
				roles: [role],
			});
		}
	}

	const skills = base.skillGroups.map((g) => ({
		label: g.label,
		skills: groupSkillIds(g, t).flatMap((id) => skillText.get(id) ?? []),
	}));

	const name = new Map(base.projects.map((p) => [p.factId, p.name]));
	const projects = shownProjects(base, t).map((p) => ({
		name: name.get(p.factId) ?? '',
		description: p.text,
	}));

	return {
		identity: t ? { ...base.identity, title: t.headline } : base.identity,
		summary: t ? (t.summary?.text ?? '') : (base.summary?.text ?? ''),
		experience,
		skills,
		education: base.education.map((e) => ({
			institution: e.institution,
			degree: e.degree,
			...(e.location ? { location: e.location } : {}),
			...(e.period ? { period: e.period } : {}),
		})),
		...(projects.length ? { projects } : {}),
	};
}
