import { describe, expect, it } from 'vitest';
import {
	addDays,
	dateIn,
	daysBetween,
	deadlineState,
	isTimeZone,
	todayIn,
	weekOf,
	zonedIso,
} from './dates.js';

const NY = 'America/New_York';
const week = { start: '2026-11-02', end: '2026-11-08' };

describe('weekOf', () => {
	it('runs Monday to Sunday, as NY DOL weeks do', () => {
		expect(weekOf('2026-11-04')).toEqual(week);
	});
	it('Sunday stays in the same week', () => {
		expect(weekOf('2026-11-08')).toEqual(week);
	});
	it('Monday starts a new week', () => {
		expect(weekOf('2026-11-09')).toEqual({ start: '2026-11-09', end: '2026-11-15' });
	});
});

describe('time zones', () => {
	it('dateIn uses the zone calendar date', () => {
		expect(dateIn('2026-11-09T04:30:00Z', NY)).toBe('2026-11-08');
	});
	it('todayIn uses the zone calendar date', () => {
		expect(todayIn(NY, new Date('2026-11-09T03:00:00Z'))).toBe('2026-11-08');
	});
	it('DST end week still ends on Sunday', () => {
		expect(weekOf(dateIn('2026-11-01T05:30:00Z', NY)).end).toBe('2026-11-01');
	});
});

describe('date arithmetic', () => {
	it('addDays and daysBetween', () => {
		expect(addDays('2026-11-01', 1)).toBe('2026-11-02');
		expect(addDays('2026-03-08', -1)).toBe('2026-03-07');
		expect(daysBetween('2026-11-01', '2026-11-08')).toBe(7);
		expect(daysBetween('2026-11-08', '2026-11-01')).toBe(-7);
	});
});

describe('deadlineState', () => {
	it('3 days left is ok', () => expect(deadlineState('2026-11-05', week, false)).toBe('ok'));
	it('2 days left is due_soon', () =>
		expect(deadlineState('2026-11-06', week, false)).toBe('due_soon'));
	it('1 day left is due_soon', () =>
		expect(deadlineState('2026-11-07', week, false)).toBe('due_soon'));
	it('last day', () => expect(deadlineState('2026-11-08', week, false)).toBe('last_day'));
	it('after the end and unmet is missed', () =>
		expect(deadlineState('2026-11-09', week, false)).toBe('missed'));
	it('met on the last day is ok', () => expect(deadlineState('2026-11-08', week, true)).toBe('ok'));
	it('met after the end is ok', () => expect(deadlineState('2026-11-09', week, true)).toBe('ok'));
});

describe('isTimeZone', () => {
	it('accepts IANA names and UTC', () => {
		expect(isTimeZone('America/Chicago')).toBe(true);
		expect(isTimeZone('UTC')).toBe(true);
	});
	it('rejects unknown names and offsets', () => {
		expect(isTimeZone('Mars/Base')).toBe(false);
		expect(isTimeZone('+01:00')).toBe(false);
	});
});

describe('zonedIso', () => {
	it('converts a wall time in a zone to UTC', () => {
		expect(zonedIso('2026-11-10', '10:30', NY)).toBe('2026-11-10T15:30:00.000Z');
	});
	it('moves a time skipped by daylight saving forward by the gap', () => {
		expect(zonedIso('2026-03-08', '02:30', NY)).toBe('2026-03-08T07:30:00.000Z');
		expect(zonedIso('2026-03-29', '02:30', 'Europe/Berlin')).toBe('2026-03-29T01:30:00.000Z');
	});
	it('takes the first occurrence of a repeated time', () => {
		expect(zonedIso('2026-11-01', '01:30', NY)).toBe('2026-11-01T05:30:00.000Z');
		expect(zonedIso('2026-10-25', '02:30', 'Europe/Berlin')).toBe('2026-10-25T00:30:00.000Z');
	});
	it('works in UTC', () => {
		expect(zonedIso('2026-11-10', '00:00', 'UTC')).toBe('2026-11-10T00:00:00.000Z');
	});
});
