import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import {
	attachment,
	auditCandidate,
	auditLog,
	company,
	dolActivity,
	dolWeek,
	job,
	mailMessage,
	status,
} from '../db/schema.js';
import { uploadsDir } from '../dol/files.js';
import { recordDol } from '../dol/record.js';
import type { Deps } from '../http/context.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA } from '../test/helpers.js';
import { addAll, addCandidate, auditWeeks, dismissCandidate } from './weeks.js';

const NOW = Date.UTC(2026, 10, 9, 17); // Mon 2026-11-09 in New York

function setup() {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-audit-'));
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	enableDol(db);
	const deps: Deps = {
		db,
		config: loadConfig({
			LANDFALL_SECRET_KEY: keyA.toString('base64'),
			DATABASE_PATH: databasePath,
		}),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
	};
	let n = 0;
	const candidate = (o: Partial<typeof auditCandidate.$inferInsert> = {}) => {
		n++;
		const gmailId = o.gmailId ?? `g${n}`;
		db.insert(mailMessage)
			.values({
				gmailId,
				threadId: `t-${gmailId}`,
				kind: 'audit',
				fromEmail: 'no-reply@greenhouse.io',
				fromName: 'Corvid Labs Hiring',
				to: ['me@example.com'],
				subject: o.subject ?? 'Thank you for applying to Corvid Labs',
				date: NOW,
				text: 'We received your application for Platform Engineer.',
				state: 'done',
				createdAt: NOW,
			})
			.run();
		return db
			.insert(auditCandidate)
			.values({
				gmailId,
				kind: 'confirmation',
				date: '2026-10-15',
				weekStart: '2026-10-12',
				subject: 'Thank you for applying to Corvid Labs',
				fromName: 'Corvid Labs Hiring',
				fromEmail: 'no-reply@greenhouse.io',
				employer: 'Corvid Labs',
				position: 'Platform Engineer',
				method: 'Web site',
				contactInfo: '',
				state: 'open',
				createdAt: NOW,
				...o,
			})
			.returning()
			.get();
	};
	const logged = (date: string, employer = 'Acme') =>
		recordDol(
			db,
			{
				type: 'employer_contact',
				state: 'logged',
				date,
				employer,
				method: 'Email',
				origin: 'manual',
			},
			NOW,
		);
	return { db, deps, candidate, logged, dir: uploadsDir(databasePath) };
}

describe('audit weeks', () => {
	it('runs Monday–Sunday from the week of the start date to the current week', () => {
		const s = setup();
		const weeks = auditWeeks(s.db, NOW);
		expect(weeks[0]).toMatchObject({ start: '2026-09-14', end: '2026-09-20', required: 3 });
		expect(weeks.at(-1)).toMatchObject({ start: '2026-11-09', end: '2026-11-15', current: true });
		expect(weeks).toHaveLength(9);
	});

	it('a past week with 2 logged and 3 required is short; the current week is not yet', () => {
		const s = setup();
		s.logged('2026-09-15', 'Acme');
		s.logged('2026-09-16', 'Initech');
		const weeks = auditWeeks(s.db, NOW);
		expect(weeks[0]).toMatchObject({ count: 2, short: true });
		expect(weeks[0]?.logged).toHaveLength(2);
		expect(weeks.at(-1)).toMatchObject({ count: 0, short: false });
	});

	it('counts each week with its own collapse setting (read once for all weeks)', () => {
		const s = setup();
		s.db.insert(dolWeek).values({ weekStart: '2026-09-14', collapseRepeats: true }).run();
		for (const date of ['2026-09-15', '2026-09-16', '2026-09-22', '2026-09-23'])
			s.logged(date, 'Acme');
		const weeks = auditWeeks(s.db, NOW);
		expect(weeks[0]).toMatchObject({ start: '2026-09-14', count: 1 });
		expect(weeks[1]).toMatchObject({ start: '2026-09-21', count: 2 });
	});

	it('lists open candidates in their week, with the same-employer warning and unknown employers', () => {
		const s = setup();
		s.logged('2026-10-13', 'Corvid Labs');
		s.candidate();
		const week = auditWeeks(s.db, NOW).find((w) => w.start === '2026-10-12');
		expect(week?.candidates).toEqual([
			expect.objectContaining({
				employer: 'Corvid Labs',
				subject: 'Thank you for applying to Corvid Labs',
				knownCompany: false,
				sameEmployerThisWeek: true,
			}),
		]);
	});

	it('a candidate duplicating a logged row is not offered, and reading the weeks writes nothing', () => {
		const s = setup();
		s.logged('2026-10-15', 'corvid labs');
		const c = s.candidate();
		const week = auditWeeks(s.db, NOW).find((w) => w.start === '2026-10-12');
		expect(week?.candidates).toEqual([]);
		// GET /weeks is a read: the duplicate is marked when it is added or scanned, not here.
		expect(
			s.db.select().from(auditCandidate).where(eq(auditCandidate.id, c.id)).get(),
		).toMatchObject({ state: 'open', duplicateOf: null });
	});

	it('says which candidates Add all will add and the latest date each may take', () => {
		const s = setup();
		s.db.insert(company).values({ name: 'Corvid Labs' }).run();
		s.candidate({
			date: '2026-11-09',
			weekStart: '2026-11-09',
			gmailId: 'today-iv',
			kind: 'interview',
		});
		s.candidate({
			date: '2026-11-09',
			weekStart: '2026-11-09',
			gmailId: 'today-sent',
			kind: 'sent',
		});
		const week = auditWeeks(s.db, NOW).at(-1);
		expect(week?.candidates.map((c) => [c.gmailId, c.addable, c.maxDate])).toEqual([
			['today-iv', false, '2026-11-08'],
			['today-sent', true, '2026-11-09'],
		]);
		expect(addAll(s.deps, '2026-11-09')).toMatchObject({ added: 1 });
	});

	it('a duplicate whose row was dismissed is offered again, or points at another repeat (final review 4)', () => {
		const s = setup();
		const lost = s.candidate({ state: 'duplicate', duplicateOf: null });
		const week = () => auditWeeks(s.db, NOW).find((w) => w.start === '2026-10-12');
		expect(week()?.candidates.map((c) => c.id)).toEqual([lost.id]);
		const get = (id: number) =>
			s.db.select().from(auditCandidate).where(eq(auditCandidate.id, id)).get();
		// Offered again, and Add to log takes it (it is checked again then).
		expect(addCandidate(s.deps, lost.id, {})).toMatchObject({ ok: true });
		expect(get(lost.id)).toMatchObject({ state: 'added' });

		const other = s.candidate({ state: 'duplicate', duplicateOf: null, gmailId: 'g-other' });
		// The row just added repeats it (same employer and day).
		expect(week()?.candidates).toEqual([]);
		expect(addCandidate(s.deps, other.id, {})).toEqual({ ok: false, error: 'conflict' });
		expect(get(other.id)?.state).toBe('duplicate');
		expect(get(other.id)?.duplicateOf).not.toBeNull();
	});

	it('Add to log with createJob for an unknown employer makes a company, a job and a logged row with proof', () => {
		const s = setup();
		const c = s.candidate();
		const r = addCandidate(s.deps, c.id, {
			createJob: true,
			contactInfo: 'corvid.example/careers',
		});
		expect(r.ok).toBe(true);
		const co = s.db.select().from(company).where(eq(company.name, 'Corvid Labs')).get();
		expect(co).toBeDefined();
		const j = s.db
			.select()
			.from(job)
			.where(eq(job.companyId, co?.id ?? 0))
			.get();
		expect(j?.title).toBe('Platform Engineer');
		const st = s.db
			.select()
			.from(status)
			.where(eq(status.id, j?.statusId ?? 0))
			.get();
		expect(st?.role).toBe('applied');
		const row = s.db.select().from(dolActivity).get();
		expect(row).toMatchObject({
			state: 'logged',
			origin: 'email',
			sourceMessageId: c.gmailId,
			date: '2026-10-15',
			employer: 'Corvid Labs',
			position: 'Platform Engineer',
			method: 'Web site',
			contactInfo: 'corvid.example/careers',
			jobId: j?.id,
		});
		const proof = s.db.select().from(attachment).get();
		expect(proof).toMatchObject({ dolActivityId: row?.id, mime: 'text/plain' });
		const text = readFileSync(join(s.dir, proof?.storedName ?? ''), 'utf8');
		expect(text).toContain('Subject: Thank you for applying to Corvid Labs');
		expect(text).toContain('We received your application for Platform Engineer.');
		expect(proof?.size).toBe(Buffer.byteLength(text));
		expect(
			s.db
				.select()
				.from(auditLog)
				.all()
				.map((a) => a.action),
		).toContain('audit.add');
		expect(s.db.select().from(auditCandidate).get()).toMatchObject({
			state: 'added',
			dolActivityId: row?.id,
			jobId: j?.id,
		});
		// Added once only.
		expect(addCandidate(s.deps, c.id, {})).toEqual({ ok: false, error: 'conflict' });
	});

	it('an interview for a known company sets the job when adding, without a new job', () => {
		const s = setup();
		const j = createJob(s.db, { company: 'Acme', title: 'Staff Engineer' }, NOW);
		const c = s.candidate({
			kind: 'interview',
			employer: 'acme',
			position: 'Staff Engineer',
			method: 'Other',
		});
		expect(addCandidate(s.deps, c.id, { createJob: true }).ok).toBe(true);
		expect(s.db.select().from(job).all()).toHaveLength(1);
		expect(s.db.select().from(dolActivity).get()).toMatchObject({
			jobId: j.id,
			result: 'Interview',
		});
	});

	it('each candidate is added under its WS 5 section: confirmation, interview, sent email', () => {
		const s = setup();
		for (const [kind, employer] of [
			['confirmation', 'Corvid Labs'],
			['interview', 'Acme'],
			['sent', 'Globex'],
		] as const)
			expect(addCandidate(s.deps, s.candidate({ kind, employer, method: 'Other' }).id, {})).toEqual(
				expect.objectContaining({ ok: true }),
			);
		expect(
			s.db
				.select()
				.from(dolActivity)
				.all()
				.map((r) => [r.section, r.result]),
		).toEqual([
			['application', 'Waiting for response'],
			['interview', 'Interview'],
			['other', ''],
		]);
	});

	it('a new employer added as an interview gets an Interviewing job', () => {
		const s = setup();
		const c = s.candidate({ kind: 'interview', method: 'Other' });
		addCandidate(s.deps, c.id, { createJob: true });
		const j = s.db.select().from(job).get();
		expect(
			s.db
				.select()
				.from(status)
				.where(eq(status.id, j?.statusId ?? 0))
				.get()?.role,
		).toBe('interviewing');
	});

	it('without createJob nothing but the DOL row and its proof is created', () => {
		const s = setup();
		const c = s.candidate();
		expect(addCandidate(s.deps, c.id, {}).ok).toBe(true);
		expect(s.db.select().from(company).all()).toHaveLength(0);
		expect(s.db.select().from(dolActivity).get()?.jobId).toBeNull();
	});

	it('refuses a duplicate at add time', () => {
		const s = setup();
		const c = s.candidate();
		s.logged('2026-10-15', 'Corvid Labs');
		expect(addCandidate(s.deps, c.id, {})).toEqual({ ok: false, error: 'conflict' });
		expect(s.db.select().from(dolActivity).all()).toHaveLength(1);
	});

	it('Add all touches only the one week', () => {
		const s = setup();
		createJob(s.db, { company: 'Acme', title: 'Platform Engineer' }, NOW);
		createJob(s.db, { company: 'Initech', title: 'Platform Engineer' }, NOW);
		createJob(s.db, { company: 'Globex', title: 'Platform Engineer' }, NOW);
		const a = s.candidate({ employer: 'Acme' });
		const b = s.candidate({ employer: 'initech', date: '2026-10-16' });
		const other = s.candidate({ employer: 'Globex', date: '2026-10-20', weekStart: '2026-10-19' });
		expect(addAll(s.deps, '2026-10-12')).toEqual({ added: 2, skipped: 0, review: 0 });
		const states = new Map(
			s.db
				.select()
				.from(auditCandidate)
				.all()
				.map((c) => [c.id, c.state]),
		);
		expect(states.get(a.id)).toBe('added');
		expect(states.get(b.id)).toBe('added');
		expect(states.get(other.id)).toBe('open');
		expect(s.db.select().from(dolActivity).all()).toHaveLength(2);
	});

	it('Add all leaves unknown employers open for review and creates no company or job', () => {
		const s = setup();
		createJob(s.db, { company: 'Acme', title: 'Platform Engineer' }, NOW);
		const known = s.candidate({ employer: 'Acme' });
		const unknown = s.candidate({ employer: 'Corvid Labs', date: '2026-10-16' });
		expect(addAll(s.deps, '2026-10-12')).toEqual({ added: 1, skipped: 0, review: 1 });
		const state = (id: number) =>
			s.db.select().from(auditCandidate).where(eq(auditCandidate.id, id)).get()?.state;
		expect(state(known.id)).toBe('added');
		expect(state(unknown.id)).toBe('open');
		expect(
			s.db
				.select()
				.from(company)
				.all()
				.map((c) => c.name),
		).toEqual(['Acme']);
		expect(s.db.select().from(job).all()).toHaveLength(1);
	});

	it('Add to log uses the date they checked, and refuses a future date or one before the audit', () => {
		const s = setup();
		const c = s.candidate();
		expect(addCandidate(s.deps, c.id, { date: '2026-11-10' })).toEqual({
			ok: false,
			error: 'bad_request',
		});
		expect(addCandidate(s.deps, c.id, { date: '2026-08-30' })).toEqual({
			ok: false,
			error: 'bad_request',
		});
		expect(addCandidate(s.deps, c.id, { date: '2026-10-14' }).ok).toBe(true);
		expect(s.db.select().from(dolActivity).get()?.date).toBe('2026-10-14');
		expect(s.db.select().from(auditCandidate).get()).toMatchObject({
			date: '2026-10-14',
			state: 'added',
		});
	});

	it('an interview cannot be logged for today', () => {
		const s = setup();
		const c = s.candidate({ kind: 'interview', method: 'Other' });
		expect(addCandidate(s.deps, c.id, { date: '2026-11-09' })).toEqual({
			ok: false,
			error: 'bad_request',
		});
		expect(addCandidate(s.deps, c.id, { date: '2026-11-08' }).ok).toBe(true);
	});

	it('Not an activity dismisses it for good', () => {
		const s = setup();
		const c = s.candidate();
		expect(dismissCandidate(s.db, c.id)).toBe('ok');
		expect(auditWeeks(s.db, NOW).flatMap((w) => w.candidates)).toEqual([]);
		expect(addCandidate(s.deps, c.id, {})).toEqual({ ok: false, error: 'conflict' });
		expect(s.db.select().from(dolActivity).all()).toHaveLength(0);
	});
});
