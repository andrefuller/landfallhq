import { describe, expect, it } from 'vitest';
import { threadApply } from '../../../shared/thread';
import { NORTHWIND_REVIEW, NORTHWIND_WITH_DOL } from './northwind-review';
import { defaultEdits, toApply } from './to-apply';

describe('toApply', () => {
	it('an interaction already logged starts unticked and is not sent', () => {
		const review = {
			...NORTHWIND_WITH_DOL,
			interactions: NORTHWIND_WITH_DOL.interactions.map((i, n) => ({
				...i,
				alreadyLogged: n === 0 ? true : undefined,
			})),
		};
		const body = toApply(review, defaultEdits(review));
		expect(body.interactions.map((i) => i.key)).toEqual(['m1', 'm2']);
	});

	it('with the Northwind review and default ticks: no agency, no rejection, no DOL, one interaction, the task', () => {
		const body = toApply(NORTHWIND_REVIEW, defaultEdits(NORTHWIND_REVIEW));
		expect(threadApply.safeParse(body).success).toBe(true);
		expect(body).not.toHaveProperty('agency');
		expect(body).not.toHaveProperty('rejection');
		expect(body.dol).toEqual([]);
		expect(body.interactions).toEqual([
			{
				key: 'm0',
				date: '2026-11-06',
				channel: 'linkedin',
				direction: 'inbound',
				summary: NORTHWIND_REVIEW.interactions[0]?.summary,
			},
		]);
		expect(body.task?.title).toContain('https://booking.example/jordan-lee/30min');
		expect(body.contact).toEqual({
			id: null,
			create: {
				name: 'Jordan Lee',
				title: 'Senior Talent Acquisition Sourcer',
				company: 'Northwind Ads',
				bookingUrl: 'https://booking.example/jordan-lee/30min',
			},
		});
		expect(body.employer).toEqual({ id: null, name: 'Northwind Ads' });
		expect(body.job).toMatchObject({ id: null, create: { title: expect.any(String) } });
		expect(body.jobRole).toBe('recruiter');
	});

	it('sends a DOL row only when it and its interaction are ticked', () => {
		const edits = defaultEdits(NORTHWIND_WITH_DOL);
		expect(toApply(NORTHWIND_WITH_DOL, edits).dol).toEqual([]);
		edits.ticks['dol:m1'] = true;
		edits.ticks['dol:m2'] = true;
		edits.ticks['ix:m2'] = false;
		const body = toApply(NORTHWIND_WITH_DOL, edits);
		expect(body.dol.map((d) => d.interactionKey)).toEqual(['m1']);
		expect(body.dol[0]).not.toHaveProperty('dateFlagged');
		expect(body.interactions[0]).not.toHaveProperty('kind');
		expect(threadApply.safeParse(body).success).toBe(true);
	});

	it('a DOL row is off once its message is edited to inbound; calls are unaffected', () => {
		const edits = defaultEdits(NORTHWIND_WITH_DOL);
		edits.ticks['dol:m1'] = true;
		edits.ticks['dol:m2'] = true;
		for (const i of edits.values.interactions) i.direction = 'inbound';
		const body = toApply(NORTHWIND_WITH_DOL, edits);
		expect(body.dol.map((d) => d.interactionKey)).toEqual(['m2']);
	});

	it('sends the job link only with both the contact and the job, and a new job only with its employer', () => {
		const edits = defaultEdits(NORTHWIND_REVIEW);
		edits.ticks.contact = false;
		expect(toApply(NORTHWIND_REVIEW, edits)).not.toHaveProperty('jobRole');
		edits.ticks.contact = true;
		edits.ticks.employer = false;
		const body = toApply(NORTHWIND_REVIEW, edits);
		expect(body).not.toHaveProperty('job');
		expect(body).not.toHaveProperty('jobRole');
	});

	it('puts a conflict into `set` only when they pick the message', () => {
		const review = {
			...NORTHWIND_REVIEW,
			contact: {
				existingId: 3,
				draft: { name: 'Jordan Lee', phone: '556', title: 'Sourcer' },
				fill: ['title' as const],
				conflicts: [{ field: 'phone', existing: '555', incoming: '556' }],
			},
		};
		const edits = defaultEdits(review);
		expect(toApply(review, edits).contact).toEqual({ id: 3, set: { title: 'Sourcer' } });
		edits.useIncoming['contact.phone'] = true;
		expect(toApply(review, edits).contact).toEqual({
			id: 3,
			set: { title: 'Sourcer', phone: '556' },
		});
	});

	it('appends notes to a matched job and sends a ticked rejection', () => {
		const review = {
			...NORTHWIND_REVIEW,
			job: { ...(NORTHWIND_REVIEW.job as NonNullable<typeof NORTHWIND_REVIEW.job>), existingId: 7 },
			rejection: true,
		};
		const edits = defaultEdits(review);
		expect(toApply(review, edits)).not.toHaveProperty('rejection');
		edits.ticks.rejection = true;
		const body = toApply(review, edits);
		expect(body.rejection).toBe(true);
		expect(body.job).toEqual({ id: 7, set: {}, appendNotes: review.job.notes });
	});
});
