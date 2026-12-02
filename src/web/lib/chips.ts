export type Chip = { kind: string; kindLabel: string; value: string; label: string };
export type Suggestion = Chip & { count: number };
/** How one kind reads a row: every (value, label) the row has for that kind. */
export type KindDef<T> = {
	kind: string;
	kindLabel: string;
	values: (row: T) => { value: string; label: string }[];
};

export const isChip = (c: unknown): c is Chip =>
	typeof c === 'object' &&
	c !== null &&
	['kind', 'kindLabel', 'value', 'label'].every(
		(k) => typeof (c as Record<string, unknown>)[k] === 'string',
	);

export const chipKey = (c: Pick<Chip, 'kind' | 'value'>): string => `${c.kind}:${c.value}`;

/**
 * True when every typed word starts some word of `label`, in any order (case-insensitive):
 * "rob h" matches "Robert Half". Empty `typed` is false.
 */
export function wordPrefix(label: string, typed: string): boolean {
	const typedWords = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (typedWords.length === 0) return false;
	const words = label.toLowerCase().split(/\s+/);
	return typedWords.every((t) => words.some((w) => w.startsWith(t)));
}

/** Same kind ORs, different kinds AND; no chips matches every row. */
export function rowMatches<T>(row: T, kinds: KindDef<T>[], chips: Chip[]): boolean {
	for (const def of kinds) {
		const picked = chips.filter((c) => c.kind === def.kind);
		if (picked.length === 0) continue;
		const have = new Set(def.values(row).map((v) => v.value));
		if (!picked.some((c) => have.has(c.value))) return false;
	}
	return true;
}

/** Case-insensitive substring in any field; blank `typed` matches. */
export function textMatches(fields: (string | null | undefined)[], typed: string): boolean {
	const t = typed.trim().toLowerCase();
	if (!t) return true;
	return fields.some((f) => f?.toLowerCase().includes(t));
}

export function suggest<T>(
	rows: T[],
	kinds: KindDef<T>[],
	chips: Chip[],
	typed: string,
	max = 8,
): Suggestion[] {
	const picked = new Set(chips.map(chipKey));
	const out: Suggestion[] = [];
	for (const def of kinds) {
		// Rows that match the picked chips of the *other* kinds.
		const others = chips.filter((c) => c.kind !== def.kind);
		const found = new Map<string, Suggestion>();
		for (const row of rows) {
			if (!rowMatches(row, kinds, others)) continue;
			const seen = new Set<string>();
			for (const v of def.values(row)) {
				if (seen.has(v.value)) continue;
				seen.add(v.value);
				if (!wordPrefix(v.label, typed) || picked.has(chipKey({ kind: def.kind, value: v.value })))
					continue;
				const hit = found.get(v.value);
				if (hit) hit.count++;
				else
					found.set(v.value, {
						kind: def.kind,
						kindLabel: def.kindLabel,
						value: v.value,
						label: v.label,
						count: 1,
					});
			}
		}
		out.push(
			...[...found.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
		);
	}
	return out.slice(0, max);
}

export function pruneChips(chips: Chip[], available: Set<string>): Chip[] {
	return chips.filter((c) => available.has(chipKey(c)));
}

const PREFIX = 'landfallhq.filters.';

/** The remembered value, or `fallback` when there is none, it doesn't parse, or it fails `check`. */
export function loadFilter<V>(key: string, fallback: V, check?: (v: unknown) => v is V): V {
	try {
		const raw = localStorage.getItem(PREFIX + key);
		if (raw === null) return fallback;
		const value: unknown = JSON.parse(raw);
		if (check && !check(value)) return fallback;
		return value as V;
	} catch {
		return fallback;
	}
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A remembered `{ chips, ... }` value, checked: the stored JSON is not trusted. Only well-formed
 * chips are kept; `saved` is the rest of the object, for the caller to check its own fields.
 */
export function loadChips(key: string): { chips: Chip[]; saved: Record<string, unknown> } {
	const saved = loadFilter<Record<string, unknown>>(key, {}, isRecord);
	return { chips: Array.isArray(saved.chips) ? saved.chips.filter(isChip) : [], saved };
}

export function saveFilter(key: string, value: unknown): void {
	try {
		localStorage.setItem(PREFIX + key, JSON.stringify(value));
	} catch {
		// Nothing remembered; fine.
	}
}
