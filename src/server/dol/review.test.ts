import { describe, expect, it } from 'vitest';
import { storePostings } from '../alerts/matches.js';
import { dolActivity, dolReviewDismissed, mailMessage, match } from '../db/schema.js';
import { enableDol, tempDb } from '../test/helpers.js';
import { dismissReviewDay, reviewActivity, suggestReview } from './review.js';

const NOW = Date.UTC(2026, 10, 10, 15);

function dbWithDecidedMatch() {
	const db = tempDb();
	const mailId = db
		.insert(mailMessage)
		.values({
			gmailId: 'g1',
			threadId: 't',
			kind: 'alert',
			fromEmail: 'jobalerts-noreply@linkedin.com',
			date: NOW,
			state: 'done',
			createdAt: NOW,
		})
		.returning()
		.get().id;
	storePostings(
		db,
		[
			{
				title: 'A',
				company: 'Acme',
				location: 'Remote',
				url: 'https://www.linkedin.com/jobs/view/1',
				boardId: '1',
				source: 'linkedin',
			},
		],
		mailId,
		NOW,
	);
	db.update(match).set({ state: 'dismissed', decidedAt: NOW }).run();
	return db;
}

describe('DOL tracking off', () => {
	it('suggestReview writes nothing for a day with a dismissed match', () => {
		const db = dbWithDecidedMatch();
		suggestReview(db, NOW, NOW);
		expect(db.select().from(dolActivity).all()).toEqual([]);
	});

	it('dismissReviewDay writes nothing', () => {
		const db = tempDb();
		dismissReviewDay(db, '2026-11-10');
		expect(db.select().from(dolReviewDismissed).all()).toEqual([]);
	});

	it('both write once it is switched on', () => {
		const db = dbWithDecidedMatch();
		enableDol(db);
		suggestReview(db, NOW, NOW);
		expect(db.select().from(dolActivity).all()).toHaveLength(1);
		dismissReviewDay(db, '2026-11-10');
		expect(db.select().from(dolReviewDismissed).all()).toHaveLength(1);
	});
});

describe('the daily search suggestion names the leads saved', () => {
	it('lists up to three saved jobs, and says when none were a fit', () => {
		expect(reviewActivity(4, [])).toBe(
			'Searched job alerts and company job boards for leads in LandfallHQ: reviewed 4 job matches, none a fit to apply to',
		);
		const saved = [
			{ title: 'Designer', company: 'Acme' },
			{ title: 'Staff Designer', company: 'Globex' },
			{ title: 'Design Lead', company: 'Initech' },
			{ title: 'UX Lead', company: 'Hooli' },
		];
		expect(reviewActivity(9, saved)).toBe(
			'Searched job alerts and company job boards for leads in LandfallHQ: reviewed 9 job matches and saved 4 to apply to: Designer at Acme; Staff Designer at Globex; Design Lead at Initech; and 1 more',
		);
	});

	it('a day with a saved match names it', () => {
		const db = dbWithDecidedMatch();
		enableDol(db);
		db.update(match).set({ state: 'saved' }).run();
		suggestReview(db, NOW, NOW);
		expect(db.select().from(dolActivity).get()?.activity).toContain(
			'reviewed 1 job match and saved 1 to apply to: A at Acme',
		);
	});
});
