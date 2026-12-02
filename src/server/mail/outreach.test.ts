import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Generate } from '../ai/run.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { loadConfig } from '../config.js';
import { contact, interaction, job, jobContact, mailMessage } from '../db/schema.js';
import { gmailClient } from '../google/gmail.js';
import type { Deps } from '../http/context.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { fixture, rawMessage } from '../test/eml.js';
import { fakeHttp } from '../test/fake-google.js';
import { keyA, mailOnOllama, tempDb } from '../test/helpers.js';
import { mail } from '../test/mail.js';
import {
	addOutreach,
	inmailBody,
	isInMail,
	linkedInThread,
	NOT_JOB,
	NOT_OUTREACH,
	OUTREACH_SYSTEM,
	outreachOutput,
	outreachVia,
	readOutreach,
	restoreOutreach,
	storeOutreach,
} from './outreach.js';
import type { PrefilterCtx } from './prefilter.js';

const NOW = Date.UTC(2026, 10, 10, 12);
const TZ = 'America/New_York';

const ctx: PrefilterCtx = {
	own: new Set(['me@gmail.com']),
	alertSenders: new Set(['jobalerts-noreply@linkedin.com']),
	hiringDomains: ['greenhouse.io', 'lever.co'],
	contactEmails: new Set(['kim@acme.com']),
	companyDomains: new Set(['acme.com']),
};

/** The committed InMail fixture as gmail.get gives it, labelled the way Gmail files it. */
async function inmail(labels = ['INBOX', 'CATEGORY_SOCIAL']) {
	const { http } = fakeHttp(() =>
		rawMessage(fixture('linkedin-inmail.eml'), { id: 'in1', labelIds: labels }),
	);
	return gmailClient(http).get('in1');
}

const cold = (o: Parameters<typeof mail>[0] = {}) =>
	mail({
		from: { name: 'Pat Doe', email: 'pat@talentfirm.example' },
		subject: 'Staff Engineer opportunity',
		text: 'Hi Renée, I came across your profile and I am recruiting for a Staff Engineer role at Globex.',
		...o,
	});

describe('outreachVia', () => {
	it('an InMail is outreach even under Social with an unsubscribe header', async () => {
		const m = await inmail();
		expect(isInMail(m)).toBe(true);
		expect(m.headers['list-unsubscribe']).toBeDefined();
		expect(outreachVia(m, ctx)).toBe('linkedin');
	});

	it('the InMail class header counts only from linkedin.com', () => {
		const spoof = mail({
			from: { name: 'X', email: 'x@evil.example' },
			headers: { 'x-linkedin-class': 'INMAIL' },
			subject: 'hello',
			text: 'nothing here',
		});
		expect(isInMail(spoof)).toBe(false);
		const other = mail({
			from: { name: 'LinkedIn', email: 'messages-noreply@linkedin.com' },
			headers: { 'x-linkedin-class': 'MSG' },
			subject: 'You have a new message about an opportunity',
		});
		expect(outreachVia(other, ctx)).toBeNull();
	});

	it('a direct cold email from an unknown sender with recruiting words is outreach', () => {
		expect(outreachVia(cold(), ctx)).toBe('email');
		expect(
			outreachVia(
				cold({ subject: 'Quick question', text: "We're hiring a senior engineer. Interested?" }),
				ctx,
			),
		).toBe('email');
	});

	it('skips mail without outreach words, newsletters, no-reply, promotions, hiring systems and their own', () => {
		expect(
			outreachVia(cold({ subject: 'Lunch?', text: 'Want to grab lunch Friday?' }), ctx),
		).toBeNull();
		expect(outreachVia(cold({ headers: { 'list-unsubscribe': '<x>' } }), ctx)).toBeNull();
		expect(
			outreachVia(cold({ from: { name: 'J', email: 'noreply@jobs.example' } }), ctx),
		).toBeNull();
		expect(outreachVia(cold({ labels: ['INBOX', 'CATEGORY_PROMOTIONS'] }), ctx)).toBeNull();
		expect(outreachVia(cold({ from: { name: 'G', email: 'a@greenhouse.io' } }), ctx)).toBeNull();
		expect(outreachVia(cold({ from: { name: 'Me', email: 'me@gmail.com' } }), ctx)).toBeNull();
		expect(outreachVia(cold({ labels: ['SENT'] }), ctx)).toBeNull();
	});

	it("keeps sequencing-tool mail with an unsubscribe header when the subject is plainly a recruiter's", () => {
		const seq = (subject: string) =>
			cold({ subject, headers: { 'list-unsubscribe': '<https://app.gem.com/unsub/x>' } });
		expect(outreachVia(seq('Recruiting for a Staff Engineer role at Globex'), ctx)).toBe('email');
		expect(outreachVia(seq('Your background + a Staff role at Globex'), ctx)).toBe('email');
		expect(outreachVia(seq('Role at Globex: Staff Engineer'), ctx)).toBe('email');
		// Words sales mail uses too stay out with an unsubscribe header.
		expect(outreachVia(seq('A new opportunity for your team'), ctx)).toBeNull();
		expect(outreachVia(seq("We're hiring! Join our webinar"), ctx)).toBeNull();
	});
});

describe('outreachVia: two signals', () => {
	const direct = (subject: string, text: string, o: Parameters<typeof mail>[0] = {}) =>
		cold({ subject, text, ...o });

	it('turns down the two real non-job messages the AI was reading', () => {
		// An Avis account statement: "your profile" in "View your profile today".
		const avis = direct(
			'Your Avis account statement',
			'Your November statement is ready. View your profile today to see your rentals and points.',
			{ from: { name: 'Avis', email: 'statements@e.avis.com' } },
		);
		// A Medicare-kit spam: "opportunity" in "the unique opportunity to receive…".
		const medicare = direct(
			'Your new Medicare Kit',
			'You have the unique opportunity to receive a completely new Medicare Kit at no cost.',
			{ from: { name: 'Benefits Desk', email: 'desk@benefits-offers.example' } },
		);
		expect(outreachVia(avis, ctx)).toBeNull();
		expect(outreachVia(medicare, ctx)).toBeNull();
	});

	it('a strong word passes alone', () => {
		expect(outreachVia(direct('Hello', 'I recruit for a few startups. Got a minute?'), ctx)).toBe(
			'email',
		);
		expect(outreachVia(direct('Quick chat', 'Are you open to new things?'), ctx)).toBe('email');
		expect(outreachVia(direct('Hi', 'I work in talent acquisition at Globex.'), ctx)).toBe('email');
	});

	it('a weak word passes with a job word, in the subject or the opening', () => {
		expect(
			outreachVia(
				direct(
					'Hello Renée',
					"I came across your profile and think you'd be a great fit for a Staff Engineer role at Acme.",
				),
				ctx,
			),
		).toBe('email');
		expect(outreachVia(direct('Hiring', "We're hiring a senior engineer."), ctx)).toBe('email');
		expect(outreachVia(direct('Developer opportunity', 'Have a minute this week?'), ctx)).toBe(
			'email',
		);
	});

	it('a weak word alone is turned down', () => {
		expect(
			outreachVia(direct('An opportunity', 'A great opportunity awaits you.'), ctx),
		).toBeNull();
		expect(outreachVia(direct('Hi', 'We are hiring! Come to our open house.'), ctx)).toBeNull();
		expect(outreachVia(direct('Update', 'Please update your profile.'), ctx)).toBeNull();
	});

	it("Updates and Forums mail is turned down unless the subject is plainly a recruiter's", () => {
		for (const label of ['CATEGORY_UPDATES', 'CATEGORY_FORUMS']) {
			const labels = ['INBOX', label];
			expect(outreachVia(cold({ labels }), ctx)).toBeNull();
			expect(
				outreachVia(
					cold({ labels, subject: 'Recruiting for a Staff Engineer role at Globex' }),
					ctx,
				),
			).toBe('email');
		}
	});

	it("bulk headers turn it down unless the subject is plainly a recruiter's", () => {
		for (const headers of [
			{ precedence: 'bulk' },
			{ precedence: 'list' },
			{ precedence: 'Junk' },
			{ 'list-id': '<news.example.com>' },
			{ 'feedback-id': '123:campaign:esp' },
		]) {
			expect(outreachVia(cold({ headers }), ctx)).toBeNull();
			expect(outreachVia(cold({ headers, subject: 'Role at Globex: Staff Engineer' }), ctx)).toBe(
				'email',
			);
		}
		// Ordinary precedence is not bulk.
		expect(outreachVia(cold({ headers: { precedence: 'first-class' } }), ctx)).toBe('email');
	});

	it('an InMail is unaffected by the categories and bulk headers', async () => {
		const m = await inmail(['INBOX', 'CATEGORY_UPDATES']);
		expect(
			outreachVia({ ...m, headers: { ...m.headers, precedence: 'bulk', 'list-id': '<x>' } }, ctx),
		).toBe('linkedin');
	});
});

describe('InMail text', () => {
	it('keeps the message between the Reply link and the footer, and the thread link', async () => {
		const m = await inmail();
		const body = inmailBody(m.text);
		expect(body.startsWith('Hi Test,')).toBe(true);
		expect(body.endsWith('Senior Recruiter at Example Staffing')).toBe(true);
		expect(body).not.toMatch(/Unsubscribe|LinkedIn Corporation/);
		expect(linkedInThread(m.text)).toBe(
			'https://www.linkedin.com/messaging/thread/2-EXAMPLETHREAD==/',
		);
	});

	it('the conversation link drops a tracking query or fragment', () => {
		expect(
			linkedInThread('Reply https://www.linkedin.com/messaging/thread/2-ABC==/?lipi=x&trk=y more'),
		).toBe('https://www.linkedin.com/messaging/thread/2-ABC==/');
		expect(linkedInThread('https://www.linkedin.com/messaging/thread/2-ABC==/#top')).toBe(
			'https://www.linkedin.com/messaging/thread/2-ABC==/',
		);
	});

	it('the conversation link is only ever an https LinkedIn messaging link', () => {
		expect(
			linkedInThread('javascript:alert(1) http://www.linkedin.com/messaging/thread/2-A/'),
		).toBe(null);
		expect(
			linkedInThread('javascript:alert(1)//https://www.linkedin.com/messaging/thread/2-A/'),
		).toBe('https://www.linkedin.com/messaging/thread/2-A/');
	});

	it('falls back to the whole text when the shape is different', () => {
		expect(inmailBody('  Just a note.  ')).toBe('Just a note.');
		expect(linkedInThread('no link')).toBeNull();
	});
});

function setup(output: unknown) {
	const db = tempDb();
	mailOnOllama(db);
	let calls = 0;
	const generate: Generate = async () => {
		calls++;
		return { output, inputTokens: 1, outputTokens: 1 };
	};
	const deps: Deps = {
		db,
		config: loadConfig({ LANDFALL_SECRET_KEY: keyA.toString('base64') }),
		secrets: createSecretStore(db, keyA),
		limiter: createLoginLimiter(),
		now: () => NOW,
		generate,
		providerFetch: (async () =>
			new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }))) as typeof fetch,
	};
	const row = (id: number) => db.select().from(mailMessage).where(eq(mailMessage.id, id)).get();
	return { db, deps, row, calls: () => calls };
}

const read = {
	isOutreach: true,
	jobRelated: true,
	summary: 'A recruiter asks about a frontend-leaning role.',
	company: 'Initech',
	role: 'Senior Full Stack Engineer',
	agency: 'Example Staffing',
	recruiterTitle: 'Senior Recruiter',
};

describe('readOutreach', () => {
	it('stores what is quoted and drops a company the message never names', async () => {
		const s = setup(read);
		const id = storeOutreach(s.db, await inmail(), 'linkedin', NOW);
		if (id === null) throw new Error('not stored');
		expect(await readOutreach(s.deps, id)).toEqual({ result: 'new', read: true });
		expect(s.row(id)).toMatchObject({
			state: 'new',
			summary: read.summary,
			extract: {
				via: 'linkedin',
				link: 'https://www.linkedin.com/messaging/thread/2-EXAMPLETHREAD==/',
				company: '',
				role: 'Senior Full Stack Engineer',
				agency: 'Example Staffing',
				recruiterTitle: 'Senior Recruiter',
			},
		});
		// Stored once: the same message again is a no-op.
		expect(storeOutreach(s.db, await inmail(), 'linkedin', NOW)).toBeNull();
	});

	it('a company or role too short to mean anything ("Inc", "IC") is not kept', async () => {
		const s = setup({ ...read, company: 'Inc', role: 'IC' });
		const id = storeOutreach(
			s.db,
			cold({ text: 'Hi, Globex Inc is hiring an IC for a Staff Engineer role.' }),
			'email',
			NOW,
		);
		if (id === null) throw new Error('not stored');
		await readOutreach(s.deps, id);
		expect(s.row(id)?.extract).toMatchObject({ company: '', role: '' });
	});

	it('a short real name is kept (IBM, CTO)', async () => {
		const s = setup({ ...read, company: 'IBM', role: 'CTO' });
		const id = storeOutreach(
			s.db,
			cold({ text: 'Hi, IBM is looking for a CTO for a new group.' }),
			'email',
			NOW,
		);
		if (id === null) throw new Error('not stored');
		await readOutreach(s.deps, id);
		expect(s.row(id)?.extract).toMatchObject({ company: 'IBM', role: 'CTO' });
	});

	it('job mail the AI says is not outreach is ignored as not outreach, so it can be moved back', async () => {
		const s = setup({ ...read, isOutreach: false });
		const id = storeOutreach(s.db, cold(), 'email', NOW);
		if (id === null) throw new Error('not stored');
		expect((await readOutreach(s.deps, id)).result).toBe('ignored');
		expect(s.row(id)).toMatchObject({ state: 'ignored', signal: NOT_OUTREACH });
		expect(restoreOutreach(s.db, id)).toBe(true);
	});

	it('mail that is not about jobs at all is hidden as not job mail, and can still be moved back', async () => {
		const s = setup({ ...read, isOutreach: false, jobRelated: false });
		const id = storeOutreach(s.db, cold(), 'email', NOW);
		if (id === null) throw new Error('not stored');
		expect((await readOutreach(s.deps, id)).result).toBe('ignored');
		expect(s.row(id)).toMatchObject({ state: 'ignored', signal: NOT_JOB });
		// From Settings → Google, Hidden mail, when the AI got it wrong.
		expect(restoreOutreach(s.db, id)).toBe(true);
		expect(s.row(id)).toMatchObject({ state: 'new', signal: null });
	});

	it('the schema and the prompt ask whether it is job-related', () => {
		expect(outreachOutput.shape.jobRelated).toBeDefined();
		expect(outreachOutput.safeParse({ ...read, jobRelated: undefined }).success).toBe(false);
		expect(OUTREACH_SYSTEM).toContain(
			'jobRelated: true when the message is about jobs, hiring or careers at all',
		);
	});

	it('an answer that fails the schema leaves it pending with the error', async () => {
		const s = setup({ nope: 1 });
		const id = storeOutreach(s.db, cold(), 'email', NOW);
		if (id === null) throw new Error('not stored');
		expect(await readOutreach(s.deps, id)).toEqual({ result: 'pending', read: true });
		expect(s.row(id)).toMatchObject({ state: 'pending' });
		expect(s.row(id)?.error).toBeTruthy();
	});
});

describe('addOutreach', () => {
	it('creates the job, the recruiter on it, and a LinkedIn interaction; only once', async () => {
		const s = setup(read);
		const id = storeOutreach(s.db, await inmail(), 'linkedin', NOW);
		if (id === null) throw new Error('not stored');
		await readOutreach(s.deps, id);
		const made = addOutreach(
			s.db,
			id,
			{ company: 'Dental Co', title: 'Senior Full Stack Engineer' },
			TZ,
			NOW,
		);
		if (!made) throw new Error('not added');
		expect(s.db.select().from(job).where(eq(job.id, made.jobId)).get()).toMatchObject({
			title: 'Senior Full Stack Engineer',
			source: 'LinkedIn InMail',
			sourceUrl: 'https://www.linkedin.com/messaging/thread/2-EXAMPLETHREAD==/',
		});
		expect(s.db.select().from(contact).where(eq(contact.id, made.contactId)).get()).toMatchObject({
			name: 'Kim Example',
			title: 'Senior Recruiter',
			company: 'Example Staffing',
			email: null,
		});
		expect(s.db.select().from(jobContact).all()).toEqual([
			{ jobId: made.jobId, contactId: made.contactId, role: 'recruiter' },
		]);
		expect(s.db.select().from(interaction).all()).toMatchObject([
			{
				jobId: made.jobId,
				kind: 'message',
				channel: 'linkedin',
				direction: 'inbound',
				date: '2026-11-06',
			},
		]);
		expect(s.row(id)).toMatchObject({
			state: 'done',
			jobId: made.jobId,
			contactId: made.contactId,
		});
		expect(addOutreach(s.db, id, { company: 'Dental Co', title: 'X' }, TZ, NOW)).toBeNull();
		expect(s.db.select().from(job).all()).toHaveLength(1);
	});

	it('links the new recruiter to their company, so the contact shows its logo', async () => {
		// No agency named: the recruiter is at the hiring company, made with the job.
		const s = setup({ ...read, agency: '' });
		const id = storeOutreach(s.db, await inmail(), 'linkedin', NOW);
		if (id === null) throw new Error('not stored');
		await readOutreach(s.deps, id);
		const made = addOutreach(s.db, id, { company: 'Dental Co', title: 'Engineer' }, TZ, NOW);
		if (!made) throw new Error('not added');
		const j = s.db.select().from(job).where(eq(job.id, made.jobId)).get();
		expect(s.db.select().from(contact).where(eq(contact.id, made.contactId)).get()).toMatchObject({
			company: 'Dental Co',
			companyId: j?.companyId,
		});

		// An agency they already have is linked too.
		const t = setup(read);
		const agency = createJob(t.db, { company: 'Example Staffing', title: 'Other' }, NOW).companyId;
		const id2 = storeOutreach(t.db, await inmail(), 'linkedin', NOW);
		if (id2 === null) throw new Error('not stored');
		await readOutreach(t.deps, id2);
		const made2 = addOutreach(t.db, id2, { company: 'Dental Co', title: 'Engineer' }, TZ, NOW);
		expect(
			t.db
				.select()
				.from(contact)
				.where(eq(contact.id, made2?.contactId ?? 0))
				.get()?.companyId,
		).toBe(agency);
	});

	it('a direct email reuses the contact with that address and an existing company', () => {
		const s = setup(read);
		const existing = createJob(s.db, { company: 'Globex', title: 'Other role' }, NOW);
		const kim = s.db
			.insert(contact)
			.values({ name: 'Pat D.', email: 'pat@talentfirm.example', createdAt: NOW })
			.returning({ id: contact.id })
			.get().id;
		const id = storeOutreach(s.db, cold(), 'email', NOW);
		if (id === null) throw new Error('not stored');
		s.db.update(mailMessage).set({ state: 'new' }).where(eq(mailMessage.id, id)).run();
		const made = addOutreach(s.db, id, { company: 'globex', title: 'Staff Engineer' }, TZ, NOW);
		expect(made?.contactId).toBe(kim);
		const j = s.db
			.select()
			.from(job)
			.where(eq(job.id, made?.jobId ?? 0))
			.get();
		expect(j).toMatchObject({
			companyId: existing.companyId,
			source: 'Recruiter email',
			sourceUrl: null,
		});
		expect(s.db.select().from(interaction).all()).toMatchObject([
			{ kind: 'email', channel: 'email' },
		]);
	});
});
