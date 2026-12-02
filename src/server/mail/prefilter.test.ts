import { describe, expect, it } from 'vitest';
import { contact } from '../db/schema.js';
import type { Deps } from '../http/context.js';
import { createJob } from '../jobs/repo.js';
import { createSecretStore } from '../secrets.js';
import { keyA, tempDb } from '../test/helpers.js';
import { mail } from '../test/mail.js';
import {
	HIRING_DOMAINS,
	HIRING_SUBJECT,
	isHiringSystem,
	JOB_SEARCH_WORDS,
	type PrefilterCtx,
	prefilter,
	prefilterCtx,
	sameDomain,
	senderDomain,
	websiteDomain,
} from './prefilter.js';

const ctx: PrefilterCtx = {
	own: new Set(['me@gmail.com', 'me@work.example']),
	alertSenders: new Set(['jobalerts-noreply@linkedin.com']),
	hiringDomains: ['greenhouse.io', 'greenhouse-mail.io', 'lever.co'],
	contactEmails: new Set(['kim@acme.com']),
	companyDomains: new Set(['acme.com']),
};

const skip = (reason: string) => ({ keep: false, reason });

describe('prefilter', () => {
	it('keeps a contact or a company domain in reply mode', () => {
		expect(prefilter(mail(), ctx, 'reply')).toEqual({ keep: true });
		const other = mail({ from: { name: 'Pat', email: 'pat@acme.com' } });
		expect(prefilter(other, ctx, 'reply')).toEqual({ keep: true });
	});

	it('1. Promotions and Social', () => {
		expect(prefilter(mail({ labels: ['CATEGORY_PROMOTIONS'] }), ctx, 'reply')).toEqual(
			skip('promotions'),
		);
		expect(prefilter(mail({ labels: ['INBOX', 'CATEGORY_SOCIAL'] }), ctx, 'audit')).toEqual(
			skip('social'),
		);
	});

	it('an alert sender', () => {
		const m = mail({ from: { name: 'LinkedIn', email: 'jobalerts-noreply@linkedin.com' } });
		expect(prefilter(m, ctx, 'sent')).toEqual(skip('alert_sender'));
	});

	it('2. a newsletter with List-Unsubscribe, a no-reply or notifications sender', () => {
		const news = mail({
			from: { name: 'Kim', email: 'kim@other.example' },
			headers: { 'list-unsubscribe': '<https://other.example/u>' },
		});
		expect(prefilter(news, ctx, 'reply')).toEqual(skip('newsletter'));
		for (const email of [
			'noreply@other.example',
			'no-reply@other.example',
			'notifications@other.example',
		])
			expect(prefilter(mail({ from: { name: '', email } }), ctx, 'reply')).toEqual(
				skip('no_reply'),
			);
	});

	it("2. a no-reply sender at an open job's company domain is kept; its newsletter is not (phase 2 #1)", () => {
		const m = mail({
			from: { name: 'Acme', email: 'no-reply@acme.com' },
			subject: 'Update on your application',
			text: 'We are not moving forward.',
		});
		expect(prefilter(m, ctx, 'reply')).toEqual({ keep: true });
		const sub = mail({
			from: { name: 'Acme', email: 'notifications@careers.acme.com' },
			subject: 'Your interview with Acme',
		});
		expect(prefilter(sub, ctx, 'reply')).toEqual({ keep: true });
		// The company's product notifications are not about hiring.
		const deploy = mail({
			from: { name: 'Acme', email: 'notifications@acme.com' },
			subject: 'Deployment failed for my-site',
			text: 'The build for my-site failed at 3:04 PM.',
		});
		expect(prefilter(deploy, ctx, 'reply')).toEqual(skip('no_reply'));
		// A rejection that only says "candidacy" still gets through.
		const candidacy = mail({
			from: { name: 'Acme', email: 'no-reply@acme.com' },
			subject: 'An update from Acme',
			text: 'We have decided not to proceed with your candidacy.',
		});
		expect(prefilter(candidacy, ctx, 'reply')).toEqual({ keep: true });
		const news = { ...m, headers: { 'list-unsubscribe': '<https://acme.com/u>' } };
		expect(prefilter(news, ctx, 'reply')).toEqual(skip('newsletter'));
	});

	it('2. a hiring system no-reply naming a company is kept (rule 2 exempts it)', () => {
		const m = mail({
			from: { name: 'Acme Hiring', email: 'no-reply@us.greenhouse-mail.io' },
			headers: { 'list-unsubscribe': '<x>' },
			subject: 'Thank you for applying to Acme',
		});
		expect(prefilter(m, ctx, 'reply')).toEqual({ keep: true });
		expect(prefilter(m, ctx, 'audit')).toEqual({ keep: true });
	});

	it('3. Google Calendar notices', () => {
		const m = mail({
			from: { name: 'Google Calendar', email: 'calendar-notification@google.com' },
		});
		expect(prefilter(m, ctx, 'reply')).toEqual(skip('calendar_notice'));
	});

	it('4. mail between their own addresses, and their own mail in reply mode', () => {
		const self = mail({ from: { name: 'Me', email: 'me@gmail.com' }, to: ['me@work.example'] });
		expect(prefilter(self, ctx, 'sent')).toEqual(skip('own_address'));
		const sent = mail({ from: { name: 'Me', email: 'me@gmail.com' }, to: ['kim@acme.com'] });
		expect(prefilter(sent, ctx, 'reply')).toEqual(skip('own_address'));
		expect(prefilter(sent, ctx, 'sent')).toEqual({ keep: true });
	});

	it('5. reply mode: an unknown personal sender with no job', () => {
		const m = mail({ from: { name: 'Mom', email: 'mom@gmail.com' }, subject: 'Your interview!' });
		expect(prefilter(m, ctx, 'reply')).toEqual(skip('unknown_sender'));
	});

	it('6. sent and audit: a known contact recipient, or job-search words in the subject or opening', () => {
		const me = { name: 'Me', email: 'me@gmail.com' };
		expect(prefilter(mail({ from: me, to: ['kim@acme.com'] }), ctx, 'sent')).toEqual({
			keep: true,
		});
		const friend = mail({ from: me, to: ['friend@x.com'], subject: 'Dinner', text: 'Tuesday?' });
		expect(prefilter(friend, ctx, 'sent')).toEqual(skip('no_job_words'));
		const applied = { ...friend, subject: 'Following up on my application' };
		expect(prefilter(applied, ctx, 'sent')).toEqual({ keep: true });
		const opening = { ...friend, text: `${'x '.repeat(200)}I applied for the role` };
		expect(prefilter(opening, ctx, 'audit')).toEqual({ keep: true });
		const late = { ...friend, text: `${'x'.repeat(500)} I applied for the role` };
		expect(prefilter(late, ctx, 'audit')).toEqual(skip('no_job_words'));
	});

	it('exports the job-search and hiring-system subject words (Ruling 2)', () => {
		expect(JOB_SEARCH_WORDS.test('Thank you for your time')).toBe(true);
		expect(JOB_SEARCH_WORDS.test('Dinner')).toBe(false);
		expect(HIRING_SUBJECT.test('Application received')).toBe(true);
		expect(HIRING_SUBJECT.test('Our newsletter')).toBe(false);
	});

	it('company domains match equal or subdomain either way, never a lookalike', () => {
		const at = (email: string) => prefilter(mail({ from: { name: 'X', email } }), ctx, 'reply');
		expect(at('pat@mail.acme.com')).toEqual({ keep: true });
		const careers = { ...ctx, companyDomains: new Set(['careers.acme.com']) };
		expect(
			prefilter(mail({ from: { name: 'X', email: 'pat@acme.com' } }), careers, 'reply'),
		).toEqual({
			keep: true,
		});
		expect(at('pat@notacme.com')).toEqual(skip('unknown_sender'));
		expect(sameDomain('acme.com', 'notacme.com')).toBe(false);
		expect(sameDomain('', 'acme.com')).toBe(false);
	});

	it('websiteDomain ignores shared mail and hosting domains', () => {
		expect(websiteDomain('https://www.acme.com/careers')).toBe('acme.com');
		for (const d of ['gmail.com', 'linkedin.com', 'github.com', 'proton.me', 'www.google.com'])
			expect(websiteDomain(`https://${d}/x`)).toBe('');
		expect(websiteDomain('acme.io')).toBe('acme.io');
	});

	it('websiteDomain covers subdomains of shared domains and refuses a public suffix', () => {
		expect(websiteDomain('https://sites.google.com/view/acme')).toBe('');
		expect(websiteDomain('https://acme.github.io')).toBe('');
		expect(websiteDomain('co.uk')).toBe('');
		expect(websiteDomain('https://www.com.au')).toBe('');
		expect(websiteDomain('https://com')).toBe('');
		expect(websiteDomain('https://acme.co.uk/jobs')).toBe('acme.co.uk');
		expect(websiteDomain('notgoogle.com')).toBe('notgoogle.com');
	});

	it('websiteDomain ignores hiring systems and their subdomains (final review 7)', () => {
		for (const w of [
			'https://boards.greenhouse.io/acme',
			'acme.wd5.myworkday.com/careers',
			'https://jobs.lever.co/acme',
			'https://jobs.ashbyhq.com/acme',
			'https://greenhouse.io',
		])
			expect(websiteDomain(w)).toBe('');
		expect(websiteDomain('https://notgreenhouse.io')).toBe('notgreenhouse.io');
	});

	it("prefilterCtx includes contacts' other addresses and skips shared company domains", () => {
		const db = tempDb();
		const deps = { db, secrets: createSecretStore(db, keyA) } as unknown as Deps;
		db.insert(contact)
			.values({ name: 'Pat', email: 'pat@gmail.com', otherEmails: ['Pat@Acme.com'], createdAt: 1 })
			.run();
		createJob(db, { company: 'Freelance', website: 'https://gmail.com', title: 'Eng' }, 1);
		createJob(db, { company: 'Acme', website: 'https://acme.com', title: 'Eng' }, 1);
		const c = prefilterCtx(deps);
		expect([...c.contactEmails].sort()).toEqual(['pat@acme.com', 'pat@gmail.com']);
		expect([...c.companyDomains]).toEqual(['acme.com']);
	});

	it('a Workable rejection is hiring-system mail, not an unknown sender (audit 11)', () => {
		const m = mail({
			from: { name: 'Acme', email: 'noreply@candidates.workablemail.com' },
			subject: 'Your application to Acme',
		});
		expect(prefilter(m, { ...ctx, hiringDomains: HIRING_DOMAINS }, 'reply')).toEqual({
			keep: true,
		});
		expect(isHiringSystem('jobs@acme.applytojob.com')).toBe(true);
		expect(websiteDomain('https://acme.breezy.hr')).toBe('');
	});

	it('job boards, social sites and hosting roots never identify a company (audit 12)', () => {
		for (const w of [
			'https://www.indeed.com/cmp/acme',
			'glassdoor.com/Overview/acme',
			'https://x.com/acme',
			'https://wellfound.com/company/acme',
			'https://acme.webflow.io',
			'https://acme.substack.com',
			'https://acme.notion.site/jobs',
			'acme.vercel.app',
		])
			expect(websiteDomain(w)).toBe('');
		const site = websiteDomain('https://acme.webflow.io');
		for (const sender of ['webflow.io', 'other-co.webflow.io'])
			expect(sameDomain(site, sender)).toBe(false);
	});

	it('senderDomain', () => {
		expect(senderDomain('Kim@Mail.Acme.com')).toBe('mail.acme.com');
		expect(senderDomain('bad')).toBe('');
	});
});
