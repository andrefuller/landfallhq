import { describe, expect, it } from 'vitest';
import type { InterviewRow } from '../../../shared/api';
import { durationLabel, nextRoundId, roundWhen } from './round-when';

const opts = { locale: 'en-US', timeZone: 'America/New_York' };
const now = Date.parse('2026-11-11T12:00:00Z');

describe('roundWhen', () => {
	it('shows weekday, date, start and end, and length, with no year this year', () => {
		expect(roundWhen('2026-11-11T06:31:00Z', 45, now, opts)).toBe(
			'Wed, Nov 11 · 1:31 – 2:16 AM (45 min)',
		);
	});

	it('shows the year when the round is in another year', () => {
		expect(roundWhen('2027-01-05T15:00:00Z', 60, now, opts)).toBe(
			'Tue, Jan 5, 2027 · 10:00 – 11:00 AM (1 h)',
		);
	});

	it('keeps both AM and PM when the round crosses noon', () => {
		expect(roundWhen('2026-11-09T16:30:00Z', 90, now, opts)).toBe(
			'Mon, Nov 9 · 11:30 AM – 1:00 PM (1 h 30 min)',
		);
	});
});

describe('durationLabel', () => {
	it.each([
		[30, '30 min'],
		[60, '1 h'],
		[75, '1 h 15 min'],
		[120, '2 h'],
	])('%i minutes reads %s', (min, label) => {
		expect(durationLabel(min)).toBe(label);
	});
});

describe('nextRoundId', () => {
	const r = (id: number, startsAt: string, outcome: InterviewRow['outcome'] = 'pending') =>
		({ id, startsAt, outcome }) as InterviewRow;

	it('picks the soonest round still to come', () => {
		expect(
			nextRoundId(
				[r(1, '2026-11-05T17:00:00Z'), r(3, '2026-11-20T17:00:00Z'), r(2, '2026-11-14T17:00:00Z')],
				now,
			),
		).toBe(2);
	});

	it('skips cancelled rounds and returns null when none is ahead', () => {
		expect(
			nextRoundId([r(1, '2026-11-05T17:00:00Z'), r(2, '2026-11-14T17:00:00Z', 'cancelled')], now),
		).toBeNull();
	});
});
