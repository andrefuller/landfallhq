import { DEFAULT_SETTINGS, type Settings, settingsSchema } from '../shared/api.js';
import { applicantName } from './ai/prompt.js';
import type { Db } from './db/client.js';
import { setting } from './db/schema.js';

// Each known key is read on its own, so a stale or invalid row only drops itself.
export function readSettings(db: Pick<Db, 'select'>): Settings {
	const out: Settings = { ...DEFAULT_SETTINGS };
	for (const row of db.select().from(setting).all()) {
		const field = settingsSchema.shape[row.key as keyof Settings];
		const parsed = field?.safeParse(JSON.parse(row.value));
		if (parsed?.success) Object.assign(out, { [row.key]: parsed.data });
	}
	return out;
}

/** The applicant's first name from Settings, as the AI prompts name them. */
export function promptName(db: Pick<Db, 'select'>): string {
	return applicantName(readSettings(db).contact.firstName);
}

/** Stores one settings key (its whole value, as JSON), replacing what was there. */
export function writeSettingKey(db: Pick<Db, 'insert'>, key: string, value: unknown, at: number) {
	const json = JSON.stringify(value);
	db.insert(setting)
		.values({ key, value: json, updatedAt: at })
		.onConflictDoUpdate({ target: setting.key, set: { value: json, updatedAt: at } })
		.run();
}
