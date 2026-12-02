import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { CoverLetter } from '../../shared/cover.js';
import { formatDollars, offerMoney } from '../../shared/offers.js';
import type { TailoredResume } from '../../shared/resume.js';
import { analyticsFor } from '../analytics/index.js';
import {
	company,
	contact,
	dolActivity,
	interaction,
	interview,
	interviewBrief,
	job,
	jobContact,
	mailMessage,
	offer,
	profileFact,
	status,
	tailoredDocVersion,
	task,
} from '../db/schema.js';
import { listJobs, setStatus } from '../jobs/repo.js';
import { listOfferItems } from '../offers/repo.js';
import { weekView } from '../routes/dol.js';
import { readSettings, writeSettingKey } from '../settings.js';
import { saveVersion } from '../tailor/versions.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { appVersion } from '../version.js';
import { appLine, systemPrompt } from './answer.js';
import { dayLabel, lengthLabel, timeLabel } from './format.js';
import { searchGuides, splitGuide } from './guides.js';
import { createLookups } from './lookups.js';

// Noon on Wed 2026-11-18 in New York (the default DOL time zone).
const NOW = Date.UTC(2026, 10, 18, 17, 0);
const DAY = 86_400_000;
const DIRT = 'Reach me at y@mark.example or (646) 555-0100, see https://mark.example/z';

type Db = ReturnType<typeof tempDb>;
const roleId = (db: Db, role: string) =>
	db.select().from(status).where(eq(status.role, role)).get()?.id ?? -1;

function addJob(
	db: Db,
	name: string,
	title: string,
	opts: { role?: string; daysAgo?: number; notes?: string; description?: string } = {},
) {
	const companyId = db.insert(company).values({ name }).returning().get().id;
	const at = NOW - (opts.daysAgo ?? 0) * DAY;
	return db
		.insert(job)
		.values({
			companyId,
			title,
			statusId: roleId(db, opts.role ?? 'applied'),
			notes: opts.notes ?? null,
			description: opts.description ?? null,
			source: 'LinkedIn',
			createdAt: at,
			updatedAt: at,
			lastActivityAt: at,
		})
		.returning()
		.get().id;
}

/** Two offers and a baseline, plus a round, tasks and DOL rows, with dirt in every free-text field. */
function seed(db: Db) {
	const northwind = addJob(db, 'Northwind Labs', 'Staff Engineer', {
		role: 'interviewing',
		daysAgo: 20,
		notes: DIRT,
		description: `About the role. ${DIRT}`,
	});
	const copperleaf = addJob(db, 'Copperleaf', 'Principal Engineer', { role: 'offer', daysAgo: 3 });
	const quiet = addJob(db, 'Quietco', 'Engineer', { daysAgo: 15 });
	const person = db
		.insert(contact)
		.values({
			name: 'Ada Park',
			title: 'Recruiter',
			email: 'x@mark.example',
			phone: '+1 212 555 0199',
			notes: DIRT,
			createdAt: NOW,
		})
		.returning()
		.get().id;
	db.insert(jobContact).values({ jobId: northwind, contactId: person, role: 'recruiter' }).run();
	db.insert(mailMessage)
		.values({
			gmailId: 'g-1',
			threadId: 't-1',
			kind: 'reply',
			fromEmail: 'x@mark.example',
			subject: 'MARK-SUBJ hello',
			text: 'MARK-BODY the body',
			jobId: northwind,
			contactId: person,
			state: 'done',
			date: NOW,
			createdAt: NOW,
		})
		.run();
	const round = db
		.insert(interview)
		.values({
			jobId: northwind,
			round: 3,
			kind: 'technical',
			startsAt: '2026-11-19T18:00:00.000Z',
			durationMin: 180,
			location: `https://meet.google.com/abc-defg-hij ${DIRT}`,
			people: `Ada Park, ${DIRT}`,
			askedFor: DIRT,
			createdAt: NOW,
		})
		.returning()
		.get().id;
	const briefed = db
		.insert(interview)
		.values({
			jobId: copperleaf,
			round: 1,
			kind: 'onsite',
			startsAt: '2026-11-10T15:00:00.000Z',
			durationMin: 90,
			location: '1 Main St, mark.example/office',
			createdAt: NOW,
		})
		.returning()
		.get().id;
	db.insert(interviewBrief)
		.values({
			interviewId: briefed,
			content: {
				summary: DIRT,
				focus: DIRT,
				claim: null,
				people: [],
				roleNeeds: [DIRT],
				matches: [],
				questions: [{ question: DIRT, story: null, factIds: [] }],
				askThem: [DIRT],
			},
			provider: 'anthropic',
			model: 'm',
			inputHash: 'h',
			createdAt: NOW,
		})
		.run();
	db.insert(task)
		.values([
			{ jobId: northwind, title: `Email ${DIRT}`, dueDate: '2026-11-20', createdAt: NOW },
			{ contactId: person, title: 'Call back', dueDate: '2026-11-25', createdAt: NOW },
			{ jobId: quiet, title: 'Done one', dueDate: '2026-11-01', doneAt: NOW, createdAt: NOW },
		])
		.run();
	const dol = (state: 'logged' | 'suggested', date: string, employer: string) =>
		db
			.insert(dolActivity)
			.values({
				type: 'employer_contact',
				state,
				date,
				employer,
				position: DIRT,
				contactInfo: 'x@mark.example +1 212 555 0199',
				method: 'Email',
				origin: 'manual',
				createdAt: NOW,
				updatedAt: NOW,
			})
			.run();
	dol('logged', '2026-11-16', `Northwind Labs ${DIRT}`);
	dol('suggested', '2026-11-17', 'Copperleaf');
	const offerRow = (jobId: number, base: number, signing: number) =>
		db
			.insert(offer)
			.values({
				kind: 'offer',
				jobId,
				baseSalary: base,
				signingBonus: signing,
				bonusTargetPct: 12.5,
				equityGrant: 101_000,
				vestYears: 4,
				matchPct: 4,
				matchCap: 9_000,
				answerBy: '2026-11-30',
				notes: DIRT,
				workNote: DIRT,
				createdAt: NOW,
				updatedAt: NOW,
			})
			.run();
	offerRow(northwind, 233_333, 10_000);
	offerRow(copperleaf, 240_001, 5_000);
	db.insert(offer)
		.values({
			kind: 'baseline',
			label: 'Current job',
			baseSalary: 180_000,
			notes: DIRT,
			createdAt: NOW,
			updatedAt: NOW,
		})
		.run();
	return { northwind, copperleaf, quiet, round, briefed, person };
}

const run = (db: Db, name: string, input: unknown) => {
	const l = createLookups(db, NOW);
	return { result: l.lookups[name as keyof typeof l.lookups]?.run(input) as never, l };
};

describe('while DOL is off', () => {
	it('offers no dol_week lookup, and the system prompt has no DOL', () => {
		const db = tempDb();
		seed(db);
		expect(Object.keys(createLookups(db, NOW).lookups)).not.toContain('dol_week');
		expect(systemPrompt(db, NOW)).not.toMatch(/DOL/i);
		enableDol(db);
		expect(Object.keys(createLookups(db, NOW).lookups)).toContain('dol_week');
		expect(systemPrompt(db, NOW)).toContain('DOL');
	});
});

describe('the app line', () => {
	it('names the app version and the model answering, and the DOL requirement once tracking is on', () => {
		const db = tempDb();
		seed(db);
		const { ai } = readSettings(db);
		const line = appLine(db);
		expect(line).toContain(`landfallhq ${appVersion().version}`);
		expect(line).toContain(
			`answering with ${ai.tasks.ask.model} (Claude in Settings → AI; sends data to Anthropic).`,
		);
		expect(line).not.toMatch(/DOL/);
		enableDol(db);
		expect(appLine(db)).toContain('with 3 activities required a week');
		expect(systemPrompt(db, NOW)).toContain(appLine(db));
	});
});

describe('search_guides', () => {
	it('finds the guide section for a how-to question, with links as plain text', () => {
		const db = tempDb();
		const { result } = run(db, 'search_guides', { query: 'update a job from a recruiter PDF' });
		const r = result as {
			count: number;
			sections: { guide: string; section: string; text: string }[];
		};
		expect(r.sections[0]?.section).toBe(
			'Pipeline, jobs and contacts · Update a job from a message or PDF',
		);
		expect(r.sections[0]?.text).not.toMatch(/\]\(|<summary>/);
		expect((run(db, 'search_guides', { query: 'the' }).result as { count: number }).count).toBe(0);
	});

	it('splits a guide by heading and collapsed block', () => {
		const md = `[← Docs](../README.md)\n\n# Thing\n\nIntro with a [link](x.md).\n\n## Part\n\nPart text.\n\n<details>\n<summary><b>More</b></summary>\n\nHidden text.\n\n</details>\n`;
		expect(splitGuide('thing', md)).toEqual([
			{ guide: 'Thing', heading: 'Thing', text: 'Intro with a link.' },
			{ guide: 'Thing', heading: 'Thing · Part', text: 'Part text.' },
			{ guide: 'Thing', heading: 'Thing · More', text: 'Hidden text.' },
		]);
		expect(searchGuides('hidden', splitGuide('thing', md)).map((s) => s.heading)).toEqual([
			'Thing · More',
		]);
	});
});

describe('labels', () => {
	it('writes days, times and lengths as an answer says them', () => {
		expect(dayLabel('2026-11-19')).toBe('Thu, Nov 19');
		expect(timeLabel('2026-11-19T18:00:00.000Z', 'America/New_York')).toBe('1:00 PM');
		expect(lengthLabel(30)).toBe('30 minutes');
		expect(lengthLabel(60)).toBe('1 hour');
		expect(lengthLabel(180)).toBe('3 hours');
		expect(lengthLabel(90)).toBe('1 hour 30 minutes');
		expect(lengthLabel(1)).toBe('1 minute');
	});
});

describe('lookups', () => {
	it('list_jobs with minQuiet matches the Pipeline days quiet', () => {
		const db = tempDb();
		seed(db);
		const { result } = run(db, 'list_jobs', { minQuiet: 14 });
		const want = listJobs(db, NOW).filter((j) => j.daysQuiet >= 14);
		const r = result as { count: number; items: { id: number; daysQuiet: number }[] };
		expect(want.length).toBe(2);
		expect(r.count).toBe(want.length);
		expect(r.items.map((i) => [i.id, i.daysQuiet])).toEqual(want.map((j) => [j.id, j.daysQuiet]));
	});

	it('list_jobs filters by status role and open only', () => {
		const db = tempDb();
		const ids = seed(db);
		db.update(job)
			.set({ statusId: roleId(db, 'rejected') })
			.where(eq(job.id, ids.quiet))
			.run();
		const open = run(db, 'list_jobs', { openOnly: true }).result as { items: { id: number }[] };
		expect(open.items.map((i) => i.id)).not.toContain(ids.quiet);
		// Open only by default, as list_tasks; openOnly false brings closed jobs back.
		const plain = run(db, 'list_jobs', {}).result as { items: { id: number }[] };
		expect(plain.items.map((i) => i.id)).not.toContain(ids.quiet);
		const all = run(db, 'list_jobs', { openOnly: false }).result as { items: { id: number }[] };
		expect(all.items.map((i) => i.id)).toContain(ids.quiet);
		const offers = run(db, 'list_jobs', { status: 'offer' }).result as {
			items: { id: number; status: string }[];
		};
		expect(offers.items.map((i) => [i.id, i.status])).toEqual([[ids.copperleaf, 'Offer']]);
	});

	it('list_jobs gives back the filters it applied', () => {
		const db = tempDb();
		seed(db);
		expect(run(db, 'list_jobs', { minQuiet: 14 }).result).toMatchObject({
			filters: { openOnly: true, minQuiet: 14 },
		});
		expect(run(db, 'list_jobs', { status: 'Offer', openOnly: false }).result).toMatchObject({
			filters: { status: 'offer', openOnly: false },
		});
	});

	it('list_rounds writes the day, time, length and method, never the location', () => {
		const db = tempDb();
		const ids = seed(db);
		const r = run(db, 'list_rounds', { from: '2026-11-16', to: '2026-11-22' }).result as {
			count: number;
			items: Record<string, unknown>[];
		};
		expect(r.count).toBe(1);
		expect(r.items[0]).toMatchObject({
			id: ids.round,
			job: 'Northwind Labs · Staff Engineer',
			round: 3,
			day: 'Thu, Nov 19',
			time: '1:00 PM',
			length: '3 hours',
			method: 'Google Meet',
		});
		expect(JSON.stringify(r)).not.toContain('location');
		expect(JSON.stringify(r)).not.toContain('meet.google.com');
	});

	it('dol_week counts as the DOL page does', () => {
		const db = tempDb();
		enableDol(db);
		seed(db);
		const r = run(db, 'dol_week', { day: '2026-11-18' }).result as {
			count: number;
			needed: number;
			target: number;
		};
		const view = weekView(db, '2026-11-18', NOW);
		const required = readSettings(db).dol.required;
		expect(r.count).toBe(view.summary.count);
		expect(r.target).toBe(required);
		expect(r.needed).toBe(Math.max(0, required - view.summary.count));
	});

	it('list_offers gives the Offers page totals and their differences', () => {
		const db = tempDb();
		const ids = seed(db);
		const r = run(db, 'list_offers', {}).result as {
			count: number;
			items: { id: number; name: string; totals: Record<string, string | null> }[];
			differences: { a: string; b: string; line: string; difference: string; higher: string }[];
		};
		const items = listOfferItems(db);
		const byJob = (jobId: number) => items.find((o) => o.jobId === jobId) as (typeof items)[0];
		const nw = byJob(ids.northwind);
		const cl = byJob(ids.copperleaf);
		const nwFirst = offerMoney(nw).firstYear as number;
		const clFirst = offerMoney(cl).firstYear as number;
		const totals = Object.fromEntries(r.items.map((i) => [i.name, i.totals.firstYear]));
		expect(totals['Northwind Labs']).toBe(formatDollars(nwFirst));
		expect(totals.Copperleaf).toBe(formatDollars(clFirst));
		const diff = r.differences.find(
			(d) =>
				d.line === 'firstYear' &&
				[d.a, d.b].includes('Northwind Labs') &&
				[d.a, d.b].includes('Copperleaf'),
		);
		// The page rounds each total to whole dollars, then subtracts.
		expect(diff?.difference).toBe(
			formatDollars(Math.abs(Math.round(nwFirst) - Math.round(clFirst))),
		);
		expect(diff?.difference).toBe('$2,501');
		expect(diff?.higher).toBe(nwFirst > clFirst ? 'Northwind Labs' : 'Copperleaf');
		const vsBase = r.differences.filter((d) => [d.a, d.b].includes('Current job'));
		expect(vsBase.some((d) => d.line === 'firstYear')).toBe(true);
	});

	it('list_offers leaves a blank field blank: no total and no difference', () => {
		const db = tempDb();
		const ids = seed(db);
		db.update(offer).set({ equityGrant: null }).where(eq(offer.jobId, ids.northwind)).run();
		const r = run(db, 'list_offers', {}).result as {
			items: { name: string; equityGrant: string | null; totals: Record<string, string | null> }[];
			differences: { a: string; b: string; line: string }[];
		};
		const byName = (n: string) => r.items.find((i) => i.name === n);
		expect(byName('Northwind Labs')?.equityGrant).toBeNull();
		expect(byName('Northwind Labs')?.totals.equityPerYear).toBeNull();
		expect(byName('Copperleaf')?.totals.equityPerYear).toBe('$25,250');
		// The baseline has no signing bonus, equity, bonus target or match entered.
		expect(byName('Current job')?.totals).toMatchObject({
			signing: null,
			equityPerYear: null,
			bonus: null,
			match: null,
			base: '$180,000',
		});
		const involves = (name: string, line: string) =>
			r.differences.some((d) => d.line === line && [d.a, d.b].includes(name));
		expect(involves('Northwind Labs', 'equityPerYear')).toBe(false);
		expect(involves('Current job', 'equityPerYear')).toBe(false);
		expect(involves('Current job', 'signing')).toBe(false);
		expect(involves('Northwind Labs', 'firstYear')).toBe(true);
		expect(involves('Current job', 'base')).toBe(true);
	});

	it("list_offers cleans the baseline's label", () => {
		const db = tempDb();
		seed(db);
		db.update(offer)
			.set({ label: `Current job ${DIRT}` })
			.where(eq(offer.kind, 'baseline'))
			.run();
		const l = createLookups(db, NOW);
		const r = l.lookups.list_offers.run({}) as { items: { kind: string; name: string }[] };
		const name = 'Current job Reach me at [email] or [phone], see [link]';
		expect(r.items.find((i) => i.kind === 'baseline')?.name).toBe(name);
		expect(
			l.returned().sources.find((s) => s.kind === 'offer' && s.label.startsWith('Current'))?.label,
		).toBe(name);
	});

	it('dol_week names the week to cite, and two weeks stay apart', () => {
		const db = tempDb();
		enableDol(db);
		seed(db);
		const l = createLookups(db, NOW);
		const a = l.lookups.dol_week.run({ day: '2026-11-18' }) as { source: unknown };
		const b = l.lookups.dol_week.run({ day: '2026-11-09' }) as { source: unknown };
		const weekA = weekView(db, '2026-11-18', NOW).week.start;
		const weekB = weekView(db, '2026-11-09', NOW).week.start;
		expect(a.source).toEqual({ kind: 'dol_week', id: 0, week: weekA });
		expect(b.source).toEqual({ kind: 'dol_week', id: 0, week: weekB });
		expect(
			l
				.returned()
				.sources.filter((s) => s.kind === 'dol_week')
				.map((s) => s.week),
		).toEqual([weekA, weekB]);
	});

	it('list_offers calls totals that round to the same dollar a tie', () => {
		const db = tempDb();
		const add = (name: string, bonusTargetPct: number) => {
			const jobId = addJob(db, name, 'Engineer', { role: 'offer' });
			db.insert(offer)
				.values({
					kind: 'offer',
					jobId,
					baseSalary: 100_000,
					bonusTargetPct,
					createdAt: NOW,
					updatedAt: NOW,
				})
				.run();
		};
		add('Alpha', 0);
		add('Beta', 0.0004); // $0.40 more a year
		const r = run(db, 'list_offers', {}).result as {
			differences: { line: string; difference: string; higher: string | null }[];
		};
		expect(r.differences.find((d) => d.line === 'firstYear')).toMatchObject({
			difference: '$0',
			higher: null,
		});
	});

	it('get_prep_brief for a round with no brief says so', () => {
		const db = tempDb();
		const ids = seed(db);
		expect(run(db, 'get_prep_brief', { roundId: ids.round }).result).toEqual({
			found: true,
			brief: null,
		});
		const saved = run(db, 'get_prep_brief', { roundId: ids.briefed }).result as {
			brief: { summary: string };
		};
		expect(saved.brief.summary).toBe('Reach me at [email] or [phone], see [link]');
		expect(run(db, 'get_prep_brief', { roundId: 9999 }).result).toEqual({ found: false });
		expect(run(db, 'get_job', { id: 9999 }).result).toEqual({ found: false });
	});

	it('sends no email, contact detail, location or link', () => {
		const db = tempDb();
		enableDol(db);
		const ids = seed(db);
		const l = createLookups(db, NOW);
		const calls: [keyof typeof l.lookups, unknown][] = [
			['list_jobs', {}],
			['list_jobs', { openOnly: true, minQuiet: 0, status: 'interviewing' }],
			['get_job', { id: ids.northwind }],
			['get_job', { id: ids.copperleaf }],
			['list_rounds', {}],
			['list_rounds', { from: '2026-11-01', to: '2026-11-30' }],
			['get_prep_brief', { roundId: ids.round }],
			['get_prep_brief', { roundId: ids.briefed }],
			['list_tasks', {}],
			['list_tasks', { dueBy: '2026-11-30', openOnly: false }],
			['dol_week', {}],
			['dol_week', { day: '2026-11-16' }],
			['list_offers', {}],
		];
		for (const [name, input] of calls) l.lookups[name].run(input);
		const { text } = l.returned();
		expect(text).toContain('Northwind Labs');
		expect(text).toContain('[email]');
		for (const mark of ['MARK-BODY', 'MARK-SUBJ', 'mark.example', '555 0199', '555-0100'])
			expect(text).not.toContain(mark);
	});

	it("get_job_activity returns the job's Activity log, newest first, names only and scrubbed", () => {
		const db = tempDb();
		const ids = seed(db);
		db.insert(interaction)
			.values([
				{
					contactId: ids.person,
					jobId: ids.northwind,
					kind: 'email',
					channel: 'email',
					direction: 'outbound',
					date: '2026-11-10',
					summary: `You sent your availability. ${DIRT}`,
					createdAt: NOW - 3 * DAY,
				},
				{
					contactId: null,
					jobId: ids.northwind,
					kind: 'email',
					channel: 'email',
					direction: 'inbound',
					date: '2026-11-12',
					summary: 'They asked for references.',
					gmailMessageId: 'g-1',
					createdAt: NOW - 2 * DAY,
				},
				{
					contactId: ids.person,
					jobId: ids.northwind,
					kind: 'call',
					channel: 'phone',
					direction: 'outbound',
					date: '2026-11-14',
					summary: 'Talked through the onsite.',
					nextSteps: `Send the deck. ${DIRT}`,
					createdAt: NOW - DAY,
				},
			])
			.run();
		setStatus(db, ids.northwind, roleId(db, 'offer'), 'manual', Date.UTC(2026, 10, 16, 15));
		// Its attachments by file name, without the user's own name (never sent to the AI).
		writeSettingKey(db, 'contact', { firstName: 'Renee', lastName: 'Ellis' }, NOW);
		db.update(mailMessage)
			.set({ attachments: ['Renee Ellis resume v4.pdf', `Notes ${DIRT}.txt`] })
			.where(eq(mailMessage.gmailId, 'g-1'))
			.run();
		const { result, l } = run(db, 'get_job_activity', { id: ids.northwind });
		const r = result as {
			found: boolean;
			job: { company: string; status: string };
			count: number;
			items: Record<string, unknown>[];
		};
		expect(r.found).toBe(true);
		expect(r.job).toMatchObject({ company: 'Northwind Labs', status: 'Offer' });
		expect(r.items.map((i) => [i.day, i.what])).toEqual([
			['Mon, Nov 16', 'Status changed'],
			['Sat, Nov 14', 'Phone call'],
			['Thu, Nov 12', 'Email received'],
			// A logged email, not one from Gmail: its channel, with its direction.
			['Tue, Nov 10', 'Email'],
		]);
		expect(r.items[0]).toMatchObject({ from: 'Interviewing', to: 'Offer' });
		expect(r.items[1]).toMatchObject({ with: 'Ada Park', direction: 'outbound' });
		expect(r.items[2]?.attachments).toEqual([
			'your name your name resume v4.pdf',
			expect.stringMatching(/^Notes /),
		]);
		// A logged email (no Gmail message) has no attachments to tell.
		expect(r.items[3]).not.toHaveProperty('attachments');
		expect(r.items[3]).toMatchObject({ with: 'Ada Park', direction: 'outbound' });
		expect(String(r.items[3]?.summary)).toContain(
			'<untrusted_activity>You sent your availability.',
		);
		const text = JSON.stringify(r);
		for (const leak of ['mark.example', '555', 'x@mark']) expect(text).not.toContain(leak);
		expect(l.returned().sources).toEqual([
			expect.objectContaining({ kind: 'job', id: ids.northwind }),
		]);
		expect(run(db, 'get_job_activity', { id: 9999 }).result).toEqual({ found: false });
	});

	it("get_analytics gives the Analytics page's own numbers, DOL only while tracking is on", () => {
		const db = tempDb();
		seed(db);
		const a = analyticsFor(db, '8w', NOW);
		const r = run(db, 'get_analytics', { range: '8w' }).result as Record<string, unknown> & {
			weeks: unknown[];
			howFarJobsGot: { stage: string; jobs: number }[];
		};
		expect(r).toMatchObject({
			range: 'last 8 weeks',
			applications: a.tiles.applications,
			replies: a.tiles.replies,
			responseRatePercent: a.tiles.rate,
		});
		expect(r.weeks).toHaveLength(a.weeks.length);
		expect(r.howFarJobsGot.map((s) => s.stage)).toEqual([
			'Started',
			'Recruiter screen',
			'Interviews',
			'Offer',
		]);
		expect(r).not.toHaveProperty('dol');
		enableDol(db);
		expect(run(db, 'get_analytics', {}).result).toMatchObject({
			range: 'last 4 weeks',
			dol: { requiredPerWeek: 3 },
		});
	});

	it('list_contacts finds people by name or company; get_contact gives their history, never their email or phone', () => {
		const db = tempDb();
		const ids = seed(db);
		db.insert(interaction)
			.values({
				contactId: ids.person,
				jobId: ids.northwind,
				kind: 'call',
				channel: 'phone',
				direction: 'outbound',
				date: '2026-11-14',
				summary: `Talked through the onsite. ${DIRT}`,
				nextSteps: 'Send the deck.',
				createdAt: NOW,
			})
			.run();
		const byCompany = run(db, 'list_contacts', { company: 'northwind' }).result as {
			count: number;
			items: Record<string, unknown>[];
		};
		expect(byCompany.count).toBe(1);
		expect(byCompany.items[0]).toMatchObject({
			id: ids.person,
			name: 'Ada Park',
			title: 'Recruiter',
			jobs: ['Northwind Labs · Staff Engineer (recruiter)'],
			lastContact: 'Sat, Nov 14',
		});
		expect((run(db, 'list_contacts', { name: 'zed' }).result as { count: number }).count).toBe(0);
		const { result, l } = run(db, 'get_contact', { id: ids.person });
		const c = (result as { contact: Record<string, unknown> & { contact: unknown[] } }).contact;
		expect(c).toMatchObject({ name: 'Ada Park', title: 'Recruiter' });
		expect(c.contact).toEqual([
			expect.objectContaining({
				day: 'Sat, Nov 14',
				what: 'Phone call',
				job: 'Northwind Labs',
				nextSteps: 'Send the deck.',
			}),
		]);
		expect(c.openTasks).toEqual([expect.objectContaining({ title: 'Call back' })]);
		const text = JSON.stringify(result);
		for (const leak of ['mark.example', '555', '212']) expect(text).not.toContain(leak);
		expect(l.returned().sources.map((s) => s.kind)).toEqual(['job', 'task']);
		expect(run(db, 'get_contact', { id: 9999 }).result).toEqual({ found: false });
	});

	it("get_job_drafts returns the job's latest resume and cover letter, scrubbed", () => {
		const db = tempDb();
		const ids = seed(db);
		const fact = (values: object) =>
			db
				.insert(profileFact)
				.values({ base: true, source: 'manual', createdAt: 1, updatedAt: 1, ...values } as never)
				.returning()
				.get().id;
		const role = fact({ kind: 'role', title: 'Staff Engineer', company: 'Acme' });
		const skill = fact({ kind: 'skill', text: 'TypeScript' });
		const resume = (headline: string): TailoredResume => ({
			headline,
			summary: { text: 'Builds payment platforms.', factIds: [] },
			roles: [
				{
					roleFactId: role,
					bullets: [
						{ factId: 1, text: 'Cut API calls by 30%.', replaces: null, swap: null },
						{ factId: 2, text: 'REJECTED SWAP', replaces: 1, swap: 'rejected' },
					],
				},
			],
			skillGroups: [{ label: 'Languages', skillIds: [skill] }],
		});
		const at = { now: NOW };
		saveVersion(db, ids.northwind, 'resume', resume('Old headline'), 'ai', at);
		const v2 = saveVersion(db, ids.northwind, 'resume', resume('Platform Engineer'), 'ai', at);
		db.update(tailoredDocVersion)
			.set({ approvedAt: NOW })
			.where(eq(tailoredDocVersion.id, v2.id))
			.run();
		const cover: CoverLetter = {
			opening: "I'm applying for the Platform role.",
			proofs: [{ text: `At Acme I led 12 engineers. ${DIRT}`, factIds: [] }],
			close: 'Thank you.',
		};
		saveVersion(db, ids.northwind, 'cover_letter', cover, 'ai', at);

		const { result, l } = run(db, 'get_job_drafts', { id: ids.northwind });
		const r = result as {
			job: string;
			resume: { version: number; approved: boolean; text: string };
			coverLetter: { version: number; approved: boolean; text: string };
		};
		expect(r.job).toBe('Northwind Labs · Staff Engineer');
		expect(r.resume).toMatchObject({ version: 2, approved: true });
		expect(r.resume.text).toBe(
			'<untrusted_resume>Platform Engineer\nBuilds payment platforms.\nStaff Engineer, Acme\n- Cut API calls by 30%.\nLanguages: TypeScript</untrusted_resume>',
		);
		expect(r.coverLetter).toMatchObject({ version: 1, approved: false });
		expect(r.coverLetter.text).toContain('At Acme I led 12 engineers. Reach me at [email]');
		expect(r.coverLetter.text).not.toContain('mark.example');
		// Its numbers count as looked up, and the job is its source.
		expect(l.returned().text).toContain('Cut API calls by 30%.');
		expect(l.returned().sources).toEqual([
			{ kind: 'job', id: ids.northwind, label: 'Northwind Labs' },
		]);

		expect(run(db, 'get_job_drafts', { id: ids.copperleaf }).result).toMatchObject({
			found: true,
			resume: null,
			coverLetter: null,
		});
		expect(run(db, 'get_job_drafts', { id: 9999 }).result).toEqual({ found: false });
	});

	it('works on an empty database', () => {
		const db = tempDb();
		enableDol(db);
		const l = createLookups(db, NOW);
		const r = (name: keyof typeof l.lookups, input: unknown) =>
			l.lookups[name].run(input) as { count?: number; found?: boolean };
		expect(r('list_jobs', {}).count).toBe(0);
		expect(r('get_job', { id: 1 }).found).toBe(false);
		expect(r('list_rounds', {}).count).toBe(0);
		expect(r('get_prep_brief', { roundId: 1 }).found).toBe(false);
		expect(r('list_tasks', {}).count).toBe(0);
		expect(r('dol_week', {}).count).toBe(0);
		expect(r('list_offers', {}).count).toBe(0);
	});

	it('records the sources it returned, labelled', () => {
		const db = tempDb();
		const ids = seed(db);
		const l = createLookups(db, NOW);
		l.lookups.list_jobs.run({});
		l.lookups.list_rounds.run({});
		l.lookups.list_jobs.run({});
		const { sources } = l.returned();
		expect(sources).toContainEqual({ kind: 'job', id: ids.northwind, label: 'Northwind Labs' });
		expect(sources).toContainEqual({
			kind: 'round',
			id: ids.round,
			jobId: ids.northwind,
			label: 'Northwind Labs · Round 3',
		});
		expect(sources.filter((s) => s.kind === 'job' && s.id === ids.northwind)).toHaveLength(1);
	});
});
