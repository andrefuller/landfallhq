import { eq } from 'drizzle-orm';
import type { JobChange, JobRow, JobUpdateApply } from '../../shared/api.js';
import type { Db } from '../db/client.js';
import { job } from '../db/schema.js';
import { type JobExtract, normalize, similarTitle } from './paste.js';
import { updateJobIn } from './repo.js';

const MAX_DESCRIPTION = 50_000;
const MAX_LIST = 40;
const MAX_ITEM = 300;
const RECRUITER = /From the recruiter \([^)]*\):\n/g;

/** "From the recruiter (Nov 23):" for a YYYY-MM-DD day. */
export function recruiterHeading(today: string): string {
	const day = new Date(`${today}T00:00:00Z`).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	});
	return `From the recruiter (${day}):`;
}

function tokenOverlap(a: string, b: string): number {
	const x = new Set(normalize(a).split(' ').filter(Boolean));
	const y = new Set(normalize(b).split(' ').filter(Boolean));
	const shared = [...x].filter((t) => y.has(t)).length;
	const union = x.size + y.size - shared;
	return union === 0 ? 0 : shared / union;
}

/**
 * True when the saved description already holds this text: it contains it, or a
 * "From the recruiter" section is similar to it (word overlap >= 0.6) or contains it.
 */
export function hasSimilarRecruiterSection(description: string, text: string): boolean {
	const want = normalize(text);
	if (!want) return true;
	if (normalize(description).includes(want)) return true;
	const parts = description.split(RECRUITER).slice(1);
	return parts.some((part) => {
		// A section runs to the next heading, which split already cut off.
		return normalize(part).includes(want) || tokenOverlap(part, text) >= 0.6;
	});
}

function addedItems(saved: string[], extract: string[]): string[] {
	const seen = new Set(saved.map(normalize));
	const added: string[] = [];
	for (const raw of extract) {
		if (saved.length + added.length >= MAX_LIST) break;
		const item = raw.trim();
		const key = normalize(item);
		if (!key || item.length > MAX_ITEM || seen.has(key)) continue;
		seen.add(key);
		added.push(item);
	}
	return added;
}

export function jobChanges(
	saved: JobRow & { company: string },
	extract: JobExtract,
	today: string,
): { changes: JobChange[]; mismatch: { title: string; company: string } | null } {
	const changes: JobChange[] = [];

	const simple = (
		field: 'title' | 'location',
		old: string | null,
		raw: string | undefined,
		max: number,
	) => {
		const next = raw?.trim();
		if (!next || next.length > max) return;
		if (old !== null && normalize(old) === normalize(next)) return;
		changes.push({ field, old, next });
	};
	simple('title', saved.title, extract.title, 200);
	simple('location', saved.location, extract.location, 500);
	if (extract.workMode && extract.workMode !== saved.workMode) {
		changes.push({ field: 'workMode', old: saved.workMode, next: extract.workMode });
	}

	// A change needs a stated target. The method comes from the extract, or from the target's
	// shape, and neither end is taken from the saved job (an email is never saved as "web").
	const target = extract.applyTarget?.trim() || undefined;
	if (target && target.length <= 500) {
		const method =
			extract.applyMethod ??
			// A link first: one can contain an @ (https://x.com/u@h.co) and is still a web page.
			(/^https?:\/\//i.test(target)
				? 'web'
				: /[^\s@]+@[^\s@]+\.[^\s@]+/.test(target)
					? 'email'
					: 'other');
		const same =
			method === saved.applyMethod &&
			target.toLowerCase() === (saved.applyTarget ?? '').trim().toLowerCase();
		if (!same) {
			changes.push({
				field: 'apply',
				old: { method: saved.applyMethod, target: saved.applyTarget },
				next: { method, target },
			});
		}
	}

	if (extract.salaryMin !== undefined || extract.salaryMax !== undefined) {
		const next = {
			min: extract.salaryMin ?? saved.salaryMin,
			max: extract.salaryMax ?? saved.salaryMax,
		};
		const inverted = next.min !== null && next.max !== null && next.min > next.max;
		if (!inverted && (next.min !== saved.salaryMin || next.max !== saved.salaryMax)) {
			changes.push({
				field: 'salary',
				old: { min: saved.salaryMin, max: saved.salaryMax },
				next,
			});
		}
	}

	for (const field of ['mustHaves', 'niceToHaves'] as const) {
		const added = addedItems(saved[field], extract[field]);
		if (added.length > 0) changes.push({ field, old: saved[field], added });
	}

	const text = extract.description?.trim();
	if (text) {
		const old = saved.description;
		if (!old?.trim()) {
			if (text.length <= MAX_DESCRIPTION) {
				changes.push({ field: 'description', old: null, next: text, mode: 'fill' });
			}
		} else if (!hasSimilarRecruiterSection(old, text)) {
			const next = `${recruiterHeading(today)}\n${text}`;
			if (old.length + 2 + next.length <= MAX_DESCRIPTION) {
				changes.push({ field: 'description', old, next, mode: 'append' });
			}
		}
	}

	const company = extract.company.trim();
	const title = extract.title.trim();
	const mismatch =
		(company && normalize(company) !== normalize(saved.company)) ||
		(title && !similarTitle(title, saved.title))
			? { title: extract.title, company: extract.company }
			: null;

	return { changes, mismatch };
}

/**
 * Saves the ticked changes in one write. Lists and the description merge into the job as it is
 * now, not as it was when the changes were read: a fill whose job has a description meanwhile
 * becomes an append, and a section already there is skipped. Null when the job is gone.
 */
export function applyJobChanges(
	db: Db,
	id: number,
	changes: JobUpdateApply['changes'],
	now: number,
	today: string,
): JobRow | null {
	return db.transaction((tx) => {
		const current = tx.select().from(job).where(eq(job.id, id)).get();
		if (!current) return null;
		const patch: Parameters<typeof updateJobIn>[2] = {};
		for (const c of changes) {
			switch (c.field) {
				case 'title':
				case 'location':
					patch[c.field] = c.next;
					break;
				case 'workMode':
					patch.workMode = c.next;
					break;
				// A change never clears a value (a null end was already null when it was read), so
				// a null in the request leaves the saved value alone.
				case 'apply':
					patch.applyMethod = c.next.method ?? undefined;
					patch.applyTarget = c.next.target ?? undefined;
					break;
				case 'salary':
					{
						const min = c.next.min ?? current.salaryMin;
						const max = c.next.max ?? current.salaryMax;
						// Skip a range that would be upside down against the job as saved now.
						if (min !== null && max !== null && min > max) break;
						patch.salaryMin = c.next.min ?? undefined;
						patch.salaryMax = c.next.max ?? undefined;
					}
					break;
				case 'mustHaves':
				case 'niceToHaves': {
					const added = addedItems(current[c.field], c.added);
					if (added.length > 0) patch[c.field] = [...current[c.field], ...added];
					break;
				}
				case 'description': {
					const old = current.description?.trim() ? current.description : '';
					const section = c.mode === 'append' ? c.next : `${recruiterHeading(today)}\n${c.next}`;
					const body = section.replace(/^From the recruiter \([^)]*\):\n/, '');
					if (!old) {
						// Nothing to append to: the text alone, without the section heading.
						patch.description = body;
						break;
					}
					const next = `${old}\n\n${section}`;
					if (hasSimilarRecruiterSection(old, body) || next.length > MAX_DESCRIPTION) break;
					patch.description = next;
				}
			}
		}
		return updateJobIn(tx, id, patch, now);
	});
}
