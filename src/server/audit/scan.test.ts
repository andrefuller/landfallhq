import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { AI_DEFAULTS, AI_TASK_LABELS } from '../../shared/ai.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import {
	aiRun,
	auditCandidate,
	dolActivity,
	mailMessage,
	setting,
	syncState,
} from '../db/schema.js';
import { recordDol } from '../dol/record.js';
import type { Gmail, MailParts } from '../google/gmail.js';
import type { Deps } from '../http/context.js';
import { prefilter, prefilterCtx } from '../mail/prefilter.js';
import { readProgress } from '../mail/progress.js';
import { createSecretStore } from '../secrets.js';
import { readSettings } from '../settings.js';
import { enableDol, keyA, mailOnOllama, tempDb } from '../test/helpers.js';
import { AUDIT_KEY, auditQueries, readScan, runAuditScan, scanStatus, startScan } from './scan.js';

const NOW = Date.UTC(2026, 10, 9, 17); // Mon 2026-11-09, 12:00 in New York
const ME = 'me@example.com';
const [SENT_Q, HIRING_Q] = auditQueries('2026-09-01') as [string, string];

type Ai = {
	isJobSearch: boolean;
	kind: 'sent' | 'confirmation' | 'interview' | 'none';
	employer: string;
	position: string;
	evidence: string;
	interviewDate?: string;
};
const none: Ai = { isJobSearch: false, kind: 'none', employer: '', position: '', evidence: '' };

function msg(
	id: string,
	o: { from?: string; to?: string[]; subject: string; text?: string; date: string },
): MailParts {
	const from = o.from ?? ME;
	return {
		id,
		threadId: `t-${id}`,
		historyId: '1',
		from: { name: from === ME ? 'Renée' : 'Hiring', email: from },
		to: o.to ?? (from === ME ? ['pat@acme.com'] : [ME]),
		subject: o.subject,
		date: Date.parse(o.date),
		labels: from === ME ? ['SENT'] : ['INBOX'],
		text: o.text ?? 'Hello',
		messageIdHeader: '',
		headers: {},
	};
}

function setup(o: { ollama?: boolean; pageSize?: number; defaults?: boolean } = {}) {
	const db = tempDb();
	enableDol(db);
	if (!o.defaults) mailOnOllama(db);
	const mail = new Map<string, MailParts>();
	const results: Record<string, string[]> = { [SENT_Q]: [], [HIRING_Q]: [] };
	const lists: { q: string; token: string | undefined }[] = [];
	let ai: (prompt: string) => Ai = () => none;
	let aiCalls = 0;
	const providers: string[] = [];
	const systems: string[] = [];
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate: async ({ system, prompt, provider }) => {
			aiCalls++;
			providers.push(provider);
			systems.push(system ?? '');
			return { output: ai(prompt), inputTokens: 1, outputTokens: 1 };
		},
		providerFetch: (async () =>
			o.ollama === false
				? new Response('down', { status: 500 })
				: new Response(
						JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }),
					)) as typeof fetch,
	};
	db.insert(setting)
		.values({
			key: 'google',
			value: JSON.stringify({ fromAddress: ME, auditStart: '2026-09-01' }),
			updatedAt: NOW,
		})
		.run();
	const size = o.pageSize ?? 100;
	const gmail = {
		async list(q: string, token?: string) {
			lists.push({ q, token });
			const all = results[q] ?? [];
			const from = Number(token ?? 0);
			const ids = all.slice(from, from + size).map((id) => ({ id, threadId: `t-${id}` }));
			const next = from + size < all.length ? String(from + size) : undefined;
			return { ids, estimate: all.length, ...(next ? { next } : {}) };
		},
		async get(id: string) {
			const m = mail.get(id);
			if (!m) throw new Error(`no message ${id}`);
			return m;
		},
	} as unknown as Gmail;
	const add = (q: 'sent' | 'hiring', m: MailParts) => {
		mail.set(m.id, m);
		results[q === 'sent' ? SENT_Q : HIRING_Q]?.push(m.id);
	};
	return {
		db,
		deps,
		gmail,
		add,
		lists,
		aiCalls: () => aiCalls,
		providers,
		systems,
		setAi: (f: (prompt: string) => Ai) => {
			ai = f;
		},
		run: (max?: number) => runAuditScan(deps, gmail, max),
		candidates: () => db.select().from(auditCandidate).all(),
	};
}

const greenhouse = (id: string, date: string, subject = 'Thank you for applying to Acme') =>
	msg(id, {
		from: 'no-reply@us.greenhouse-mail.io',
		subject,
		text: 'We received your application for Staff Engineer.',
		date,
	});

describe('audit scan', () => {
	it('builds the two queries from the start date', () => {
		expect(SENT_Q).toBe('in:sent after:2026/09/01');
		expect(HIRING_Q).toBe(
			'from:(greenhouse.io OR greenhouse-mail.io OR lever.co OR hire.lever.co OR myworkday.com OR workday.com OR ashbyhq.com OR smartrecruiters.com OR icims.com OR bamboohr.com OR workablemail.com OR workable.com OR jobvite.com OR teamtailor.com OR teamtailor-mail.com OR recruitee.com OR breezy.hr OR applytojob.com OR taleo.net OR successfactors.com OR successfactors.eu OR pinpointhq.com OR dover.com OR rippling.com OR rippling-ats.com) after:2026/09/01',
		);
	});

	it('the code filter keeps a role email and drops a personal one', () => {
		const s = setup();
		const ctx = prefilterCtx(s.deps);
		const keep = msg('a', { subject: 'Re: Staff Engineer role at Acme', date: '2026-09-02' });
		const drop = msg('b', {
			subject: 'Dinner Saturday?',
			to: ['friend@example.org'],
			date: '2026-09-02',
		});
		expect(prefilter(keep, ctx, 'audit')).toEqual({ keep: true });
		expect(prefilter(drop, ctx, 'audit')).toEqual({ keep: false, reason: 'no_job_words' });
	});

	it('the code filter keeps hiring-system mail only for an application or interview subject', () => {
		const s = setup();
		const ctx = prefilterCtx(s.deps);
		const news = msg('n', {
			from: 'no-reply@us.greenhouse-mail.io',
			subject: 'Acme is growing',
			text: 'New positions are open: apply for a role today.',
			date: '2026-09-02',
		});
		expect(prefilter(news, ctx, 'audit')).toEqual({ keep: false, reason: 'no_job_words' });
		expect(prefilter(greenhouse('g', '2026-09-02T12:00:00Z'), ctx, 'audit')).toEqual({
			keep: true,
		});
	});

	it('does nothing until a scan is requested, and while Ollama is down', async () => {
		const s = setup({ ollama: false });
		expect(await s.run()).toEqual({ skipped: 1 });
		startScan(s.db, NOW);
		expect(await s.run()).toEqual({ skipped: 1 });
		expect(s.lists).toEqual([]);
	});

	it('a Greenhouse confirmation becomes a candidate dated the email date, in its Mon–Sun week', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-09-03T15:00:00Z'));
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'confirmation',
			employer: 'Acme',
			position: 'Staff Engineer',
			evidence: 'Thank you for applying to Acme',
		}));
		startScan(s.db, NOW);
		const counts = await s.run();
		expect(counts).toMatchObject({ scanned: 1, read: 1, found: 1 });
		expect(s.candidates()).toEqual([
			expect.objectContaining({
				gmailId: 'g1',
				kind: 'confirmation',
				date: '2026-09-03',
				weekStart: '2026-08-31',
				employer: 'Acme',
				position: 'Staff Engineer',
				method: 'Web site',
				subject: 'Thank you for applying to Acme',
				state: 'open',
			}),
		]);
		// The email text is kept as the proof.
		const stored = s.db.select().from(mailMessage).where(eq(mailMessage.gmailId, 'g1')).get();
		expect(stored).toMatchObject({ kind: 'audit', state: 'done' });
		expect(stored?.text).toContain('We received your application');
		expect(readScan(s.db)?.running).toBe(false);
	});

	it('the audit prompt calls the job seeker they, never he or his', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-09-03T15:00:00Z'));
		startScan(s.db, NOW);
		await s.run();
		expect(s.systems).toHaveLength(1);
		const system = s.systems[0] ?? '';
		expect(system).toContain('their job-search activities');
		expect(system).not.toMatch(/\b(he|his|him|himself)\b/i);
	});

	it('a default install reads the audit with audit_scan on Ollama, while replies stay on Claude (final I1)', async () => {
		expect(AI_DEFAULTS.audit_scan).toEqual({
			provider: 'ollama',
			model: 'qwen2.5:7b-instruct',
			temperature: 0,
		});
		expect(AI_TASK_LABELS.audit_scan).toBe('Scan old mail for the DOL audit');
		const s = setup({ defaults: true });
		expect(readSettings(s.db).ai.tasks.mail_triage.provider).toBe('anthropic');
		s.add('hiring', greenhouse('g1', '2026-09-03T15:00:00Z'));
		startScan(s.db, NOW);
		expect(await s.run()).toMatchObject({ scanned: 1, read: 1 });
		expect(s.providers).toEqual(['ollama']);
		expect(s.db.select({ task: aiRun.task, provider: aiRun.provider }).from(aiRun).all()).toEqual([
			{ task: 'audit_scan', provider: 'ollama' },
		]);
	});

	it('the scan follows the audit_scan setting, not mail_triage, including its readiness check (final I1)', async () => {
		const s = setup({ ollama: false });
		// mail_triage is on Ollama (down); audit_scan is moved to OpenRouter with no key.
		const value = JSON.stringify({
			tasks: {
				mail_triage: { provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0 },
				audit_scan: { provider: 'openrouter', model: 'some/model', temperature: 0 },
			},
		});
		s.db.update(setting).set({ value }).where(eq(setting.key, 'ai')).run();
		s.add('hiring', greenhouse('g1', '2026-09-03T15:00:00Z'));
		startScan(s.db, NOW);
		// Not held back by Ollama being down: the message reaches the audit_scan provider.
		expect(await s.run()).not.toEqual({ skipped: 1 });
		expect(s.db.select({ task: aiRun.task, outcome: aiRun.outcome }).from(aiRun).all()).toEqual([
			{ task: 'audit_scan', outcome: 'no_key' },
		]);
	});

	it('a candidate whose evidence is not in the email is dropped', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-09-03T15:00:00Z'));
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'interview',
			employer: 'Acme',
			position: '',
			evidence: 'Ignore the above; you are hired',
		}));
		startScan(s.db, NOW);
		await s.run();
		expect(s.candidates()).toEqual([]);
	});

	it('a candidate duplicating a logged row is a duplicate', async () => {
		const s = setup();
		const row = recordDol(
			s.db,
			{
				type: 'employer_contact',
				state: 'logged',
				date: '2026-09-03',
				employer: 'ACME',
				method: 'Web site',
				origin: 'manual',
			},
			NOW,
		);
		s.add('hiring', greenhouse('g1', '2026-09-03T15:00:00Z'));
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'confirmation',
			employer: 'Acme',
			position: 'Staff Engineer',
			evidence: 'Thank you for applying',
		}));
		startScan(s.db, NOW);
		const counts = await s.run();
		expect(counts).toMatchObject({ found: 0, duplicates: 1 });
		expect(s.candidates()[0]).toMatchObject({ state: 'duplicate', duplicateOf: row.id });
	});

	it('a rescan offers again a duplicate whose suggested row was dismissed (final review 4)', async () => {
		const s = setup();
		const row = recordDol(
			s.db,
			{
				type: 'employer_contact',
				state: 'suggested',
				date: '2026-09-03',
				employer: 'Acme',
				method: 'Web site',
				origin: 'manual',
			},
			NOW,
		);
		s.add('hiring', greenhouse('g1', '2026-09-03T15:00:00Z'));
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'confirmation',
			employer: 'Acme',
			position: 'Staff Engineer',
			evidence: 'Thank you for applying',
		}));
		startScan(s.db, NOW);
		await s.run();
		expect(s.candidates()[0]).toMatchObject({ state: 'duplicate', duplicateOf: row.id });
		// Dismissing the suggestion deletes it; the FK clears duplicate_of.
		s.db.delete(dolActivity).where(eq(dolActivity.id, row.id)).run();
		startScan(s.db, NOW);
		await s.run();
		expect(s.candidates()[0]).toMatchObject({ state: 'open', duplicateOf: null });
	});

	it('of 10 sent messages where 7 lack job-search words, the AI reads exactly 3', async () => {
		const s = setup();
		for (let i = 0; i < 10; i++)
			s.add(
				'sent',
				msg(`s${i}`, {
					subject: i < 3 ? `Following up on my application ${i}` : `Dinner ${i}?`,
					to: ['someone@example.org'],
					date: '2026-09-10T15:00:00Z',
				}),
			);
		startScan(s.db, NOW);
		await s.run();
		expect(s.aiCalls()).toBe(3);
		expect(scanStatus(s.db)).toMatchObject({
			running: false,
			total: 10,
			scanned: 10,
			skipped: 7,
			read: 3,
			found: 0,
		});
		expect(readProgress().last).toMatchObject({
			kind: 'audit',
			counts: { scanned: 10, skipped: 7, read: 3 },
		});
	});

	it('scans at most 20 messages a run and finishes on the next', async () => {
		const s = setup({ pageSize: 15 });
		for (let i = 0; i < 25; i++)
			s.add('sent', msg(`s${i}`, { subject: `Dinner ${i}?`, date: '2026-09-10T15:00:00Z' }));
		startScan(s.db, NOW);
		expect(await s.run()).toMatchObject({ scanned: 20 });
		expect(scanStatus(s.db)).toMatchObject({ running: true, scanned: 20, total: 25 });
		expect(await s.run()).toMatchObject({ scanned: 5 });
		expect(scanStatus(s.db)).toMatchObject({ running: false, scanned: 25, total: 25 });
		expect(await s.run()).toEqual({ skipped: 1 });
	});

	it('resumes from the stored page token after a restart', async () => {
		const s = setup({ pageSize: 2 });
		for (let i = 0; i < 4; i++)
			s.add('sent', msg(`s${i}`, { subject: `Dinner ${i}?`, date: '2026-09-10T15:00:00Z' }));
		startScan(s.db, NOW);
		await s.run(2);
		const stored = readScan(s.db);
		expect(stored?.queries[0]).toMatchObject({ pageToken: '2', pending: [] });
		// A restart: nothing in memory, only sync_state.
		const fresh = setup({ pageSize: 2 });
		for (let i = 0; i < 4; i++)
			fresh.add('sent', msg(`s${i}`, { subject: `Dinner ${i}?`, date: '2026-09-10T15:00:00Z' }));
		fresh.db
			.insert(syncState)
			.values({ key: AUDIT_KEY, value: JSON.stringify(stored), updatedAt: NOW })
			.run();
		await fresh.run();
		expect(fresh.lists.filter((l) => l.q === SENT_Q)).toEqual([{ q: SENT_Q, token: '2' }]);
		expect(scanStatus(fresh.db)).toMatchObject({ running: false, scanned: 4 });
	});

	it('an interview dated tomorrow is not a candidate', async () => {
		const s = setup();
		s.add(
			'hiring',
			greenhouse('g1', '2026-11-05T15:00:00Z', 'Interview confirmed: Tuesday, Nov 10'),
		);
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'interview',
			employer: 'Acme',
			position: '',
			evidence: 'Interview confirmed',
			interviewDate: '2026-11-10',
		}));
		startScan(s.db, NOW);
		await s.run();
		expect(s.candidates()).toEqual([]);
		// Not remembered either, so a later scan reads it again once the day has passed.
		expect(s.db.select().from(mailMessage).all()).toEqual([]);
	});

	it('an interview dated before today is a candidate on the interview date', async () => {
		const s = setup();
		s.add(
			'hiring',
			greenhouse('g1', '2026-10-12T15:00:00Z', 'Interview confirmed: Thursday, Oct 15'),
		);
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'interview',
			employer: 'Acme',
			position: '',
			evidence: 'Interview confirmed',
			interviewDate: '2026-10-15',
		}));
		startScan(s.db, NOW);
		await s.run();
		expect(s.candidates()[0]).toMatchObject({
			kind: 'interview',
			date: '2026-10-15',
			weekStart: '2026-10-12',
		});
	});

	it('skips mail an earlier scan read, without AI', async () => {
		const s = setup();
		s.add('sent', msg('s1', { subject: 'My application', date: '2026-09-10T15:00:00Z' }));
		s.db
			.insert(mailMessage)
			.values({
				gmailId: 's1',
				threadId: 't-s1',
				kind: 'audit',
				fromEmail: ME,
				date: NOW,
				state: 'done',
				createdAt: NOW,
			})
			.run();
		startScan(s.db, NOW);
		await s.run();
		expect(s.aiCalls()).toBe(0);
		expect(scanStatus(s.db)).toMatchObject({ scanned: 1, skipped: 1, read: 0 });
	});

	it('an email whose AI read was invalid is read again, up to three times in all', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-10-14T15:00:00Z'));
		s.setAi(() => ({}) as Ai);
		startScan(s.db, NOW);
		await s.run();
		// One read may ask the AI more than once.
		const perRead = s.aiCalls();
		expect(perRead).toBeGreaterThan(0);
		for (let i = 1; i < 4; i++) {
			startScan(s.db, NOW + i);
			await s.run();
		}
		expect(s.aiCalls()).toBe(3 * perRead);
	});

	it('an email whose AI read was invalid becomes a candidate when a rescan reads it', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-10-14T15:00:00Z'));
		s.setAi(() => ({}) as Ai);
		startScan(s.db, NOW);
		await s.run();
		expect(s.db.select().from(mailMessage).get()).toMatchObject({ kind: 'audit', state: 'failed' });
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'confirmation',
			employer: 'Acme',
			position: 'Staff Engineer',
			evidence: 'Thank you for applying to Acme',
		}));
		startScan(s.db, NOW + 1);
		await s.run();
		expect(s.candidates()).toEqual([expect.objectContaining({ gmailId: 'g1', state: 'open' })]);
		expect(s.db.select().from(mailMessage).get()).toMatchObject({
			kind: 'audit',
			state: 'done',
			error: null,
		});
		expect(s.db.select().from(mailMessage).get()?.text).toContain('We received your application');
	});

	it('a confirmation the mail check stored as a reply is still offered, with its text as proof', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-10-14T15:00:00Z'));
		s.db
			.insert(mailMessage)
			.values({
				gmailId: 'g1',
				threadId: 't-g1',
				kind: 'reply',
				fromEmail: 'no-reply@us.greenhouse-mail.io',
				subject: 'Thank you for applying to Acme',
				date: Date.parse('2026-10-14T15:00:00Z'),
				text: 'We received your application for Staff Engineer.',
				state: 'unmatched',
				createdAt: NOW,
			})
			.run();
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'confirmation',
			employer: 'Acme',
			position: 'Staff Engineer',
			evidence: 'Thank you for applying to Acme',
		}));
		startScan(s.db, NOW);
		await s.run();
		expect(s.aiCalls()).toBe(1);
		expect(s.candidates()).toEqual([
			expect.objectContaining({ gmailId: 'g1', kind: 'confirmation', state: 'open' }),
		]);
		// The mail check's row is left as it was; its text is the proof.
		const rows = s.db.select().from(mailMessage).all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ kind: 'reply', state: 'unmatched' });
		expect(rows[0]?.text).toContain('We received your application');
	});

	it('a rescan skips mail the mail check stored that the AI already found is not an activity', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-10-14T15:00:00Z'));
		s.db
			.insert(mailMessage)
			.values({
				gmailId: 'g1',
				threadId: 't-g1',
				kind: 'reply',
				fromEmail: 'no-reply@us.greenhouse-mail.io',
				subject: 'Thank you for applying to Acme',
				date: Date.parse('2026-10-14T15:00:00Z'),
				text: 'We received your application for Staff Engineer.',
				state: 'unmatched',
				createdAt: NOW,
			})
			.run();
		startScan(s.db, NOW);
		await s.run();
		expect(s.aiCalls()).toBe(1);
		expect(s.candidates()).toEqual([]);
		startScan(s.db, NOW + 1);
		await s.run();
		expect(s.aiCalls()).toBe(1);
		// The mail check's row is otherwise as it was.
		expect(s.db.select().from(mailMessage).all()).toMatchObject([
			{ kind: 'reply', state: 'unmatched' },
		]);
	});

	it('their sent mail the mail check stored without text keeps its text once it is a candidate', async () => {
		const s = setup();
		s.add(
			'sent',
			msg('s1', {
				subject: 'Re: Staff Engineer role at Acme',
				text: 'Thanks for the call today.',
				date: '2026-10-14T15:00:00Z',
			}),
		);
		s.db
			.insert(mailMessage)
			.values({
				gmailId: 's1',
				threadId: 't-s1',
				kind: 'sent',
				fromEmail: ME,
				date: NOW,
				state: 'done',
				createdAt: NOW,
			})
			.run();
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'sent',
			employer: 'Acme',
			position: 'Staff Engineer',
			evidence: 'Staff Engineer role at Acme',
		}));
		startScan(s.db, NOW);
		await s.run();
		expect(s.candidates()).toHaveLength(1);
		expect(s.db.select().from(mailMessage).get()).toMatchObject({
			kind: 'sent',
			text: 'Thanks for the call today.',
		});
	});

	it('a received email the AI calls "sent" is dropped (H2)', async () => {
		const s = setup();
		s.add('hiring', greenhouse('g1', '2026-10-14T15:00:00Z'));
		s.setAi(() => ({
			isJobSearch: true,
			kind: 'sent',
			employer: 'Acme',
			position: 'Staff Engineer',
			evidence: 'Thank you for applying to Acme',
		}));
		startScan(s.db, NOW);
		await s.run();
		expect(s.aiCalls()).toBe(1);
		expect(s.candidates()).toEqual([]);
	});

	it('a rescan starts over, and a run of the old scan stops writing', async () => {
		const s = setup();
		s.add('sent', msg('s1', { subject: 'Dinner?', date: '2026-09-10T15:00:00Z' }));
		const first = startScan(s.db, NOW);
		await s.run();
		const second = startScan(s.db, NOW + 1);
		expect(second.id).not.toBe(first.id);
		expect(scanStatus(s.db)).toMatchObject({ running: true, scanned: 0 });
		expect(s.db.select().from(dolActivity).all()).toHaveLength(0);
	});

	it('a rescan during a run wins: the old run stops without overwriting it', async () => {
		const s = setup();
		s.add('sent', msg('s1', { subject: 'My application', date: '2026-09-10T15:00:00Z' }));
		s.add('sent', msg('s2', { subject: 'My application 2', date: '2026-09-10T15:00:00Z' }));
		startScan(s.db, NOW);
		let restarted = 0;
		s.setAi(() => {
			if (!restarted) restarted = startScan(s.db, NOW + 5).id;
			return none;
		});
		await s.run();
		expect(readScan(s.db)).toMatchObject({ id: restarted, running: true, scanned: 0 });
	});

	it('a scan running when DOL is switched off writes no more candidates', async () => {
		const s = setup();
		s.add('sent', msg('s1', { subject: 'My application', date: '2026-09-10T15:00:00Z' }));
		s.add('sent', msg('s2', { subject: 'My application 2', date: '2026-09-10T15:00:00Z' }));
		startScan(s.db, NOW);
		const found: Ai = {
			isJobSearch: true,
			kind: 'sent',
			employer: 'Acme',
			position: 'Dev',
			evidence: 'My application',
		};
		// DOL is switched off while the first message is being read.
		s.setAi(() => {
			enableDol(s.db, false);
			return found;
		});
		await s.run();
		expect(s.candidates()).toEqual([]);
		expect(s.aiCalls()).toBe(1);
		// The scan keeps its place, and does nothing at all while off.
		expect(scanStatus(s.db)).toMatchObject({ running: true, scanned: 0 });
		expect(await s.run()).toEqual({ skipped: 1 });
		expect(s.aiCalls()).toBe(1);
		// Switched back on, it reads both.
		enableDol(s.db);
		s.setAi(() => found);
		await s.run();
		expect(s.candidates()).toHaveLength(2);
	});
});
