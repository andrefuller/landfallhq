// Zod-free: the browser imports these from here, not ./mail.js, so zod stays out of its bundle.

/**
 * zod 4's `z.string().datetime({ offset: true })`, as a plain pattern so the browser needn't load
 * zod: a real calendar date, seconds always, then Z or ±hh:mm. mail-values.test.ts holds the two
 * to the same answers.
 */
export const ISO_INSTANT =
	/^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)))$/;

/** The kinds they can set to apply on their own when an email arrives (Settings → Google). */
export const AUTO_KINDS = ['contact', 'interview', 'task', 'prep'] as const;

/**
 * A usable round time, checked the same way in the browser and on the server: an ISO instant with
 * its offset, never the free text ("Thursday afternoon") an older item may hold. Else null.
 */
export const timeOf = (startsAt: string | null | undefined): string | null =>
	startsAt && ISO_INSTANT.test(startsAt) ? startsAt : null;

/** How far back a look-back for recruiter messages can read (Ruling 43). */
export const LOOKBACK_DAYS = [60, 90, 180, 365] as const;
