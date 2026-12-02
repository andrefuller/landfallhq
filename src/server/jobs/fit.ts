import { z } from 'zod';
import type { FitBreakdown } from '../../shared/api.js';
import { UNTRUSTED_RULE, untrusted } from '../ai/prompt.js';
import type { Db } from '../db/client.js';
import { profileFact } from '../db/schema.js';

/** What the AI returns. It gives no score: code computes that from the checked breakdown. */
export const fitOutput = z.object({
	requirements: z.array(
		z.object({
			text: z.string(),
			kind: z.enum(['must', 'nice']),
			result: z.enum(['met', 'partial', 'missing']),
			factIds: z.array(z.number().int()),
			note: z.string(),
		}),
	),
});
export type FitOutput = z.infer<typeof fitOutput>;

export function fitSystem(name: string): string {
	return `You compare a job posting's requirements with ${name}'s profile. ${UNTRUSTED_RULE} For each requirement, say whether the profile meets it (met), partly meets it (partial) or does not show it (missing). Cite only fact ids shown in the profile list, in factIds. Never state anything about ${name} that is not in a fact you cite. If you are unsure, mark the requirement missing. Keep each note to one short sentence. A note on a missing requirement must describe only the requirement or the gap, never claim anything about ${name}'s experience. Do not give a score.`;
}

const MAX_DESCRIPTION = 30_000;

export function fitPrompt(
	facts: string,
	job: { description: string | null; mustHaves: string[]; niceToHaves: string[] },
): string {
	const list = (items: string[]) =>
		items.length ? items.map((s) => `- ${s}`).join('\n') : '(none)';
	const posting = [
		`Must-haves:\n${list(job.mustHaves)}`,
		`Nice-to-haves:\n${list(job.niceToHaves)}`,
		`Description:\n${(job.description ?? '').slice(0, MAX_DESCRIPTION)}`,
	].join('\n\n');
	return `Profile (cite these ids):\n${facts}\n\n${untrusted('posting', posting)}`;
}

/** Drops cited ids that are not real facts; met/partial left with none become missing. */
export function checkFit(raw: FitOutput, validIds: Set<number>): FitBreakdown {
	return {
		requirements: raw.requirements.map((r) => {
			const factIds = [...new Set(r.factIds)].filter((id) => validIds.has(id));
			const downgraded = r.result !== 'missing' && factIds.length === 0;
			// A downgraded claim loses its note too: the note justified a claim with no valid citation.
			return {
				...r,
				result: downgraded ? 'missing' : r.result,
				factIds,
				note: downgraded ? '' : r.note,
				downgraded,
			};
		}),
	};
}

const WEIGHT = { must: 2, nice: 1 } as const;
const CREDIT = { met: 1, partial: 0.5, missing: 0 } as const;

export function fitScore(b: FitBreakdown): number | null {
	let earned = 0;
	let possible = 0;
	for (const r of b.requirements) {
		possible += WEIGHT[r.kind];
		earned += WEIGHT[r.kind] * CREDIT[r.result];
	}
	return possible === 0 ? null : Math.round((100 * earned) / possible);
}

/** The ids of all current profile facts. */
export function currentFactIds(db: Pick<Db, 'select'>): Set<number> {
	return new Set(
		db
			.select({ id: profileFact.id })
			.from(profileFact)
			.all()
			.map((f) => f.id),
	);
}

/** A stored fit re-checked against the facts that exist now, with its score recomputed. */
export function currentFit<
	T extends { fitBreakdown: FitBreakdown | null; fitScore: number | null },
>(row: T, factIds: Set<number>): T {
	if (!row.fitBreakdown) return row;
	const checked = checkFit(row.fitBreakdown, factIds);
	// A requirement downgraded earlier stays flagged even though it now reads as missing.
	const fitBreakdown = {
		requirements: checked.requirements.map((r, i) => ({
			...r,
			downgraded: r.downgraded || !!row.fitBreakdown?.requirements[i]?.downgraded,
		})),
	};
	return { ...row, fitBreakdown, fitScore: fitScore(fitBreakdown) };
}
