import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { dolSettings } from '../../shared/api.js';
import { tempDb } from '../test/helpers.js';
import { analyticsSummary } from './schema.js';

describe('analytics summary', () => {
	it('analytics_summary stores paragraphs as JSON keyed by range and week', () => {
		const db = tempDb();
		db.insert(analyticsSummary)
			.values({ key: '8w:2026-11-09', at: 1, paragraphs: ['a', 'b'], dropped: 1, inputsHash: 'h' })
			.run();
		const row = db
			.select()
			.from(analyticsSummary)
			.where(eq(analyticsSummary.key, '8w:2026-11-09'))
			.get();
		expect(row?.paragraphs).toEqual(['a', 'b']);
	});

	it('dol settings default laidOffOn to null and refuse a bad date', () => {
		expect(dolSettings.parse({}).laidOffOn).toBeNull();
		expect(dolSettings.safeParse({ laidOffOn: '2026-13-01' }).success).toBe(false);
	});
});
