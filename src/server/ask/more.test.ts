import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { AnswerSet } from '../../shared/answers.js';
import {
	company,
	contact,
	job,
	mailMessage,
	match,
	offer,
	offerWeigh,
	profileFact,
	proposal,
	status,
	wrapUp,
} from '../db/schema.js';
import { getJob } from '../jobs/repo.js';
import { writeSettingKey } from '../settings.js';
import { saveVersion } from '../tailor/versions.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { createLookups } from './lookups.js';

const NOW = Date.UTC(2026, 10, 18, 17, 0);
const DIRT = 'Reach me at y@mark.example or (646) 555-0100, see https://mark.example/z';
type Db = ReturnType<typeof tempDb>;

const roleId = (db: Db, role: string) =>
	db.select().from(status).where(eq(status.role, role)).get()?.id ?? -1;
function addJob(db: Db, name: string, title: string, role = 'applied') {
	const companyId = db
		.insert(company)
		.values({ name, industry: 'Payments', size: '201-500', description: `Builds rails. ${DIRT}` })
		.returning()
		.get().id;
	const id = db
		.insert(job)
		.values({
			companyId,
			title,
			statusId: roleId(db, role),
			createdAt: NOW,
			updatedAt: NOW,
			lastActivityAt: NOW,
		})
		.returning()
		.get().id;
	return { id, companyId };
}
const run = (db: Db, name: string, input: unknown = {}) => {
	const l = createLookups(db, NOW);
	const lookup = l.lookups[name as keyof typeof l.lookups];
	return { result: lookup?.run(input) as never, l, offered: lookup !== undefined };
};
const fact = (db: Db, values: Record<string, unknown>) =>
	db
		.insert(profileFact)
		.values({ base: true, source: 'manual', createdAt: 1, updatedAt: 1, ...values } as never)
		.returning()
		.get().id;
/** Nothing private rides along: no email address, phone number or link. */
const clean = (v: unknown) => {
	const text = JSON.stringify(v);
	for (const leak of ['mark.example', '555', '@']) expect(text).not.toContain(leak);
};

describe('get_job_fit', () => {
	it('gives the score and each requirement with the profile facts it rests on', () => {
		const db = tempDb();
		const { id } = addJob(db, 'Acme', 'Staff Engineer');
		const role = fact(db, { kind: 'role', title: 'Staff Engineer', company: 'Globex' });
		db.update(job)
			.set({
				fitScore: 82,
				fitScoredAt: NOW,
				fitBreakdown: {
					requirements: [
						{
							text: `Leads teams ${DIRT}`,
							kind: 'must',
							result: 'met',
							factIds: [role],
							note: '',
							downgraded: false,
						},
						{
							text: 'Go',
							kind: 'nice',
							result: 'missing',
							factIds: [],
							note: 'Not in profile',
							downgraded: false,
						},
					],
				},
			})
			.where(eq(job.id, id))
			.run();
		const { result, l } = run(db, 'get_job_fit', { id });
		expect(result).toMatchObject({
			found: true,
			scored: true,
			// The score the job page shows: worked out from the breakdown.
			fitScore: getJob(db, id, NOW)?.fitScore,
			scoredOn: 'Wed, Nov 18',
			requirements: [
				{ kind: 'must-have', result: 'met', evidence: ['Staff Engineer, Globex'] },
				{ kind: 'nice-to-have', result: 'missing', note: 'Not in profile', evidence: [] },
			],
		});
		clean(result);
		expect(l.returned().sources).toEqual([expect.objectContaining({ kind: 'job', id })]);
		const other = addJob(db, 'Initech', 'Engineer');
		expect(run(db, 'get_job_fit', { id: other.id }).result).toMatchObject({
			scored: false,
			requirements: [],
		});
	});
});

describe('list_matches', () => {
	it('lists one state best fit first, with the total', () => {
		const db = tempDb();
		const m = (title: string, quickFit: number, state = 'new') =>
			db
				.insert(match)
				.values({
					key: title,
					textKey: title,
					source: 'linkedin',
					title,
					company: 'Acme',
					url: 'https://example.com/j',
					quickFit,
					why: `Title fits. ${DIRT}`,
					firstSeenAt: NOW,
					lastSeenAt: NOW,
					state,
				} as never)
				.run();
		m('Low', 40);
		m('High', 90);
		m('Kept', 70, 'saved');
		const r = run(db, 'list_matches', {}).result as {
			count: number;
			items: { title: string; quickFit: number }[];
		};
		expect(r.count).toBe(2);
		expect(r.items.map((i) => [i.title, i.quickFit])).toEqual([
			['High', 90],
			['Low', 40],
		]);
		clean(r);
		expect((run(db, 'list_matches', { state: 'saved' }).result as { count: number }).count).toBe(1);
	});
});

describe('list_waiting_mail', () => {
	it('lists outreach by thread, suggestions to confirm, and unmatched and unread replies, names only', () => {
		const db = tempDb();
		const { id } = addJob(db, 'Acme', 'Staff Engineer');
		const mail = (values: Record<string, unknown>) =>
			db
				.insert(mailMessage)
				.values({
					threadId: 't',
					fromEmail: 'x@mark.example',
					date: NOW,
					createdAt: NOW,
					...values,
				} as never)
				.returning()
				.get().id;
		mail({
			gmailId: 'o1',
			threadId: 'to',
			kind: 'outreach',
			state: 'new',
			fromName: 'Kim Lee',
			subject: 'Senior role',
			summary: `A fintech role. ${DIRT}`,
			extract: {
				via: 'email',
				link: null,
				company: 'Globex',
				role: 'Senior Engineer',
				agency: '',
				recruiterTitle: '',
			},
		});
		mail({
			gmailId: 'o2',
			threadId: 'to',
			kind: 'outreach',
			state: 'new',
			fromName: 'Kim Lee',
			date: NOW + 1,
		});
		mail({ gmailId: 'u1', kind: 'reply', state: 'unmatched', fromName: 'Pat', subject: 'Hello' });
		mail({
			gmailId: 'p1',
			kind: 'reply',
			state: 'pending',
			fromName: 'Sam',
			subject: 'Next steps',
			jobId: id,
		});
		const carded = mail({
			gmailId: 'c1',
			kind: 'reply',
			state: 'done',
			fromName: 'Ada',
			subject: 'Panel',
			jobId: id,
		});
		db.insert(proposal)
			.values({
				mailMessageId: carded,
				jobId: id,
				kind: 'task',
				payload: { title: 'Send references' },
				state: 'open',
				createdAt: NOW,
			} as never)
			.run();
		const r = run(db, 'list_waiting_mail').result as Record<string, Record<string, unknown>[]>;
		expect(r.outreach).toEqual([
			expect.objectContaining({
				from: 'Kim Lee',
				company: 'Globex',
				role: 'Senior Engineer',
				messages: 2,
			}),
		]);
		expect(r.unmatchedReplies).toEqual([expect.objectContaining({ from: 'Pat' })]);
		expect(r.unreadReplies).toEqual([
			expect.objectContaining({ job: 'Acme · Staff Engineer', why: 'not read by the AI yet' }),
		]);
		expect(r.toConfirm).toEqual([
			expect.objectContaining({
				job: 'Acme · Staff Engineer',
				from: 'Ada',
				asks: ['add the task "Send references"'],
			}),
		]);
		clean(r);
	});
});

describe('get_profile', () => {
	it('gives roles with bullets, skills and education, never their contact details', () => {
		const db = tempDb();
		writeSettingKey(
			db,
			'contact',
			{ firstName: 'Renee', lastName: 'Ellis', email: 'renee@mark.example', phone: '646 555 0100' },
			0,
		);
		const role = fact(db, {
			kind: 'role',
			title: 'Staff Engineer',
			company: 'Globex',
			startYear: 2021,
			startMonth: 3,
			isCurrent: true,
		});
		fact(db, { kind: 'bullet', parentId: role, text: `Led 12 engineers. ${DIRT}` });
		fact(db, { kind: 'skill', text: 'TypeScript', groupLabel: 'Languages' });
		fact(db, {
			kind: 'education',
			company: 'State University',
			title: 'BS Computer Science',
			endYear: 2012,
		});
		const r = run(db, 'get_profile').result as Record<string, unknown> & {
			roles: Record<string, unknown>[];
		};
		expect(r.roles[0]).toMatchObject({
			title: 'Staff Engineer',
			company: 'Globex',
			dates: '2021-03 to now',
		});
		expect(JSON.stringify(r.roles[0]?.bullets)).toContain('Led 12 engineers.');
		expect(r.skills).toEqual([{ group: 'Languages', skill: 'TypeScript' }]);
		expect(r.education).toEqual([
			expect.objectContaining({ school: 'State University', dates: '2012' }),
		]);
		clean(r);
		expect(JSON.stringify(r)).not.toContain('Renee');
	});
});

describe('get_company, list_wrapups, dol_audit, answers and weighing', () => {
	it('get_company finds a company by part of its name, with your jobs and contacts there', () => {
		const db = tempDb();
		const { id, companyId } = addJob(db, 'Northwind Labs', 'Staff Engineer');
		db.insert(contact)
			.values({
				name: 'Ada Park',
				title: 'Recruiter',
				email: 'a@mark.example',
				companyId,
				createdAt: NOW,
			})
			.run();
		const r = run(db, 'get_company', { name: 'northwind' }).result;
		expect(r).toMatchObject({
			found: true,
			company: {
				name: 'Northwind Labs',
				industry: 'Payments',
				size: '201-500',
				jobs: [{ id, title: 'Staff Engineer', status: 'Applied' }],
				contacts: [{ name: 'Ada Park', title: 'Recruiter' }],
			},
		});
		clean(r);
		expect(run(db, 'get_company', { name: 'zzz' }).result).toEqual({ found: false });
	});

	it("list_wrapups says what's left after an accepted offer", () => {
		const db = tempDb();
		const accepted = addJob(db, 'Acme', 'Staff Engineer', 'accepted');
		addJob(db, 'Initech', 'Engineer');
		db.insert(wrapUp)
			.values({ jobId: accepted.id, createdAt: NOW, done: ['pause'] })
			.run();
		expect(run(db, 'list_wrapups').result).toMatchObject({
			count: 1,
			items: [
				{
					accepted: 'Acme · Staff Engineer',
					done: ['pause the job search'],
					left: ['withdraw from other open jobs'],
					openJobs: ['Initech · Engineer (Applied)'],
				},
			],
		});
	});

	it('dol_audit is offered only while DOL tracking is on', () => {
		const db = tempDb();
		expect(run(db, 'dol_audit').offered).toBe(false);
		enableDol(db);
		const r = run(db, 'dol_audit').result as {
			weeks: { week: string; count: number; required: number }[];
		};
		expect(r.weeks.length).toBeGreaterThan(0);
		expect(r.weeks[0]).toMatchObject({ count: 0, required: 3 });
	});

	it('get_job_drafts includes the application answers; list_offers the latest weighing', () => {
		const db = tempDb();
		const { id } = addJob(db, 'Acme', 'Staff Engineer', 'offer');
		const answers: AnswerSet = {
			factual: [{ key: 'workAuthorization', label: 'Work authorization', text: 'US citizen' }],
			written: [
				{
					question: 'Why Acme?',
					kind: 'why_here',
					text: `Payments at scale. ${DIRT}`,
					factIds: [],
				},
			],
		};
		saveVersion(db, id, 'answers', answers, 'ai', { now: NOW });
		const drafts = run(db, 'get_job_drafts', { id }).result as {
			applicationAnswers: Record<string, unknown>;
		};
		expect(drafts.applicationAnswers).toMatchObject({
			version: 1,
			approved: false,
			standard: [{ question: 'Work authorization', answer: 'US citizen' }],
		});
		expect(JSON.stringify(drafts.applicationAnswers)).toContain('Payments at scale.');
		clean(drafts.applicationAnswers);

		const offerId = db
			.insert(offer)
			.values({ kind: 'offer', jobId: id, baseSalary: 200_000, createdAt: NOW, updatedAt: NOW })
			.returning()
			.get().id;
		db.insert(offerWeigh)
			.values({
				id: 1,
				at: NOW,
				points: [{ text: 'Highest base pay.', offerIds: [offerId] }],
				dropped: 0,
				inputsHash: 'old',
			})
			.run();
		expect(run(db, 'list_offers').result).toMatchObject({
			weighing: {
				made: 'Wed, Nov 18',
				outOfDate: true,
				points: [{ point: 'Highest base pay.', offers: ['Acme'] }],
			},
		});
	});
});
