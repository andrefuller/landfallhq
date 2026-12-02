import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { AnswerSet } from '../../shared/answers.js';
import type { JobDetail } from '../../shared/api.js';
import type { ApplyPackage } from '../../shared/apply.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import type { Db } from '../db/client.js';
import {
	application,
	dolActivity,
	job,
	profileFact,
	setting,
	tailoredDocVersion,
} from '../db/schema.js';
import { deleteLogged } from '../dol/record.js';
import { createJob, deleteJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { saveVersion } from '../tailor/versions.js';
import { enableDol, keyA, tempDb } from '../test/helpers.js';
import { applyPackage } from './apply.js';

const ORIGIN = 'http://localhost:8090';
const NOW = Date.parse('2026-11-09T12:00:00Z');
// Passes the H1 check on the base role setup() adds: Apply rechecks approved versions.
const RESUME = { headline: 'Staff Engineer', summary: null, roles: [], skillGroups: [] };
const COVER = { opening: 'hello', proofs: [], close: 'bye' };
const ANSWERS: AnswerSet = {
	factual: [
		{ key: 'workAuthorization', label: 'Work authorization', text: 'US citizen' },
		{ key: 'salary', label: 'Salary expectations', text: '' },
	],
	written: [
		{ question: 'Why us?', kind: 'why_here', text: 'because.', factIds: [] },
		{ question: 'Empty?', kind: 'why_here', text: '', factIds: [] },
	],
};

async function setup() {
	const db = tempDb();
	enableDol(db);
	const app = createApp({
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64'), PUBLIC_ORIGIN: ORIGIN }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	db.insert(profileFact)
		.values({
			kind: 'role',
			base: true,
			title: 'Staff Engineer',
			company: 'Acme',
			startYear: 2020,
			isCurrent: true,
			source: 'manual',
			createdAt: 1,
			updatedAt: 1,
		} as never)
		.run();
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const mk = (extra: object = {}) =>
		createJob(db, { company: 'Globex', title: 'Staff Engineer', ...extra }, NOW).id;
	return { db, send, mk };
}

type Kind = 'resume' | 'cover_letter' | 'answers';
const CONTENT: Record<Kind, unknown> = { resume: RESUME, cover_letter: COVER, answers: ANSWERS };

function version(db: Db, jobId: number, kind: Kind, approved = true, content?: unknown) {
	const row = saveVersion(db, jobId, kind, content ?? CONTENT[kind], 'edit', { now: NOW });
	if (approved)
		db.update(tailoredDocVersion)
			.set({ approvedAt: NOW })
			.where(eq(tailoredDocVersion.id, row.id))
			.run();
	return row;
}

const setContactName = (db: Db, name: string) =>
	db
		.insert(setting)
		.values({ key: 'contact', value: JSON.stringify({ name }), updatedAt: NOW })
		.run();

const APPLIED = { date: '2026-11-08', method: 'Web site' };

describe('POST /api/jobs/:id/applied with pins', () => {
	it('applied with valid pins stores them and the job detail lists them', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		const c = version(db, id, 'cover_letter');
		const a = version(db, id, 'answers');
		const res = await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { resume: r.id, cover: c.id, answers: a.id },
		});
		expect(res.status).toBe(200);
		expect(db.select().from(application).get()).toMatchObject({
			resumeVersionId: r.id,
			coverVersionId: c.id,
			answersVersionId: a.id,
		});
		const detail = (await (await send('GET', `/api/jobs/${id}`)).json()) as JobDetail;
		expect(detail.application).toEqual({
			date: '2026-11-08',
			method: 'Web site',
			resume: { versionId: r.id, n: 1, hasPdf: false },
			cover: { versionId: c.id, n: 1, hasPdf: false },
			answers: { versionId: a.id, n: 1, hasPdf: false },
			standardAnswers: null,
		});
	});

	it('applied without pins stores null pins; job detail without application is null', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const before = (await (await send('GET', `/api/jobs/${id}`)).json()) as JobDetail;
		expect(before.application).toBeNull();
		expect((await send('POST', `/api/jobs/${id}/applied`, APPLIED)).status).toBe(200);
		expect(db.select().from(application).get()).toMatchObject({
			resumeVersionId: null,
			coverVersionId: null,
			answersVersionId: null,
		});
		const after = (await (await send('GET', `/api/jobs/${id}`)).json()) as JobDetail;
		expect(after.application).toEqual({
			date: '2026-11-08',
			method: 'Web site',
			resume: null,
			cover: null,
			answers: null,
			standardAnswers: null,
		});
	});

	it('the replace path (DOL row deleted) stores the new pins', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		expect((await send('POST', `/api/jobs/${id}/applied`, APPLIED)).status).toBe(200);
		deleteLogged(db, db.select().from(dolActivity).get()?.id ?? 0, NOW);
		const r = version(db, id, 'resume');
		const res = await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { resume: r.id },
		});
		expect(res.status).toBe(200);
		expect(db.select().from(application).all()).toHaveLength(1);
		expect(db.select().from(application).get()?.resumeVersionId).toBe(r.id);
	});

	it('after the DOL row is deleted, Apply offers I submitted it again (Copilot, PR #2)', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		await send('POST', `/api/jobs/${id}/applied`, { ...APPLIED, pins: { resume: r.id } });
		expect(applyPackage(db, id, NOW)?.application).not.toBeNull();
		deleteLogged(db, db.select().from(dolActivity).get()?.id ?? 0, NOW);
		expect(applyPackage(db, id, NOW)?.application).toBeNull();
		// The job's own record still shows what was sent.
		const detail = (await (await send('GET', `/api/jobs/${id}`)).json()) as JobDetail;
		expect(detail.application?.resume?.versionId).toBe(r.id);
	});

	it('with DOL off, Apply reports the job as submitted without a DOL row', async () => {
		const { db, send, mk } = await setup();
		enableDol(db, false);
		const id = mk();
		await send('POST', `/api/jobs/${id}/applied`, APPLIED);
		expect(db.select().from(dolActivity).all()).toEqual([]);
		expect(applyPackage(db, id, NOW)?.application).not.toBeNull();
	});

	it('without an answers pin, the standard answers Apply showed are kept with the application', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		db.insert(setting)
			.values({
				key: 'answers',
				value: JSON.stringify({
					workAuthorization: 'Yes',
					salary: '$180k',
					startDate: '',
					relocation: '',
				}),
				updatedAt: NOW,
			})
			.run();
		const r = version(db, id, 'resume');
		await send('POST', `/api/jobs/${id}/applied`, { ...APPLIED, pins: { resume: r.id } });
		const shown = [
			{ label: 'Work authorization', text: 'Yes' },
			{ label: 'Salary expectations', text: '$180k' },
		];
		expect(db.select().from(application).get()?.standardAnswers).toEqual(shown);
		const detail = (await (await send('GET', `/api/jobs/${id}`)).json()) as JobDetail;
		expect(detail.application?.standardAnswers).toEqual(shown);
		// Changing Settings later doesn't change the record.
		db.update(setting)
			.set({
				value: JSON.stringify({
					workAuthorization: 'No',
					salary: '',
					startDate: '',
					relocation: '',
				}),
			})
			.run();
		const again = (await (await send('GET', `/api/jobs/${id}`)).json()) as JobDetail;
		expect(again.application?.standardAnswers).toEqual(shown);
	});

	it('the standard answers Apply showed must still match Settings, or nothing is written (Copilot, PR #2)', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const answers = (salary: string) =>
			JSON.stringify({ workAuthorization: 'Yes', salary, startDate: '', relocation: '' });
		db.insert(setting)
			.values({ key: 'answers', value: answers('$180k'), updatedAt: NOW })
			.run();
		const r = version(db, id, 'resume');
		const shown = [
			{ label: 'Work authorization', text: 'Yes' },
			{ label: 'Salary expectations', text: '$180k' },
		];
		// Settings changed in another tab after Apply showed $180k.
		db.update(setting)
			.set({ value: answers('$200k') })
			.run();
		const stale = await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { resume: r.id },
			standardShown: shown,
		});
		expect(stale.status).toBe(409);
		expect(await stale.json()).toEqual({ error: 'bad_pin' });
		expect(db.select().from(application).all()).toHaveLength(0);

		db.update(setting)
			.set({ value: answers('$180k') })
			.run();
		const ok = await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { resume: r.id },
			standardShown: shown,
		});
		expect(ok.status).toBe(200);
		expect(db.select().from(application).get()?.standardAnswers).toEqual(shown);
	});

	it('with an answers pin, or from the plain I applied flow, no standard answers are kept', async () => {
		const { db, send, mk } = await setup();
		db.insert(setting)
			.values({
				key: 'answers',
				value: JSON.stringify({
					workAuthorization: 'Yes',
					salary: '',
					startDate: '',
					relocation: '',
				}),
				updatedAt: NOW,
			})
			.run();
		const pinned = mk();
		const a = version(db, pinned, 'answers');
		const r = version(db, pinned, 'resume');
		const pinnedRes = await send('POST', `/api/jobs/${pinned}/applied`, {
			...APPLIED,
			pins: { resume: r.id, answers: a.id },
		});
		expect(pinnedRes.status).toBe(200);
		const plain = mk();
		expect((await send('POST', `/api/jobs/${plain}/applied`, APPLIED)).status).toBe(200);
		expect(
			db
				.select()
				.from(application)
				.all()
				.map((x) => x.standardAnswers),
		).toEqual([null, null]);
	});

	const badPins: [string, (db: Db, id: number, other: number) => object][] = [
		['another job’s version', (db, _id, other) => ({ resume: version(db, other, 'resume').id })],
		['an unapproved version', (db, id) => ({ resume: version(db, id, 'resume', false).id })],
		[
			'a cover version passed as resume',
			(db, id) => ({ resume: version(db, id, 'cover_letter').id }),
		],
		['an unknown id', () => ({ resume: 999999 })],
		[
			'a bad cover pin with a good resume',
			(db, id) => ({ resume: version(db, id, 'resume').id, cover: version(db, id, 'answers').id }),
		],
		[
			'an unapproved answers pin',
			(db, id) => ({
				resume: version(db, id, 'resume').id,
				answers: version(db, id, 'answers', false).id,
			}),
		],
	];
	for (const [name, pins] of badPins) {
		it(`bad pin (${name}) → 409 bad_pin and nothing is written`, async () => {
			const { db, send, mk } = await setup();
			const id = mk();
			const other = mk({ company: 'Initech' });
			const statusBefore = db.select().from(job).where(eq(job.id, id)).get()?.statusId;
			const res = await send('POST', `/api/jobs/${id}/applied`, {
				...APPLIED,
				pins: pins(db, id, other),
			});
			expect(res.status).toBe(409);
			expect(await res.json()).toEqual({ error: 'bad_pin' });
			expect(db.select().from(application).all()).toHaveLength(0);
			expect(db.select().from(job).where(eq(job.id, id)).get()?.statusId).toBe(statusBefore);
			expect(db.select().from(dolActivity).all()).toHaveLength(0);
		});
	}

	it('pins without resume → 400', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const c = version(db, id, 'cover_letter');
		const res = await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { cover: c.id },
		});
		expect(res.status).toBe(400);
	});

	it('deleting a pinned version’s job removes the application (cascade)', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		await send('POST', `/api/jobs/${id}/applied`, { ...APPLIED, pins: { resume: r.id } });
		deleteJob(db, id);
		expect(db.select().from(application).all()).toHaveLength(0);
	});

	it('a deleted version sets its pin to null', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		const c = version(db, id, 'cover_letter');
		await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { resume: r.id, cover: c.id },
		});
		db.run(sql`DELETE FROM tailored_doc_version WHERE id = ${r.id}`);
		expect(db.select().from(application).get()).toMatchObject({
			resumeVersionId: null,
			coverVersionId: c.id,
		});
		const detail = (await (await send('GET', `/api/jobs/${id}`)).json()) as JobDetail;
		expect(detail.application?.resume).toBeNull();
		expect(detail.application?.cover).toEqual({ versionId: c.id, n: 1, hasPdf: false });
	});
});

describe('applyPackage', () => {
	it('unknown job → undefined; GET /apply → 404', async () => {
		const { db, send } = await setup();
		expect(applyPackage(db, 4242, NOW)).toBeUndefined();
		expect((await send('GET', '/api/jobs/4242/apply')).status).toBe(404);
	});

	it('not ready with an unapproved newest resume', async () => {
		const { db, mk } = await setup();
		const id = mk();
		version(db, id, 'resume', false);
		const p = applyPackage(db, id, NOW);
		expect(p).toMatchObject({ ready: false, notReady: 'resume', resume: null });
	});

	it('not ready with no resume at all', async () => {
		const { db, mk } = await setup();
		expect(applyPackage(db, mk(), NOW)).toMatchObject({ ready: false, notReady: 'resume' });
	});

	it('not ready with an approved resume and an unapproved cover', async () => {
		const { db, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		version(db, id, 'cover_letter', false);
		expect(applyPackage(db, id, NOW)).toMatchObject({
			ready: false,
			notReady: 'cover',
			blocked: [],
			resume: { versionId: r.id, n: 1, hasPdf: false },
			cover: null,
		});
	});

	it('not ready with an unapproved resume and an unapproved cover', async () => {
		const { db, mk } = await setup();
		const id = mk();
		version(db, id, 'resume', false);
		version(db, id, 'cover_letter', false);
		expect(applyPackage(db, id, NOW)).toMatchObject({
			ready: false,
			notReady: 'resume_and_cover',
			resume: null,
			cover: null,
		});
	});

	it('ready with an approved resume and no cover doc', async () => {
		const { db, mk } = await setup();
		const id = mk();
		version(db, id, 'resume');
		expect(applyPackage(db, id, NOW)).toMatchObject({ ready: true, notReady: null, cover: null });
	});

	it('an edit after approving makes it not ready again', async () => {
		const { db, mk } = await setup();
		const id = mk();
		version(db, id, 'resume');
		expect(applyPackage(db, id, NOW)?.ready).toBe(true);
		version(db, id, 'resume', false);
		expect(applyPackage(db, id, NOW)).toMatchObject({ ready: false, resume: null });
	});

	it('hasPdf reflects the stored PDF', async () => {
		const { db, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		db.update(tailoredDocVersion)
			.set({ pdfStoredName: 'x.pdf' })
			.where(eq(tailoredDocVersion.id, r.id))
			.run();
		expect(applyPackage(db, id, NOW)?.resume).toEqual({ versionId: r.id, n: 1, hasPdf: true });
	});

	it('answers items: factual then written, skipping empty text; standard lists non-empty', async () => {
		const { db, mk } = await setup();
		const id = mk();
		const a = version(db, id, 'answers');
		db.insert(setting)
			.values({
				key: 'answers',
				value: JSON.stringify({ workAuthorization: 'Citizen', startDate: '2 weeks' }),
				updatedAt: NOW,
			})
			.run();
		const p = applyPackage(db, id, NOW) as ApplyPackage;
		expect(p.answers).toEqual({
			versionId: a.id,
			n: 1,
			items: [
				{ label: 'Work authorization', text: 'US citizen' },
				{ label: 'Why us?', text: 'because.' },
			],
		});
		expect(p.standard).toEqual([
			{ label: 'Work authorization', text: 'Citizen' },
			{ label: 'Start date', text: '2 weeks' },
		]);
	});

	it('unapproved newest answers → answers null', async () => {
		const { db, mk } = await setup();
		const id = mk();
		version(db, id, 'answers', false);
		expect(applyPackage(db, id, NOW)?.answers).toBeNull();
	});

	it('email job: to, subject, body mentions cover letter only when approved', async () => {
		const { db, send, mk } = await setup();
		setContactName(db, 'Renée Ellis');
		const id = mk({ applyMethod: 'email', applyTarget: 'jobs@globex.com' });
		version(db, id, 'resume');
		const one = applyPackage(db, id, NOW) as ApplyPackage;
		expect(one.email).toEqual({
			to: 'jobs@globex.com',
			subject: 'Staff Engineer application, Renée Ellis',
			body: "Hello,\n\nI'd like to apply for the Staff Engineer role at Globex. My resume is attached.\n\nThank you,\nRenée Ellis",
		});
		version(db, id, 'cover_letter');
		const res = await send('GET', `/api/jobs/${id}/apply`);
		expect(res.status).toBe(200);
		const two = (await res.json()) as ApplyPackage;
		expect(two.email?.body).toBe(
			"Hello,\n\nI'd like to apply for the Staff Engineer role at Globex. My resume and cover letter are attached.\n\nThank you,\nRenée Ellis",
		);
		expect(two).toMatchObject({
			applyMethod: 'email',
			applyTarget: 'jobs@globex.com',
			ready: true,
		});
	});

	it('email job with an unapproved cover: not ready, and the body names only the resume', async () => {
		const { db, mk } = await setup();
		const id = mk({ applyMethod: 'email', applyTarget: 'jobs@globex.com' });
		version(db, id, 'resume');
		version(db, id, 'cover_letter', false);
		const p = applyPackage(db, id, NOW) as ApplyPackage;
		expect(p).toMatchObject({ ready: false, notReady: 'cover', cover: null });
		expect(p.email?.body).toContain('My resume is attached.');
		expect(p.email?.body).not.toContain('cover letter');
	});

	it('email with no contact name: subject without name, no name line', async () => {
		const { db, mk } = await setup();
		const id = mk({ applyMethod: 'email', applyTarget: 'jobs@globex.com' });
		const p = applyPackage(db, id, NOW) as ApplyPackage;
		expect(p.email?.subject).toBe('Staff Engineer application');
		expect(p.email?.body.endsWith('Thank you,')).toBe(true);
	});

	it('a web job → email null', async () => {
		const { db, mk } = await setup();
		const id = mk({ applyMethod: 'web', applyTarget: 'https://globex.com/jobs/1' });
		expect(applyPackage(db, id, NOW)).toMatchObject({
			applyMethod: 'web',
			applyTarget: 'https://globex.com/jobs/1',
			email: null,
		});
	});

	it('the package includes the application info once applied', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		expect(applyPackage(db, id, NOW)?.application).toBeNull();
		await send('POST', `/api/jobs/${id}/applied`, { ...APPLIED, pins: { resume: r.id } });
		expect(applyPackage(db, id, NOW)?.application).toEqual({
			date: '2026-11-08',
			method: 'Web site',
			resume: { versionId: r.id, n: 1, hasPdf: false },
			cover: null,
			answers: null,
			// No standard answers stored, so none were shown.
			standardAnswers: null,
		});
	});
});

describe('the apply surface rechecks H1 on current facts', () => {
	/** A cover whose proof cites a skill fact; deleting the fact makes the proof uncited. */
	function citedCover(db: Db, jobId: number) {
		const fact = db
			.insert(profileFact)
			.values({
				kind: 'skill',
				text: 'Kubernetes',
				base: false,
				source: 'manual',
				createdAt: 1,
				updatedAt: 1,
			} as never)
			.returning()
			.get();
		const cover = {
			opening: 'hello',
			proofs: [{ text: 'I ran Kubernetes.', factIds: [fact.id] }],
			close: 'bye',
		};
		return { fact, cover: version(db, jobId, 'cover_letter', true, cover) };
	}

	it('an approved cover whose cited fact was deleted is blocked, and its pin is 409', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const r = version(db, id, 'resume');
		const { fact, cover } = citedCover(db, id);
		expect(applyPackage(db, id, NOW)).toMatchObject({
			ready: true,
			cover: { versionId: cover.id },
		});

		db.delete(profileFact).where(eq(profileFact.id, fact.id)).run();
		const p = (await (await send('GET', `/api/jobs/${id}/apply`)).json()) as ApplyPackage;
		expect(p).toMatchObject({
			ready: false,
			notReady: 'blocked',
			blocked: ['cover_letter'],
			cover: null,
		});
		expect(p.email).toBeNull();

		const statusBefore = db.select().from(job).where(eq(job.id, id)).get()?.statusId;
		const res = await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { resume: r.id, cover: cover.id },
		});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'bad_pin' });
		expect(db.select().from(application).all()).toHaveLength(0);
		expect(db.select().from(dolActivity).all()).toHaveLength(0);
		expect(db.select().from(job).where(eq(job.id, id)).get()?.statusId).toBe(statusBefore);
	});

	it('the stored PDF of a now-blocked version is still served', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const { fact, cover } = citedCover(db, id);
		db.delete(profileFact).where(eq(profileFact.id, fact.id)).run();
		// No stored file here: the route answers 404 for "no PDF", never 409 blocked.
		expect((await send('GET', `/api/versions/${cover.id}/pdf`)).status).not.toBe(409);
	});

	it('an older approved resume pin, with a newer approved version, is 409 bad_pin', async () => {
		const { db, send, mk } = await setup();
		const id = mk();
		const old = version(db, id, 'resume');
		version(db, id, 'resume');
		const res = await send('POST', `/api/jobs/${id}/applied`, {
			...APPLIED,
			pins: { resume: old.id },
		});
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: 'bad_pin' });
		expect(db.select().from(application).all()).toHaveLength(0);
		expect(db.select().from(dolActivity).all()).toHaveLength(0);
	});

	it('an approved answers version that now blocks is left out and flagged as waiting', async () => {
		const { db, mk } = await setup();
		const id = mk();
		version(db, id, 'resume');
		const fact = db
			.insert(profileFact)
			.values({
				kind: 'skill',
				text: 'Kubernetes',
				base: false,
				source: 'manual',
				createdAt: 1,
				updatedAt: 1,
			} as never)
			.returning()
			.get();
		version(db, id, 'answers', true, {
			factual: [],
			written: [
				{ question: 'Tell us', kind: 'about_me', text: 'I ran Kubernetes.', factIds: [fact.id] },
			],
		});
		expect(applyPackage(db, id, NOW)).toMatchObject({ answersWaiting: false });
		expect(applyPackage(db, id, NOW)?.answers).not.toBeNull();
		db.delete(profileFact).where(eq(profileFact.id, fact.id)).run();
		const p = applyPackage(db, id, NOW) as ApplyPackage;
		expect(p).toMatchObject({ ready: true, answers: null, answersWaiting: true });
	});

	it('unapproved newest answers are waiting; no answers doc is not', async () => {
		const { db, mk } = await setup();
		const id = mk();
		version(db, id, 'resume');
		expect(applyPackage(db, id, NOW)?.answersWaiting).toBe(false);
		version(db, id, 'answers', false);
		expect(applyPackage(db, id, NOW)?.answersWaiting).toBe(true);
	});
});
