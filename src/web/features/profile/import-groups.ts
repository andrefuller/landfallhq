import type { FactKind, FactRow, ImportItem } from '../../../shared/api';
import { factLabel } from './fact-label';

/** A block of new items under one header checkbox: a role's bullets, or one kind of fact. */
export type Group = {
	/** A placement (`k:<item key>` or `id:<fact id>`) for role groups, else the kind. */
	key: string;
	label: string;
	tag?: 'New role' | 'In your profile';
	/** A role new in this import: its own tick is the group checkbox (ruling 5). */
	role?: ImportItem;
	kind?: FactKind;
	members: ImportItem[];
};

const KIND_HEADING: Partial<Record<FactKind, string>> = {
	skill: 'Skills',
	education: 'Education',
	project: 'Projects',
	summary: 'Summary',
	headline: 'Headline',
	about: 'About',
};

/** Where the AI placed a bullet: its parent's profile fact if it matched one, else the import role. */
export function defaultPlace(items: ImportItem[], i: ImportItem) {
	const id = i.parentKey ? items.find((r) => r.key === i.parentKey)?.existing?.id : undefined;
	return id ? `id:${id}` : `k:${i.parentKey}`;
}

/** The role a placement points at, if that role is new in this import. */
export function newRoleAt(items: ImportItem[], place: string) {
	const it = place.startsWith('k:') ? items.find((i) => i.key === place.slice(2)) : undefined;
	return it?.status === 'new' ? it : undefined;
}

/** The role a placement names, or null when it names none (a bullet with no parent role). */
function roleAt(items: ImportItem[], roles: FactRow[], place: string) {
	if (place.startsWith('k:')) {
		const it = items.find((i) => i.key === place.slice(2));
		return it ? factLabel(it.draft) : null;
	}
	const id = Number(place.slice(3));
	const row = roles.find((r) => r.id === id) ?? items.find((i) => i.existing?.id === id)?.existing;
	return row ? factLabel(row) : null;
}

/**
 * Groups the `new` items: bullets by where they'll be saved and new roles (even with no bullets)
 * in first-seen order, then one group per other kind. `keep` lists role groups to show first, in
 * that order, even when no bullet is left in them, so moving bullets doesn't make the list jump.
 */
export function groupNew(
	items: ImportItem[],
	roles: FactRow[],
	placeOf: (i: ImportItem) => string,
	keep: readonly string[] = [],
): Group[] {
	const roleGroups = new Map<string, Group>();
	const kindGroups = new Map<string, Group>();
	const roleGroup = (place: string) => {
		let g = roleGroups.get(place);
		if (!g) {
			const role = newRoleAt(items, place);
			const label = roleAt(items, roles, place);
			g = {
				key: place,
				label: label ?? 'No role',
				tag: role ? 'New role' : label ? 'In your profile' : undefined,
				role,
				members: [],
			};
			roleGroups.set(place, g);
		}
		return g;
	};
	for (const place of keep) roleGroup(place);
	for (const i of items) {
		if (i.status !== 'new') continue;
		const kind = i.draft.kind;
		if (kind === 'role') roleGroup(`k:${i.key}`);
		else if (kind === 'bullet') roleGroup(placeOf(i)).members.push(i);
		else {
			let g = kindGroups.get(kind);
			if (!g) {
				g = { key: kind, label: KIND_HEADING[kind] ?? kind, kind, members: [] };
				kindGroups.set(kind, g);
			}
			g.members.push(i);
		}
	}
	return [...roleGroups.values(), ...kindGroups.values()];
}

type PostedItem = {
	item: ImportItem;
	choice: 'incoming' | 'existing' | 'skip';
	parentKey?: string | null;
	parentId?: number;
};

/**
 * What accept posts. A resume import posts every non-skipped item in review order (`same` as
 * `existing`), because the server numbers the base resume by request order. Otherwise a `same`
 * item rides along at the end only when a posted bullet's parent key needs it.
 */
export function postedItems(
	items: ImportItem[],
	choiceFor: (i: ImportItem) => PostedItem['choice'] | null,
	parentOf: (i: ImportItem) => { parentKey: string | null; parentId?: number },
	resume: boolean,
): PostedItem[] {
	const out: PostedItem[] = [];
	for (const item of items) {
		const choice = choiceFor(item) ?? (resume && item.status === 'same' ? 'existing' : null);
		if (!choice || (resume && choice === 'skip')) continue;
		out.push(item.draft.kind === 'bullet' ? { item, choice, ...parentOf(item) } : { item, choice });
	}
	if (!resume) {
		const posted = new Set(
			out
				.filter((o) => o.choice !== 'skip')
				.map((o) => ('parentKey' in o ? o.parentKey : o.item.parentKey)),
		);
		for (const item of items) {
			if (item.status === 'same' && posted.has(item.key)) out.push({ item, choice: 'existing' });
		}
	}
	return out;
}
