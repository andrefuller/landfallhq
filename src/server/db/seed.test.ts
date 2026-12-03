import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { tempDb } from '../test/helpers.js';
import { company, dolActivity, job, status } from './schema.js';
import { seedDefaults } from './seed.js';

describe('seedDefaults', () => {
	it('seeds 9 statuses in order with roles', () => {
		const db = tempDb();
		const rows = db.select().from(status).orderBy(status.position).all();
		expect(rows.map((r) => [r.label, r.role, r.isEnd])).toEqual([
			['Saved', 'saved', false],
			['Applied', 'applied', false],
			['Recruiter Screen', 'screen', false],
			['Interviewing', 'interviewing', false],
			['Offer', 'offer', false],
			['Accepted', 'accepted', true],
			['Rejected', 'rejected', true],
			['Withdrawn', 'withdrawn', true],
			['Ghosted', 'ghosted', true],
		]);
	});

	it('is idempotent', () => {
		const db = tempDb();
		seedDefaults(db);
		seedDefaults(db);
		expect(db.select().from(status).all()).toHaveLength(9);
	});

	it('deleting a job keeps its dol_activity rows, with jobId set to null', () => {
		const db = tempDb();
		const now = Date.now();
		const c = db.insert(company).values({ name: 'Acme' }).returning().get();
		const j = db
			.insert(job)
			.values({
				companyId: c.id,
				title: 'EM',
				statusId: db.select().from(status).get()?.id ?? 0,
				createdAt: now,
				updatedAt: now,
				lastActivityAt: now,
			})
			.returning()
			.get();
		const a = db
			.insert(dolActivity)
			.values({
				type: 'employer_contact',
				state: 'logged',
				date: '2026-11-05',
				origin: 'application',
				jobId: j.id,
				createdAt: now,
				updatedAt: now,
			})
			.returning()
			.get();
		db.delete(job).where(eq(job.id, j.id)).run();
		const after = db.select().from(dolActivity).where(eq(dolActivity.id, a.id)).get();
		expect(after).toBeDefined();
		expect(after?.jobId).toBeNull();
	});
});
