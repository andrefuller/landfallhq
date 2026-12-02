import { eq, min } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { dolActivity } from '../db/schema.js';

/** The date of the earliest logged DOL row, or null when nothing is logged yet. */
export function firstLoggedDate(db: Db): string | null {
	return (
		db
			.select({ first: min(dolActivity.date) })
			.from(dolActivity)
			.where(eq(dolActivity.state, 'logged'))
			.get()?.first ?? null
	);
}
