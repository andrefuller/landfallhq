import type { Db } from './client.js';
import { status } from './schema.js';

const DEFAULT_STATUSES = [
	['Saved', 'saved', false],
	['Applied', 'applied', false],
	['Recruiter Screen', 'screen', false],
	['Interviewing', 'interviewing', false],
	['Offer', 'offer', false],
	['Accepted', 'accepted', true],
	['Rejected', 'rejected', true],
	['Withdrawn', 'withdrawn', true],
	['Ghosted', 'ghosted', true],
] as const;

export function seedDefaults(db: Db): void {
	if (db.select().from(status).limit(1).all().length > 0) return;
	db.insert(status)
		.values(
			DEFAULT_STATUSES.map(([label, role, isEnd], position) => ({ label, role, position, isEnd })),
		)
		.run();
}
