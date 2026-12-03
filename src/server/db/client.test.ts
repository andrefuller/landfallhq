import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';
import { readSettings } from '../settings.js';
import { buildBase } from '../tailor/base.js';
import { openDb } from './client.js';

const tmpPath = () => join(tmpdir(), `lfq-${randomUUID()}`, 'test.db');

describe('openDb', () => {
	it('deleting a watched board nulls the link on its matches', () => {
		const db = openDb(tmpPath());
		db.run(
			sql`insert into watched_board (id, kind, slug, company, url, added_at) values (1, 'ashby', 'a', 'A', 'u', 1)`,
		);
		db.run(
			sql`insert into match (text_key, key, source, title, company, url, quick_fit, why, state, first_seen_at, last_seen_at, watched_board_id) values ('tk', 'k', 'ashby', 't', 'c', 'u', 0, '', 'later', 1, 1, 1)`,
		);
		db.run(sql`delete from watched_board where id = 1`);
		expect(db.all(sql`select watched_board_id as w from match`)).toEqual([{ w: null }]);
	});

	it('creates tables via migrations', () => {
		const db = openDb(tmpPath());
		const rows = db
			.all<{ name: string }>(sql`select name from sqlite_master where type = 'table'`)
			.filter((r) => !r.name.startsWith('__') && r.name !== 'sqlite_sequence');
		expect(rows.map((r) => r.name).sort()).toEqual(
			[
				'ai_run',
				'analytics_summary',
				'application',
				'attachment',
				'audit_candidate',
				'audit_log',
				'calendar_ask',
				'calendar_removal',
				'chat',
				'chat_message',
				'company',
				'contact',
				'dol_activity',
				'dol_review_dismissed',
				'dol_week',
				'draft',
				'draft_removal',
				'interaction',
				'interview',
				'interview_brief',
				'job',
				'job_contact',
				'job_status_event',
				'mail_message',
				'match',
				'offer',
				'offer_weigh',
				'profile_fact',
				'proposal',
				'push_sent',
				'resume_company',
				'schedule_state',
				'secret',
				'session',
				'setting',
				'status',
				'sync_state',
				'tailored_doc',
				'tailored_doc_version',
				'task',
				'user',
				'watched_board',
				'wrap_up',
			].sort(),
		);
	});

	it('enables WAL and foreign keys', () => {
		const db = openDb(tmpPath());
		expect(db.get<{ journal_mode: string }>(sql`pragma journal_mode`)?.journal_mode).toBe('wal');
		expect(db.get<{ foreign_keys: number }>(sql`pragma foreign_keys`)?.foreign_keys).toBe(1);
	});

	it('is idempotent', () => {
		const p = tmpPath();
		openDb(p).$client.close();
		expect(() => openDb(p)).not.toThrow();
	});
});

describe('watched boards and match review columns', () => {
	it('stores a board and a later match, and refuses a duplicate board', () => {
		const q = openDb(tmpPath()).$client;
		q.exec(`insert into watched_board (kind, slug, company, url, added_at)
			values ('greenhouse', 'acme', 'Acme', 'https://boards.greenhouse.io/acme', 1)`);
		const breakdown = JSON.stringify({
			title: { points: 55, max: 55, note: 'Title matches' },
			location: { points: 0, max: 20, note: 'Remote outside the US', status: 'outside' },
			level: { points: 15, max: 15, note: 'Staff' },
			pipeline: { points: 0, max: 10, note: '' },
		});
		q.prepare(
			`insert into match (key, text_key, source, title, company, url, quick_fit, first_seen_at,
				last_seen_at, state, outside, breakdown, watched_board_id)
			values ('k', 't', 'greenhouse', 'Engineer', 'Acme', 'https://x.test/1', 70, 1, 1, 'later', 1, ?, 1)`,
		).run(breakdown);
		expect(
			q.prepare('select state, outside, other_sources, gone_at, breakdown from match').get(),
		).toEqual({ state: 'later', outside: 1, other_sources: '[]', gone_at: null, breakdown });
		expect(q.prepare('select open_roles, matching, last_error from watched_board').get()).toEqual({
			open_roles: 0,
			matching: 0,
			last_error: null,
		});
		expect(() =>
			q.exec(`insert into watched_board (kind, slug, company, url, added_at)
				values ('greenhouse', 'acme', 'Acme 2', 'https://x.test', 2)`),
		).toThrow(/UNIQUE/);
	});
});

describe('migration 0002 on a populated database', () => {
	it('keeps child rows of job when the job table is rebuilt', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 2);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into status (id, label, role, position) values (1, 'Saved', 'saved', 0);
			insert into company (id, name) values (1, 'Datadog');
			insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at)
				values (1, 1, 'Engineer', 1, 1, 1, 1);
			insert into job_status_event (job_id, to_status_id, at, reason) values (1, 1, 1, 'manual');
			insert into dol_activity (type, state, date, origin, job_id, created_at, updated_at)
				values ('employer_contact', 'logged', '2026-11-02', 'application', 1, 1, 1);
		`);
		old.close();

		const db = openDb(path);
		expect(db.$client.prepare('select count(*) n from job_status_event').get()).toEqual({ n: 1 });
		expect(db.$client.prepare('select job_id from dol_activity').get()).toEqual({ job_id: 1 });
		expect(db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
	});
});

describe('migration 0007 on a populated database', () => {
	it('backfills interaction channel and contact company link without creating companies', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 7);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into company (id, name) values (1, 'Acme');
			insert into contact (id, name, company, created_at) values (1, 'A', ' acme ', 1);
			insert into contact (id, name, company, created_at) values (2, 'B', 'Globex', 1);
			insert into interaction (id, kind, date, summary, created_at) values (1, 'call', '2026-11-01', 'x', 1);
			insert into interaction (id, kind, date, summary, created_at) values (2, 'message', '2026-11-01', 'x', 1);
			insert into interaction (id, kind, date, summary, created_at) values (3, 'note', '2026-11-01', 'x', 1);
		`);
		old.close();

		const db = openDb(path);
		const q = db.$client;
		expect(q.prepare('select id, company_id from contact order by id').all()).toEqual([
			{ id: 1, company_id: 1 },
			{ id: 2, company_id: null },
		]);
		expect(q.prepare('select count(*) n from company').get()).toEqual({ n: 1 });
		// The hand-added ON DELETE SET NULL holds after every later migration.
		q.prepare('delete from company where id = 1').run();
		expect(q.prepare('select company_id from contact where id = 1').get()).toEqual({
			company_id: null,
		});
		expect(q.prepare('select channel, direction from interaction order by id').all()).toEqual([
			{ channel: 'phone', direction: null },
			{ channel: 'other', direction: null },
			{ channel: null, direction: null },
		]);
	});
});

describe('migration 0008 on a populated database', () => {
	it('0008 backfills base from resume facts in id order', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 8);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into profile_fact (id, kind, source, created_at, updated_at) values (1, 'skill', 'resume_pdf', 1, 1);
			insert into profile_fact (id, kind, source, created_at, updated_at) values (2, 'skill', 'linkedin_export', 1, 1);
			insert into profile_fact (id, kind, source, created_at, updated_at) values (3, 'skill', 'resume_pdf', 1, 1);
			insert into profile_fact (id, kind, source, created_at, updated_at) values (4, 'skill', 'manual', 1, 1);
			insert into profile_fact (id, kind, company, title, source, created_at, updated_at) values (5, 'role', 'Acme', 'Dev', 'resume_pdf', 1, 1);
			insert into profile_fact (id, kind, parent_id, text, source, created_at, updated_at) values (6, 'bullet', 5, 'Built X', 'resume_pdf', 1, 1);
			insert into profile_fact (id, kind, parent_id, text, source, created_at, updated_at) values (7, 'bullet', 5, 'Added by hand', 'manual', 1, 1);
		`);
		old.close();

		const db = openDb(path);
		const rows = db.$client
			.prepare('select base, base_position, parent_id from profile_fact order by id')
			.all();
		// A resume role and its bullet join the base like any resume fact, and the bullet keeps its role.
		expect(rows).toEqual([
			{ base: 1, base_position: 1, parent_id: null },
			{ base: 0, base_position: null, parent_id: null },
			{ base: 1, base_position: 2, parent_id: null },
			{ base: 0, base_position: null, parent_id: null },
			{ base: 1, base_position: 3, parent_id: null },
			{ base: 1, base_position: 4, parent_id: 5 },
			{ base: 0, base_position: null, parent_id: 5 },
		]);
		// buildBase reads them back as a base role with its base bullet only.
		expect(buildBase(db)?.roles).toMatchObject([
			{ factId: 5, bullets: [{ factId: 6, text: 'Built X' }] },
		]);
	});
});

describe('migration 0009 on a populated database', () => {
	it('0009 marks only never-edited manual facts as hand made', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 9);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		// 1: added by hand, never edited. 2: imported, then edited (source turned manual).
		// 3: imported, untouched.
		old.exec(`
			insert into profile_fact (id, kind, source, created_at, updated_at) values (1, 'skill', 'manual', 5, 5);
			insert into profile_fact (id, kind, source, created_at, updated_at) values (2, 'skill', 'manual', 5, 9);
			insert into profile_fact (id, kind, source, created_at, updated_at) values (3, 'skill', 'resume_pdf', 5, 5);
		`);
		old.close();

		const db = openDb(path);
		const rows = db.$client.prepare('select hand_made from profile_fact order by id').all();
		expect(rows).toEqual([{ hand_made: 1 }, { hand_made: 0 }, { hand_made: 0 }]);
	});
});

describe('migrations 0010–0011 on a populated database', () => {
	it('keep existing applications, with null pins that a deleted version sets null', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 10);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into status (id, label, role, position) values (1, 'Saved', 'saved', 0);
			insert into company (id, name) values (1, 'Datadog');
			insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at)
				values (1, 1, 'Engineer', 1, 1, 1, 1);
			insert into application (id, job_id, date, method, created_at)
				values (7, 1, '2026-11-02', 'Web site', 1);
		`);
		old.close();

		const db = openDb(path);
		const c = db.$client;
		expect(c.prepare('select id, job_id, resume_version_id from application').get()).toEqual({
			id: 7,
			job_id: 1,
			resume_version_id: null,
		});
		c.exec(`
			insert into tailored_doc (id, job_id, kind, created_at) values (1, 1, 'resume', 1);
			insert into tailored_doc_version (id, doc_id, n, content, cause, created_at)
				values (3, 1, 1, '{}', 'edit', 1);
			update application set resume_version_id = 3;
			delete from tailored_doc_version where id = 3;
		`);
		expect(c.prepare('select resume_version_id from application').get()).toEqual({
			resume_version_id: null,
		});
		expect(c.pragma('foreign_keys', { simple: true })).toBe(1);
	});
});

describe('migration 0019 on a populated database', () => {
	it('gives interviews a uid and updatedAt, and queues only upcoming pending ones for Calendar', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 19);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into status (id, label, role, position) values (1, 'Saved', 'saved', 0);
			insert into company (id, name) values (1, 'Acme');
			insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at)
				values (1, 1, 'Engineer', 1, 1, 1, 1);
			insert into interview (id, job_id, kind, starts_at, outcome, created_at)
				values (1, 1, 'technical', '2099-01-20T15:00:00-05:00', 'pending', 5);
			insert into interview (id, job_id, kind, starts_at, outcome, created_at)
				values (2, 1, 'technical', '2001-01-20T15:00:00-05:00', 'pending', 6);
			insert into interview (id, job_id, kind, starts_at, outcome, created_at)
				values (3, 1, 'technical', '2099-01-20T15:00:00-05:00', 'cancelled', 7);
		`);
		old.close();

		const q = openDb(path).$client;
		const rows = q
			.prepare('select uid, updated_at, calendar_dirty, calendar_owned from interview order by id')
			.all() as { uid: string; updated_at: number; calendar_dirty: number }[];
		expect(rows.map((r) => r.uid)).toEqual([
			expect.stringMatching(/^[0-9a-f]{32}$/),
			expect.stringMatching(/^[0-9a-f]{32}$/),
			expect.stringMatching(/^[0-9a-f]{32}$/),
		]);
		expect(new Set(rows.map((r) => r.uid)).size).toBe(3);
		// 0020: the time counts as changed when the row last changed.
		expect(q.prepare('select time_updated_at t from interview order by id').all()).toEqual([
			{ t: 5 },
			{ t: 6 },
			{ t: 7 },
		]);
		expect(rows.map((r) => [r.updated_at, r.calendar_dirty])).toEqual([
			[5, 1],
			[6, 0],
			[7, 0],
		]);
	});
});

describe('migration 0025 on a populated database', () => {
	it('renumbers each job’s rounds by start time, no time last', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 25);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert or ignore into status (id, label, role, position) values (1, 'Saved', 'saved', 0);
			insert into company (id, name) values (1, 'Acme');
			insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at)
				values (1, 1, 'A', 1, 1, 1, 1), (2, 1, 'B', 1, 1, 1, 1);
			insert into interview (id, job_id, round, kind, starts_at, created_at) values
				(1, 1, 1, 'final', '2027-01-20T15:00:00-05:00', 1),
				(2, 1, 2, 'phone_screen', '2027-01-05T09:00:00Z', 1),
				(3, 1, 3, 'other', null, 1),
				(4, 1, 4, 'technical', '2027-01-20T19:30:00Z', 1),
				(5, 2, 7, 'technical', '2027-02-01T10:00:00Z', 1);
		`);
		old.close();

		const db = openDb(path);
		const rows = db.$client.prepare('select id, round from interview order by id').all();
		// 15:00-05:00 is 20:00Z, after 19:30Z.
		expect(rows).toEqual([
			{ id: 1, round: 3 },
			{ id: 2, round: 1 },
			{ id: 3, round: 4 },
			{ id: 4, round: 2 },
			{ id: 5, round: 1 },
		]);
	});
});

describe('migration 0026 on a populated database', () => {
	it('links unlinked contacts to the company of that name, creating none', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 26);
		writeFileSync(journalPath, JSON.stringify(journal));

		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into company (id, name) values (1, 'Brightplate'), (2, 'Quillfield');
			insert into contact (id, name, company, company_id, created_at) values
				(1, 'Brad', 'BRIGHTPLATE ', null, 1),
				(2, 'Rachel', 'Quillfield', null, 1),
				(3, 'Leslie', 'Abacus Group, LLC', null, 1),
				(4, 'Kept', 'Brightplate', 2, 1),
				(5, 'None', null, null, 1);
		`);
		old.close();

		const db = openDb(path);
		expect(db.$client.prepare('select id, company_id from contact order by id').all()).toEqual([
			{ id: 1, company_id: 1 },
			{ id: 2, company_id: 2 },
			{ id: 3, company_id: null },
			{ id: 4, company_id: 2 },
			{ id: 5, company_id: null },
		]);
		expect(db.$client.prepare('select count(*) n from company').get()).toEqual({ n: 2 });
	});
});

describe('migration 0027 on a populated database', () => {
	it('moves a saved audit start on the old default to 2026-09-14 and keeps any other', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const run = (auditStart: string) => {
			const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
			mkdirSync(join(partial, 'meta'), { recursive: true });
			cpSync(migrations, partial, { recursive: true });
			const journalPath = join(partial, 'meta', '_journal.json');
			const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
			journal.entries = journal.entries.slice(0, 27);
			writeFileSync(journalPath, JSON.stringify(journal));
			const path = tmpPath();
			mkdirSync(dirname(path), { recursive: true });
			const old = new Database(path);
			migrate(drizzle(old), { migrationsFolder: partial });
			old
				.prepare("insert into setting (key, value, updated_at) values ('google', ?, 1)")
				.run(JSON.stringify({ calendarId: 'primary', auditStart }));
			old.close();
			const db = openDb(path);
			const row = db.$client.prepare("select value from setting where key = 'google'").get() as {
				value: string;
			};
			return JSON.parse(row.value);
		};
		expect(run('2026-09-01')).toEqual({ calendarId: 'primary', auditStart: '2026-09-14' });
		expect(run('2026-10-05')).toEqual({ calendarId: 'primary', auditStart: '2026-10-05' });
	});
});

describe('migration 0028 on a populated database', () => {
	it('keeps interviews with null reminder columns and adds push_sent', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 28);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert or ignore into status (id, label, role, position) values (1, 'Saved', 'saved', 0);
			insert into company (id, name) values (1, 'Acme');
			insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at)
				values (1, 1, 'A', 1, 1, 1, 1);
			insert into interview (id, job_id, round, kind, starts_at, created_at)
				values (1, 1, 1, 'final', '2027-01-20T15:00:00-05:00', 1);
		`);
		old.close();
		const db = openDb(path);
		expect(
			db.$client.prepare('select remind_evening, remind_minutes from interview where id = 1').get(),
		).toEqual({ remind_evening: null, remind_minutes: null });
		expect(db.$client.prepare('select count(*) as n from push_sent').get()).toEqual({ n: 0 });
	});
});

describe('migration 0036 on a populated database', () => {
	it('moves outreach the AI turned down to not_job and leaves every other row as it was', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 36);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		migrate(drizzle(old), { migrationsFolder: partial });
		const add = old.prepare(
			"insert into mail_message (gmail_id, thread_id, kind, from_email, date, state, signal, created_at) values (?, 't', ?, 'a@b.example', 1, ?, ?, 1)",
		);
		add.run('avis', 'outreach', 'ignored', 'not_outreach');
		add.run('medicare', 'outreach', 'ignored', 'not_outreach');
		add.run('dismissed', 'outreach', 'ignored', 'dismissed');
		add.run('open', 'outreach', 'new', null);
		add.run('reply', 'reply', 'ignored', 'not_outreach');
		old.close();
		const db = openDb(path);
		expect(
			db.$client.prepare('select gmail_id, signal from mail_message order by id').all(),
		).toEqual([
			{ gmail_id: 'avis', signal: 'not_job' },
			{ gmail_id: 'medicare', signal: 'not_job' },
			{ gmail_id: 'dismissed', signal: 'dismissed' },
			{ gmail_id: 'open', signal: null },
			{ gmail_id: 'reply', signal: 'not_outreach' },
		]);
	});
});

describe('migration 0037 on a populated database', () => {
	it('merges companies equal ignoring case and renumbers duplicate version numbers, losing nothing', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 37);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		old.pragma('foreign_keys = ON');
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into resume_company (id, name, location, positioning) values
				(1, 'Acme', null, 'Ads'),
				(2, 'ACME', 'NYC', 'Other ads'),
				(3, 'acme', 'Remote', null),
				(4, 'Globex', '', null),
				(5, 'GLOBEX', 'Springfield', ''),
				(6, 'Initech', 'Austin', null);
			insert or ignore into status (id, label, role, position) values (1, 'Saved', 'saved', 0);
			insert into company (id, name) values (1, 'Acme');
			insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at)
				values (1, 1, 'A', 1, 1, 1, 1);
			insert into tailored_doc (id, job_id, kind, created_at) values
				(1, 1, 'resume', 1), (2, 1, 'cover_letter', 1);
			insert into tailored_doc_version (id, doc_id, n, content, cause, restored_from, created_at) values
				(10, 1, 1, '"a"', 'ai', null, 1),
				(11, 1, 2, '"b"', 'edit', null, 1),
				(12, 1, 2, '"c"', 'edit', null, 1),
				(13, 1, 3, '"d"', 'restore', 3, 1),
				(14, 1, 4, '"e"', 'restore', 1, 1),
				(20, 2, 1, '"x"', 'ai', null, 1),
				(21, 2, 2, '"y"', 'restore', 1, 1);
		`);
		old.close();

		const db = openDb(path);
		const q = db.$client;
		expect(
			q.prepare('select id, name, location, positioning from resume_company order by id').all(),
		).toEqual([
			{ id: 1, name: 'Acme', location: 'NYC', positioning: 'Ads' },
			{ id: 4, name: 'Globex', location: 'Springfield', positioning: null },
			{ id: 6, name: 'Initech', location: 'Austin', positioning: null },
		]);
		expect(
			q
				.prepare(
					'select id, doc_id, n, content, restored_from from tailored_doc_version order by id',
				)
				.all(),
		).toEqual([
			{ id: 10, doc_id: 1, n: 1, content: '"a"', restored_from: null },
			{ id: 11, doc_id: 1, n: 2, content: '"b"', restored_from: null },
			{ id: 12, doc_id: 1, n: 3, content: '"c"', restored_from: null },
			{ id: 13, doc_id: 1, n: 4, content: '"d"', restored_from: 4 },
			{ id: 14, doc_id: 1, n: 5, content: '"e"', restored_from: 1 },
			{ id: 20, doc_id: 2, n: 1, content: '"x"', restored_from: null },
			{ id: 21, doc_id: 2, n: 2, content: '"y"', restored_from: 1 },
		]);
		// Both are enforced from now on.
		expect(() => q.prepare("insert into resume_company (name) values ('INITECH')").run()).toThrow(
			/UNIQUE/,
		);
		expect(() =>
			q
				.prepare(
					"insert into tailored_doc_version (doc_id, n, content, cause, created_at) values (2, 2, '1', 'ai', 1)",
				)
				.run(),
		).toThrow(/UNIQUE/);
	});
});

describe('migration 0040 on a populated database', () => {
	it('gives each company with a logo the logo stamp it had (fetched_at), and others none', () => {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 40);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(`
			insert into company (id, name, logo_stored_name, logo_mime, fetched_at) values
				(1, 'Logo', 'a.png', 'image/png', 100),
				(2, 'Fetched, no logo', null, null, 200),
				(3, 'Never fetched', null, null, null);
		`);
		old.close();
		const db = openDb(path);
		expect(
			db.$client.prepare('select id, fetched_at, logo_updated_at from company order by id').all(),
		).toEqual([
			{ id: 1, fetched_at: 100, logo_updated_at: 100 },
			{ id: 2, fetched_at: 200, logo_updated_at: null },
			{ id: 3, fetched_at: null, logo_updated_at: null },
		]);
	});
});

describe('migration 0050 on a populated database', () => {
	function before0050(seed: string) {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 50);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(seed);
		old.close();
		return openDb(path);
	}
	const row = `insert into dol_activity (type, state, date, origin, created_at, updated_at)
		values ('employer_contact', 'logged', '2026-11-02', 'application', 1, 1);`;

	it('turns DOL on when activity exists and no dol setting was stored', () => {
		const db = before0050(row);
		expect(db.$client.prepare("select value from setting where key = 'dol'").get()).toEqual({
			value: '{"enabled":true}',
		});
	});

	it('keeps a stored dol setting and adds enabled', () => {
		const db = before0050(
			`${row} insert into setting (key, value, updated_at) values ('dol', '{"required":2,"timeZone":"America/Chicago"}', 1);`,
		);
		const dol = readSettings(db).dol;
		expect(dol.required).toBe(2);
		expect(dol.timeZone).toBe('America/Chicago');
		expect(dol.enabled).toBe(true);
	});

	it('leaves DOL off with no activity', () => {
		const db = before0050('');
		expect(db.$client.prepare("select count(*) n from setting where key = 'dol'").get()).toEqual({
			n: 0,
		});
		expect(readSettings(db).dol.enabled).toBe(false);
	});
});

describe('migration 0051: the name moves to contact details', () => {
	function before0051(seed: string) {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 51);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(seed);
		old.close();
		return openDb(path);
	}
	const stored = (db: ReturnType<typeof openDb>, key: string) =>
		JSON.parse(
			(db.$client.prepare('select value from setting where key = ?').get(key) as { value: string })
				.value,
		);
	const dol = `insert into setting (key, value, updated_at) values ('dol', '{"enabled":true,"required":3,"firstName":"Renée","lastName":"Ellis"}', 1);`;

	it('copies the name into existing contact details and keeps their other fields', () => {
		const db = before0051(
			`${dol} insert into setting (key, value, updated_at) values ('contact', '{"name":"Renée Ellis","email":"a@b.co"}', 1);`,
		);
		expect(readSettings(db).contact).toMatchObject({
			firstName: 'Renée',
			lastName: 'Ellis',
			name: 'Renée Ellis',
			email: 'a@b.co',
		});
		expect(stored(db, 'dol')).toEqual({ enabled: true, required: 3 });
	});

	it('creates the contact details when none were saved', () => {
		const db = before0051(dol);
		expect(stored(db, 'contact')).toEqual({ firstName: 'Renée', lastName: 'Ellis' });
		expect(readSettings(db).dol.enabled).toBe(true);
	});

	it('leaves contact details alone when no name was saved', () => {
		const db = before0051(
			`insert into setting (key, value, updated_at) values ('dol', '{"enabled":true,"firstName":"","lastName":""}', 1);
			insert into setting (key, value, updated_at) values ('contact', '{"name":"X"}', 1);`,
		);
		expect(stored(db, 'contact')).toEqual({ name: 'X' });
		expect(stored(db, 'dol')).toEqual({ enabled: true });
	});
});

describe('migration 0058: the built-in Ghosted status', () => {
	const OLD_DEFAULTS = `
		insert into status (id, label, role, position, is_end) values
			(1, 'Saved', 'saved', 0, 0), (2, 'Applied', 'applied', 1, 0),
			(3, 'Recruiter Screen', 'screen', 2, 0), (4, 'Interviewing', 'interviewing', 3, 0),
			(5, 'Offer', 'offer', 4, 0), (6, 'Accepted', 'accepted', 5, 1),
			(7, 'Rejected', 'rejected', 6, 1), (8, 'Withdrawn', 'withdrawn', 7, 1);`;

	/** A database migrated up to 0057 with `seed` run in it, then opened (0058 and the seed run). */
	function upgrade(seed: string) {
		const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
		const partial = join(tmpdir(), `lfq-${randomUUID()}`, 'migrations');
		mkdirSync(join(partial, 'meta'), { recursive: true });
		cpSync(migrations, partial, { recursive: true });
		const journalPath = join(partial, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
		journal.entries = journal.entries.slice(0, 58);
		writeFileSync(journalPath, JSON.stringify(journal));
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		const old = new Database(path);
		migrate(drizzle(old), { migrationsFolder: partial });
		old.exec(seed);
		old.close();
		return openDb(path);
	}
	const rows = (db: ReturnType<typeof openDb>) =>
		db.$client
			.prepare('select id, label, role, position, is_end from status order by position')
			.all() as {
			id: number;
			label: string;
			role: string | null;
			position: number;
			is_end: number;
		}[];

	it('adds Ghosted right after Withdrawn, moving later statuses down', () => {
		const db = upgrade(
			`${OLD_DEFAULTS} insert into status (id, label, role, position) values (9, 'Phone Screen', null, 8);`,
		);
		const r = rows(db);
		expect(r.map((s) => [s.label, s.position])).toEqual([
			['Saved', 0],
			['Applied', 1],
			['Recruiter Screen', 2],
			['Interviewing', 3],
			['Offer', 4],
			['Accepted', 5],
			['Rejected', 6],
			['Withdrawn', 7],
			['Ghosted', 8],
			['Phone Screen', 9],
		]);
		expect(r.find((s) => s.label === 'Ghosted')).toMatchObject({ role: 'ghosted', is_end: 1 });
	});

	it('adopts a status of theirs labelled Ghosted, keeping its jobs', () => {
		const db = upgrade(`${OLD_DEFAULTS}
			insert into status (id, label, role, position, is_end) values (9, ' ghosted ', null, 8, 0);
			insert into company (id, name) values (1, 'Acme');
			insert into job (id, company_id, title, status_id, created_at, updated_at, last_activity_at)
				values (1, 1, 'Engineer', 9, 1, 1, 1);`);
		const r = rows(db);
		expect(r).toHaveLength(9);
		expect(r.at(-1)).toEqual({
			id: 9,
			label: ' ghosted ',
			role: 'ghosted',
			position: 8,
			is_end: 1,
		});
		expect(db.$client.prepare('select status_id from job where id = 1').get()).toEqual({
			status_id: 9,
		});
	});

	it('a fresh database still gets every default', () => {
		const db = upgrade('');
		expect(rows(db).map((s) => s.role)).toEqual([
			'saved',
			'applied',
			'screen',
			'interviewing',
			'offer',
			'accepted',
			'rejected',
			'withdrawn',
			'ghosted',
		]);
	});

	it('changes nothing when Ghosted is already built in', () => {
		const path = tmpPath();
		mkdirSync(dirname(path), { recursive: true });
		openDb(path).$client.close();
		const db = openDb(path);
		expect(rows(db)).toHaveLength(9);
		expect(rows(db).filter((s) => s.role === 'ghosted')).toHaveLength(1);
	});
});
