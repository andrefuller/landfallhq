// "Not a claim, keep it": a flagged word they say isn't a claim about them ("worked with Product").
// Each is kept on the exact text of one part, so editing that part brings the flag back. Kept
// issues are still listed in the review but don't block. "Not traced to your profile" can't be
// kept: a part that cites nothing needs Remove or "It's true, add to profile".

import { z } from 'zod';

export { canKeep, isKept, unkept } from './not-claims-values.js';

export type NotClaim = { text: string; term: string };

export const notClaims = z
	.array(z.object({ text: z.string().max(2000), term: z.string().max(200) }).strict())
	.max(200);
