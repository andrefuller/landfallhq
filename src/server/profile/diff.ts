import type { FactDraft, FactRow, ImportItem, ImportSource } from '../../shared/api.js';

const norm = (s: string | null | undefined) =>
	(s ?? '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, '')
		.replace(/\s+/g, ' ')
		.trim();

type Match = { kind: string; company?: string | null; title?: string | null; text?: string | null };

/** Matching key per kind; bullets match across all roles (see diffImport). */
function matchKey(f: Match): string {
	switch (f.kind) {
		case 'role':
		case 'education':
			return `${f.kind}|${norm(f.company)}|${norm(f.title)}`;
		case 'project':
			return `project|${norm(f.title)}`;
		case 'skill':
		case 'bullet':
			return `${f.kind}|${norm(f.text)}`;
		default:
			return f.kind;
	}
}

const DATED = new Set(['role', 'education', 'project']);
/** Fields compared for a conflict; the matching-key fields are excluded. */
const COMPARED: Record<string, boolean> = { role: true, education: true, project: true };

type Pair = ['startYear', 'startMonth'] | ['endYear', 'endMonth'];

/**
 * Conflicts between an existing fact and the incoming draft. Only fields set in the draft count.
 * `upgrade` is true when every conflict is incoming adding precision or filling a blank.
 */
function compare(
	existing: FactRow,
	draft: FactDraft,
): { fields: (keyof FactDraft)[]; upgrade: boolean } {
	const fields: (keyof FactDraft)[] = [];
	let upgrade = true;
	if (draft.kind === 'summary' || draft.kind === 'headline' || COMPARED[draft.kind]) {
		if (draft.text !== undefined && norm(draft.text) !== norm(existing.text)) {
			fields.push('text');
			upgrade = false;
		}
	}
	const layout: ('groupLabel' | 'location')[] =
		draft.kind === 'skill' ? ['groupLabel'] : draft.kind === 'education' ? ['location'] : [];
	for (const f of layout) {
		const incoming = draft[f];
		if (incoming === undefined || norm(incoming) === norm(existing[f])) continue;
		fields.push(f);
		if (norm(existing[f]) !== '') upgrade = false;
	}
	if (DATED.has(draft.kind)) {
		const pairs: Pair[] = [
			['startYear', 'startMonth'],
			['endYear', 'endMonth'],
		];
		for (const [y, m] of pairs) {
			const iy = draft[y];
			if (iy === undefined) continue;
			if (existing[y] === null) {
				fields.push(y);
				// A blank end on a current role is a real value (still there), not a blank to fill.
				if (y === 'endYear' && existing.isCurrent) upgrade = false;
			} else if (existing[y] !== iy) {
				fields.push(y);
				upgrade = false;
			} else if (draft[m] !== undefined && draft[m] !== existing[m]) {
				fields.push(m);
				if (existing[m] !== null) upgrade = false;
			}
		}
		if (draft.isCurrent !== undefined && draft.isCurrent !== !!existing.isCurrent) {
			fields.push('isCurrent');
			upgrade = false;
		}
	}
	return { fields, upgrade };
}

/**
 * Compare an import against the stored profile. Resume values win conflicts by default,
 * whichever source was imported first; manual and about_me facts are `kept`.
 */
export function diffImport(
	existing: FactRow[],
	source: ImportSource,
	drafts: { key: string; parentKey: string | null; draft: FactDraft }[],
): ImportItem[] {
	const matchedId = new Map<string, number | null>();
	// Drop repeats of the same match key within the batch; their bullets move to the first copy.
	const seen = new Map<string, string>();
	const alias = new Map<string, string>();
	const unique: typeof drafts = [];
	for (const it of drafts) {
		const parentKey = it.parentKey === null ? null : (alias.get(it.parentKey) ?? it.parentKey);
		const k = `${parentKey ?? ''}\u0000${matchKey(it.draft)}`;
		const first = seen.get(k);
		if (first !== undefined) {
			alias.set(it.key, first);
			continue;
		}
		seen.set(k, it.key);
		unique.push({ ...it, parentKey });
	}
	// Resolve matches before building items. Each existing bullet is claimed by at most one
	// incoming bullet: first those whose matched parent holds a same-text bullet, then the rest
	// take the oldest unclaimed one (so a moved bullet is found, but never claimed twice).
	const foundBy = new Map<string, FactRow | undefined>();
	for (const { key, draft } of unique) {
		if (draft.kind === 'bullet') continue;
		const found = existing.find((f) => f.kind === draft.kind && matchKey(f) === matchKey(draft));
		foundBy.set(key, found);
		matchedId.set(key, found?.id ?? null);
	}
	const bullets = unique.filter((u) => u.draft.kind === 'bullet');
	const claimed = new Set<number>();
	const candidates = (draft: FactDraft) =>
		existing
			.filter((f) => f.kind === 'bullet' && !claimed.has(f.id) && matchKey(f) === matchKey(draft))
			.sort((x, y) => x.id - y.id);
	for (const { key, parentKey, draft } of bullets) {
		const parentId = parentKey === null ? null : (matchedId.get(parentKey) ?? null);
		const found =
			parentId === null ? undefined : candidates(draft).find((f) => f.parentId === parentId);
		if (found) claimed.add(found.id);
		foundBy.set(key, found);
	}
	for (const { key, draft } of bullets) {
		if (foundBy.get(key)) continue;
		const found = candidates(draft)[0];
		if (found) claimed.add(found.id);
		foundBy.set(key, found);
	}
	return unique.map(({ key, parentKey, draft }) => {
		const found = foundBy.get(key);
		const base = { key, parentKey, draft };
		if (!found)
			return { ...base, status: 'new', existing: null, conflicts: [], defaultChoice: 'incoming' };
		if (found.source === 'manual' || found.source === 'about_me')
			return { ...base, status: 'kept', existing: found, conflicts: [], defaultChoice: 'existing' };
		const { fields, upgrade } = compare(found, draft);
		if (fields.length === 0)
			return { ...base, status: 'same', existing: found, conflicts: [], defaultChoice: 'existing' };
		const incoming = upgrade || source === 'resume_pdf' || found.source === source;
		return {
			...base,
			status: 'conflict',
			existing: found,
			conflicts: fields,
			defaultChoice: incoming ? 'incoming' : 'existing',
		};
	});
}
