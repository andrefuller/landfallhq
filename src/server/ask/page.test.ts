import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { company, job, status } from '../db/schema.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { systemPrompt } from './answer.js';
import { pageLine } from './page.js';

const NOW = Date.UTC(2026, 10, 18, 17, 0);

function addJob(db: ReturnType<typeof tempDb>, name: string, title: string) {
	const companyId = db.insert(company).values({ name }).returning().get().id;
	const statusId = db.select().from(status).where(eq(status.role, 'applied')).get()?.id ?? -1;
	return db
		.insert(job)
		.values({ companyId, title, statusId, createdAt: NOW, updatedAt: NOW, lastActivityAt: NOW })
		.returning()
		.get().id;
}

describe('pageLine', () => {
	it('names the job open on the Pipeline page, from the database', () => {
		const db = tempDb();
		const id = addJob(db, 'Tidewater', 'Staff Software Engineer');
		const line = pageLine(db, `/pipeline?job=${id}&tab=overview`, NOW);
		expect(line).toContain('the Pipeline page, with this job open');
		expect(line).toContain(`(job id ${id})`);
		expect(line).toContain('<untrusted_job>Tidewater · Staff Software Engineer</untrusted_job>');
		expect(line).toContain('"This job"');
	});

	it('a missing or bad job id leaves just the page', () => {
		const db = tempDb();
		const plain = 'The user asked this from the Pipeline page. Use it only when';
		expect(pageLine(db, '/pipeline?job=999', NOW)).toContain(plain);
		expect(pageLine(db, '/pipeline?job=1;drop', NOW)).toContain(plain);
		expect(pageLine(db, '/pipeline', NOW)).toContain(plain);
	});

	it('names the other pages, and the DOL week only while DOL is on', () => {
		const db = tempDb();
		expect(pageLine(db, '/', NOW)).toContain('the Today page.');
		expect(pageLine(db, '/offers?past=1', NOW)).toContain('the Offers page.');
		expect(pageLine(db, '/settings/ai', NOW)).toContain('the Settings page.');
		expect(pageLine(db, '/dol?date=2026-10-30', NOW)).toBeNull();
		enableDol(db);
		expect(pageLine(db, '/dol?date=2026-10-30', NOW)).toContain(
			'the DOL page, showing the week that includes Fri, Oct 30.',
		);
	});

	it('nothing for no page, an unknown page or the chat itself', () => {
		const db = tempDb();
		expect(pageLine(db, undefined, NOW)).toBeNull();
		expect(pageLine(db, '', NOW)).toBeNull();
		expect(pageLine(db, '/ask/3', NOW)).toBeNull();
		expect(pageLine(db, 'https://evil.example/pipeline', NOW)).toContain('Pipeline');
	});

	it('goes in the system prompt under the date', () => {
		const db = tempDb();
		const prompt = systemPrompt(db, NOW, 'PAGE LINE');
		expect(prompt).toMatch(/Today is [^\n]+\nPAGE LINE\n\nRules:/);
		expect(systemPrompt(db, NOW)).not.toContain('asked this from');
	});
});
