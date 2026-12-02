// A redraft with their instructions: the prompt gets the current draft to revise and what they
// want changed. Without instructions a redraft starts fresh, as before.
import { z } from 'zod';
import { MAX_INSTRUCTIONS } from '../../shared/redraft.js';
import { untrusted } from '../ai/prompt.js';

/** The draft routes' body: instructions are optional; blank counts as none. */
export const redraftInput = z
	.object({ instructions: z.string().trim().max(MAX_INSTRUCTIONS).optional() })
	.transform((b) => ({ instructions: b.instructions || undefined }));

/** Reads the body; a missing or empty one is no instructions, a bad one is null (a 400). */
export async function readRedraft(req: { json(): Promise<unknown> }) {
	const raw = await req.json().catch(() => ({}));
	const body = redraftInput.safeParse(raw ?? {});
	return body.success ? body.data : null;
}

/** The prompt parts for their instructions, with `current` (the latest draft as text) to revise. */
export function redraftParts(instructions: string | undefined, current: string | null): string[] {
	if (!instructions) return [];
	return [
		...(current
			? [
					`The current draft, to revise. Keep what the instructions don't ask to change:\n${untrusted('current_draft', current)}`,
				]
			: []),
		`Their instructions for this draft, in their own words:\n"""\n${instructions}\n"""\nFollow them: on length, tone, order and emphasis they win over the guidance above. The rules on facts always hold: when an instruction would need a claim that no cited fact supports, leave that part out.`,
	];
}
