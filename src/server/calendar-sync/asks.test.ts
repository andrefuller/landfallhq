import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { calendarAsk, interview } from '../db/schema.js';
import { createInterview } from '../interviews/create.js';
import { DAY, draftDeps, NOW, seedJob } from '../test/drafts.js';
import { confirmAsk, dismissAsk, listAsks } from './asks.js';

const TZ = 'America/New_York';
const AT = '2026-11-12T19:00:00.000Z';

function setup() {
	const d = draftDeps();
	d.deps.now = () => NOW;
	const j = seedJob(d.db);
	const ask = (o: Partial<typeof calendarAsk.$inferInsert> = {}) =>
		d.db
			.insert(calendarAsk)
			.values({
				kind: 'add_round',
				eventId: 'rec',
				jobId: j.id,
				title: 'Acme phone screen',
				startsAt: AT,
				durationMin: 30,
				createdAt: NOW,
				...o,
			})
			.returning()
			.get();
	const rounds = () => d.db.select().from(interview).all();
	const state = (id: number) =>
		d.db.select().from(calendarAsk).where(eq(calendarAsk.id, id)).get()?.state;
	return { ...d, j, ask, rounds, state };
}

describe('calendar asks', () => {
	it('lists an open "Add round?" with its job, and hides one already past', () => {
		const s = setup();
		s.ask();
		s.ask({ eventId: 'old', startsAt: new Date(NOW - DAY).toISOString() });
		expect(listAsks(s.db, NOW)).toEqual([
			expect.objectContaining({
				kind: 'add_round',
				title: 'Acme phone screen',
				startsAt: AT,
				durationMin: 30,
				round: null,
				job: expect.objectContaining({ id: s.j.id, company: 'Acme', title: 'Staff Engineer' }),
			}),
		]);
	});

	it('confirming "Add round?" adds the round, linked to the invite and never pushed as a new event', () => {
		const s = setup();
		const a = s.ask();
		expect(confirmAsk(s.deps, a.id)).toBe('ok');
		const [iv] = s.rounds();
		expect(iv).toMatchObject({
			jobId: s.j.id,
			kind: 'phone_screen',
			startsAt: AT,
			durationMin: 30,
			calendarEventId: 'rec',
			calendarOwned: false,
			calendarDirty: false,
		});
		expect(s.state(a.id)).toBe('confirmed');
		expect(listAsks(s.db, NOW)).toEqual([]);
		// Answered once: a second confirm adds nothing.
		expect(confirmAsk(s.deps, a.id)).toBe('conflict');
		expect(s.rounds()).toHaveLength(1);
	});

	it('an invite another round already follows is not offered again', () => {
		const s = setup();
		const a = s.ask();
		const iv = s.db.transaction((tx) =>
			createInterview(tx, s.j.id, { kind: 'other', startsAt: AT, durationMin: 60 }, NOW, TZ),
		);
		s.db.update(interview).set({ calendarEventId: 'rec' }).where(eq(interview.id, iv.id)).run();
		expect(listAsks(s.db, NOW)).toEqual([]);
		expect(confirmAsk(s.deps, a.id)).toBe('conflict');
		expect(s.rounds()).toHaveLength(1);
	});

	it('"Was Round 1 cancelled?": Yes cancels the round; it leaves the list once answered', () => {
		const s = setup();
		const iv = s.db.transaction((tx) =>
			createInterview(tx, s.j.id, { kind: 'other', startsAt: AT, durationMin: 60 }, NOW, TZ),
		);
		s.db
			.update(interview)
			.set({ calendarEventId: 'rec', calendarDirty: false })
			.where(eq(interview.id, iv.id))
			.run();
		const a = s.ask({ kind: 'cancelled', interviewId: iv.id, startsAt: AT, durationMin: 60 });
		expect(listAsks(s.db, NOW)).toEqual([expect.objectContaining({ kind: 'cancelled', round: 1 })]);
		expect(confirmAsk(s.deps, a.id)).toBe('ok');
		// Cancelled like an edit in the app: the next sync unlinks the invite.
		expect(s.rounds()[0]).toMatchObject({ outcome: 'cancelled', calendarDirty: true });
		expect(listAsks(s.db, NOW)).toEqual([]);
	});

	it('a "cancelled?" ask for a round you already changed is no longer shown', () => {
		const s = setup();
		const iv = s.db.transaction((tx) =>
			createInterview(tx, s.j.id, { kind: 'other', startsAt: AT, durationMin: 60 }, NOW, TZ),
		);
		s.db.update(interview).set({ outcome: 'cancelled' }).where(eq(interview.id, iv.id)).run();
		s.ask({ kind: 'cancelled', interviewId: iv.id });
		expect(listAsks(s.db, NOW)).toEqual([]);
	});

	it('No dismisses it and changes nothing', () => {
		const s = setup();
		const a = s.ask();
		expect(dismissAsk(s.db, a.id, NOW)).toBe('ok');
		expect(s.state(a.id)).toBe('dismissed');
		expect(s.rounds()).toEqual([]);
		expect(dismissAsk(s.db, a.id, NOW)).toBe('conflict');
		expect(dismissAsk(s.db, 999, NOW)).toBe('not_found');
	});
});
