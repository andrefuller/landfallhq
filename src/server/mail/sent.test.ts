import { describe, expect, it } from 'vitest';
import { looksLikeDraft, mainlyThanks, similarSubject } from './sent.js';

describe('similarSubject', () => {
	it('is the same subject after Re:/Fwd:, case, punctuation and spaces', () => {
		expect(similarSubject('Re: RE: Fwd: Thank you, Kim!', 'thank you  kim')).toBe(true);
		expect(similarSubject('Fw: Following up', 'Following up.')).toBe(true);
	});

	it('passes an edited subject that keeps most of its words', () => {
		expect(similarSubject('Thank you for today', "Thank you for today's interview")).toBe(true);
	});

	it('fails an unrelated subject in the same thread', () => {
		expect(similarSubject('Thank you for today', 'Re: Quick question about the role')).toBe(false);
	});
});

describe('looksLikeDraft', () => {
	const d = {
		gmailThreadId: 't1',
		subject: 'Thank you for today',
		createdAt: 1000,
		openedAt: null as number | null,
	};
	const m = {
		threadId: 't1',
		to: ['kim@acme.com'],
		subject: 'Re: Thank you for today',
		date: 2000,
	};

	it('matches a similar subject in its thread, or to its recipient elsewhere', () => {
		expect(looksLikeDraft(m, d, [])).toBe(true);
		expect(looksLikeDraft({ ...m, threadId: 'other' }, d, ['kim@acme.com'])).toBe(true);
		expect(looksLikeDraft({ ...m, threadId: 'other' }, d, ['pat@acme.com'])).toBe(false);
	});

	it('never matches mail sent before the draft was made', () => {
		expect(looksLikeDraft({ ...m, date: 999 }, d, ['kim@acme.com'])).toBe(false);
	});

	it('takes another subject in its thread only once it was opened, and only after that', () => {
		const other = { ...m, subject: 'Quick question', date: 3000 };
		expect(looksLikeDraft(other, d, [])).toBe(false);
		expect(looksLikeDraft(other, { ...d, openedAt: 2500 }, [])).toBe(true);
		expect(looksLikeDraft(other, { ...d, openedAt: 3500 }, [])).toBe(false);
		// Not in its thread: the subject must still look like it.
		expect(
			looksLikeDraft({ ...other, threadId: 'x' }, { ...d, openedAt: 2500 }, ['kim@acme.com']),
		).toBe(false);
	});
});

describe('mainlyThanks (rule 4)', () => {
	it('a short thank-you counts, by its subject or its opening', () => {
		expect(
			mainlyThanks(
				'Today',
				'Hi Kim,\n\nThanks so much for the chat today. I enjoyed it.\n\nBest,\nRenée',
			),
		).toBe(true);
		expect(mainlyThanks('Thank you!', 'Great to meet the team.\n\nRenée')).toBe(true);
		expect(mainlyThanks('Today', 'Hi Kim, thank you for your time today.')).toBe(true);
		expect(mainlyThanks('Today', 'Hi Kim,\nThank you!\nIt was great to meet you.\nRenée')).toBe(
			true,
		);
		expect(
			mainlyThanks('Today', 'Hello Kim,\nIt was great to meet you. Thank you for the walkthrough.'),
		).toBe(true);
	});

	it('thanks only in the sign-off of a scheduling or question email does not count', () => {
		expect(
			mainlyThanks(
				'Re: Next steps',
				'Hi Kim,\n\nCould we move Thursday to 2pm? Let me know what works.\n\nThanks!\nRenée',
			),
		).toBe(false);
		expect(mainlyThanks('Re: Next steps', 'Could we move to Tuesday? Thanks!')).toBe(false);
		expect(mainlyThanks('Question', 'Hi Kim,\nIs the onsite in person?\n\nThank you,\nRenée')).toBe(
			false,
		);
	});

	it('a long email does not count, even opening with thanks', () => {
		const long = `Thanks for today. ${'We talked about many things in detail. '.repeat(25)}`;
		expect(mainlyThanks('Thank you', long)).toBe(false);
	});

	it('thanks in the quoted earlier thread does not count', () => {
		expect(
			mainlyThanks(
				'Re: Schedule',
				'Tuesday at 2pm works.\n\nOn Mon, Nov 9, 2026 at 10:00 AM Kim Lee <kim@acme.com> wrote:\n> Thank you for your time today!',
			),
		).toBe(false);
	});
});
