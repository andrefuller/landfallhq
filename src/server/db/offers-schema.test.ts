import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { tempDb } from '../test/helpers.js';
import { offer } from './schema.js';

const addJob = (db: ReturnType<typeof tempDb>) => {
	db.run(sql`insert into company (id, name) values (1, 'c')`);
	db.run(
		sql`insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at) values (1, 1, 't', (select min(id) from status), 1, 1, 1)`,
	);
};
const now = { createdAt: 1, updatedAt: 1 };

describe('offer tables', () => {
	it('a second baseline is refused', () => {
		const db = tempDb();
		db.insert(offer)
			.values({ kind: 'baseline', label: 'Now', ...now })
			.run();
		expect(() =>
			db
				.insert(offer)
				.values({ kind: 'baseline', label: 'Again', ...now })
				.run(),
		).toThrow();
	});

	it('an offer needs a job and a baseline needs a label', () => {
		const db = tempDb();
		expect(() =>
			db
				.insert(offer)
				.values({ kind: 'offer', jobId: null, ...now })
				.run(),
		).toThrow();
		expect(() =>
			db
				.insert(offer)
				.values({ kind: 'baseline', label: null, ...now })
				.run(),
		).toThrow();
	});

	it('one offer per job, deleted with the job', () => {
		const db = tempDb();
		addJob(db);
		db.insert(offer)
			.values({ kind: 'offer', jobId: 1, ...now })
			.run();
		expect(() =>
			db
				.insert(offer)
				.values({ kind: 'offer', jobId: 1, ...now })
				.run(),
		).toThrow();
		db.run(sql`delete from job where id = 1`);
		expect(db.select().from(offer).all()).toHaveLength(0);
	});

	it('vest years and cliff default to 4 and 12', () => {
		const db = tempDb();
		const [row] = db
			.insert(offer)
			.values({ kind: 'baseline', label: 'Now', ...now })
			.returning()
			.all();
		expect(row?.vestYears).toBe(4);
		expect(row?.cliffMonths).toBe(12);
	});
});
