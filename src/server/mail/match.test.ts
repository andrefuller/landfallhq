import { describe, expect, it } from 'vitest';
import { contact, draft, jobContact } from '../db/schema.js';
import { createJob, setStatus, statusByRole } from '../jobs/repo.js';
import { tempDb } from '../test/helpers.js';
import { mail } from '../test/mail.js';
import { companyKey, matchMessage } from './match.js';

const NOW = Date.UTC(2026, 10, 9, 12);

function setup() {
	const db = tempDb();
	const job = (company: string, website?: string, title = 'Staff Engineer') =>
		createJob(db, { company, website, title }, NOW).id;
	const person = (name: string, email: string, jobId?: number) => {
		const id = db.insert(contact).values({ name, email, createdAt: NOW }).returning().get().id;
		if (jobId) db.insert(jobContact).values({ jobId, contactId: id }).run();
		return id;
	};
	const close = (jobId: number) =>
		setStatus(db, jobId, statusByRole(db, 'rejected').id, 'manual', NOW);
	return { db, job, person, close };
}

const from = (email: string, name = 'Someone') => ({ from: { name, email } });

describe('matchMessage', () => {
	it('1. skips Promotions, Social and alert senders', () => {
		const s = setup();
		const acme = s.job('Acme', 'https://acme.com');
		s.person('Kim', 'kim@acme.com', acme);
		expect(matchMessage(s.db, mail({ labels: ['CATEGORY_PROMOTIONS'] }))).toBe('skip');
		expect(matchMessage(s.db, mail({ labels: ['CATEGORY_SOCIAL'] }))).toBe('skip');
		expect(matchMessage(s.db, mail(from('jobalerts-noreply@linkedin.com')))).toBe('skip');
	});

	it('2. a contact email on an open job, before the domain', () => {
		const s = setup();
		const acme = s.job('Acme', 'https://acme.com');
		const kim = s.person('Kim', 'Kim@Acme.com', acme);
		s.job('Acme Labs', 'https://acme.com', 'Other');
		expect(matchMessage(s.db, mail(from('kim@acme.com')))).toEqual({ jobId: acme, contactId: kim });
	});

	it('2. a contact on a closed job does not count', () => {
		const s = setup();
		const acme = s.job('Acme');
		s.person('Kim', 'kim@acme.com', acme);
		s.close(acme);
		expect(matchMessage(s.db, mail(from('kim@acme.com')))).toBe('skip');
	});

	it('3. the sender domain equals an open job company website domain (no www.)', () => {
		const s = setup();
		const acme = s.job('Acme', 'https://www.Acme.com/careers');
		expect(matchMessage(s.db, mail(from('pat@acme.com')))).toEqual({
			jobId: acme,
			contactId: null,
		});
	});

	it('3. links the sender when they are a contact on that job', () => {
		const s = setup();
		const acme = s.job('Acme', 'https://acme.com');
		s.close(s.job('Acme', 'https://acme.com', 'Old role'));
		const kim = s.person('Kim', 'kim@acme.com');
		s.db.insert(jobContact).values({ jobId: acme, contactId: kim }).run();
		expect(matchMessage(s.db, mail(from('kim@acme.com')))).toEqual({ jobId: acme, contactId: kim });
	});

	it('2. a contact found by one of their other addresses', () => {
		const s = setup();
		const acme = s.job('Acme');
		const kim = s.person('Kim', 'kim@gmail.com', acme);
		s.db
			.update(contact)
			.set({ otherEmails: ['kim@acme.com'] })
			.run();
		expect(matchMessage(s.db, mail(from('Kim@Acme.com')))).toEqual({ jobId: acme, contactId: kim });
	});

	it('3. a subdomain either way; never a lookalike or a shared mail domain', () => {
		const s = setup();
		const acme = s.job('Acme', 'https://acme.com');
		const globex = s.job('Globex', 'https://careers.globex.com');
		s.job('Freelance', 'https://gmail.com');
		expect(matchMessage(s.db, mail(from('pat@mail.acme.com')))).toEqual({
			jobId: acme,
			contactId: null,
		});
		expect(matchMessage(s.db, mail(from('hr@globex.com')))).toEqual({
			jobId: globex,
			contactId: null,
		});
		expect(matchMessage(s.db, mail(from('pat@notacme.com')))).toBe('skip');
		expect(matchMessage(s.db, mail(from('mom@gmail.com')))).toBe('skip');
	});

	it('a hiring-system website never matches its mail by domain (final review 7)', () => {
		const s = setup();
		s.job('Acme', 'https://boards.greenhouse.io/acme');
		s.job('Initech', 'acme.wd5.myworkday.com/careers');
		const globex = s.job('Globex');
		const m = mail({
			...from('no-reply@greenhouse.io', 'Hiring'),
			subject: 'Thank you for applying to Globex',
		});
		// By domain it would be Acme's; the hiring-system rule finds the company it names.
		expect(matchMessage(s.db, m)).toEqual({ jobId: globex, contactId: null });
		expect(matchMessage(s.db, mail(from('jobs@myworkday.com')))).toBe('unmatched');
	});

	it('two open jobs at the same company → unmatched', () => {
		const s = setup();
		s.job('Acme', 'https://acme.com');
		s.job('Acme', 'https://acme.com', 'Principal Engineer');
		expect(matchMessage(s.db, mail(from('pat@acme.com')))).toBe('unmatched');
	});

	it('4. a hiring system naming an open job company (legal suffix stripped)', () => {
		const s = setup();
		const acme = s.job('Acme, Inc.');
		s.job('Globex Corporation');
		const m = mail({
			...from('no-reply@us.greenhouse-mail.io', 'Acme Hiring'),
			subject: 'Thank you for applying to ACME',
		});
		expect(matchMessage(s.db, m)).toEqual({ jobId: acme, contactId: null });
		const inOpening = mail({
			...from('jobs@hire.lever.co'),
			subject: 'Your application',
			text: 'Thanks for applying to Globex! We will be in touch.',
		});
		expect(matchMessage(s.db, inOpening)).toMatchObject({ contactId: null });
	});

	it('4. a hiring system naming no known company is unmatched; past 500 characters is not read', () => {
		const s = setup();
		s.job('Acme');
		const unknown = mail({
			...from('no-reply@greenhouse.io'),
			subject: 'Thanks for applying to Initech',
		});
		expect(matchMessage(s.db, unknown)).toBe('unmatched');
		const late = mail({
			...from('no-reply@greenhouse.io'),
			subject: 'Your application',
			text: `${'x'.repeat(500)} Acme`,
		});
		expect(matchMessage(s.db, late)).toBe('unmatched');
	});

	it('4. whole words only: "Acme" is not in "Acmeville"', () => {
		const s = setup();
		s.job('Acme');
		const m = mail({ ...from('no-reply@greenhouse.io'), subject: 'Welcome to Acmeville' });
		expect(matchMessage(s.db, m)).toBe('unmatched');
	});

	it('nobody known → skip', () => {
		const s = setup();
		s.job('Acme', 'https://acme.com');
		expect(matchMessage(s.db, mail(from('mom@gmail.com')))).toBe('skip');
	});

	it('companyKey strips legal suffixes and punctuation', () => {
		expect(companyKey('Acme, Inc.')).toBe('acme');
		expect(companyKey('Globex Corporation')).toBe('globex');
		expect(companyKey('Initech LLC')).toBe('initech');
		expect(companyKey('The Co')).toBe('');
		expect(companyKey('X')).toBe('');
		expect(companyKey("Acme's")).toBe('acme');
		expect(companyKey('Close.io')).toBe('close io');
	});

	it('4. punctuation is a word break: "Acme\'s" and "(Acme)" name Acme (audit 7)', () => {
		const s = setup();
		const acme = s.job('Acme');
		for (const subject of ["Acme's Senior Engineer role", 'Your application (Acme)'])
			expect(matchMessage(s.db, mail({ ...from('no-reply@greenhouse.io'), subject }))).toEqual({
				jobId: acme,
				contactId: null,
			});
	});

	it('4. a company named by an everyday word matches only as a name, mid-sentence (audit 7)', () => {
		const s = setup();
		const close = s.job('Close');
		s.job('The Co');
		const gh = from('no-reply@greenhouse.io');
		const chore = mail({ ...gh, subject: 'Close out your application', text: 'Please close it.' });
		expect(matchMessage(s.db, chore)).toBe('unmatched');
		expect(matchMessage(s.db, mail({ ...gh, subject: 'Thank you for applying to Close' }))).toEqual(
			{ jobId: close, contactId: null },
		);
		// A stop-word name is never matched.
		expect(matchMessage(s.db, mail({ ...gh, subject: 'Thanks for applying to The Co' }))).toBe(
			'unmatched',
		);
	});

	it('5. a reply in the thread of one of their drafts matches that draft job', () => {
		const s = setup();
		const acme = s.job('Acme', 'https://acme.com');
		s.job('Globex', 'https://globex.com');
		s.db
			.insert(draft)
			.values({
				kind: 'follow_up',
				jobId: acme,
				state: 'sent',
				subject: 'Following up',
				body: 'Hello',
				gmailThreadId: 'thr-d',
				createdAt: NOW,
				updatedAt: NOW,
			})
			.run();
		const reply = mail({ ...from('sam@personal.example'), threadId: 'thr-d' });
		expect(matchMessage(s.db, reply)).toEqual({ jobId: acme, contactId: null });
		expect(matchMessage(s.db, mail({ ...from('sam@personal.example'), threadId: 'other' }))).toBe(
			'skip',
		);
		s.close(acme);
		expect(matchMessage(s.db, reply)).toBe('skip');
	});
});
