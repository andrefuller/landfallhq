import { describe, expect, it } from 'vitest';
import { enableDol, tempDb } from '../test/helpers.js';
import { analyticsCsv } from './csv.js';
import { analyticsFor } from './index.js';

describe('analyticsCsv', () => {
	it('sections in order, CRLF, empty rate for n = 0', () => {
		const db = tempDb();
		enableDol(db);
		const a = analyticsFor(db, '4w', Date.parse('2026-11-12T17:00:00Z'));
		const csv = analyticsCsv(a);
		expect(csv.endsWith('\r\n')).toBe(true);
		expect(csv.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
		expect(csv.charCodeAt(0)).toBe(0xfeff);
		const lines = csv.slice(1).split('\r\n');
		expect(lines[0]).toBe('week_start,dol_activities,dol_met,applications,replies,response_rate');
		// Four week rows; no applications, so the rate is empty.
		expect(lines[1]).toMatch(/^\d{4}-\d\d-\d\d,\d+,(yes|no),0,0,$/);
		const at = (s: string) => lines.indexOf(s);
		expect(at('')).toBe(5);
		expect(lines.slice(5, 8)).toEqual([
			'',
			'How far jobs get',
			'stage,total,you_applied,recruiter_reached_out',
		]);
		expect(lines.slice(8, 12).map((l) => l.split(',')[0])).toEqual([
			'Started',
			'Recruiter screen',
			'Interviews',
			'Offer',
		]);
		const src = at('Response rate by source');
		const fit = at('Response rate by fit score');
		expect(src).toBeGreaterThan(8);
		expect(lines[src + 1]).toBe('source,n,replied,response_rate');
		expect(fit).toBeGreaterThan(src);
		expect(lines[fit + 1]).toBe('band,n,replied,response_rate');
		expect(lines.slice(-3)).toEqual(['', 'Recruiter reached out,0,0', '']);
	});

	it('a filled range: rounded rates, met weeks, source and fit rows', () => {
		const week = { end: '', current: false };
		const db = tempDb();
		enableDol(db);
		const a = {
			...analyticsFor(db, '4w', Date.parse('2026-11-12T17:00:00Z')),
			weeks: [
				{ ...week, start: '2026-11-02', activities: 4, met: true, applications: 3, replies: 2 },
				{ ...week, start: '2026-11-09', activities: 1, met: false, applications: 0, replies: 0 },
			],
			bySource: [{ key: 'pasted', label: 'Pasted by you', n: 3, replied: 2, rate: 67, few: true }],
			byFit: [
				{ key: 'high', label: '80–100', n: 6, replied: 1, rate: 17, few: false },
				{ key: 'none', label: 'Not scored', n: 1, replied: 0, rate: 0, few: true },
			],
			recruiter: { jobs: 7, screened: 3 },
		};
		const lines = analyticsCsv(a).slice(1).split('\r\n');
		expect(lines.slice(1, 3)).toEqual(['2026-11-02,4,yes,3,2,67', '2026-11-09,1,no,0,0,']);
		const src = lines.indexOf('Response rate by source');
		expect(lines[src + 2]).toBe('Pasted by you,3,2,67');
		const fit = lines.indexOf('Response rate by fit score');
		expect(lines.slice(fit + 2, fit + 4)).toEqual(['80–100,6,1,17', 'Not scored,1,0,0']);
		expect(lines.at(-2)).toBe('Recruiter reached out,7,3');
	});

	it('leaves out the DOL columns while DOL is off, and keeps them while on', () => {
		const at = Date.parse('2026-11-12T17:00:00Z');
		const db = tempDb();
		const off = analyticsCsv(analyticsFor(db, '4w', at))
			.slice(1)
			.split('\r\n');
		expect(off[0]).toBe('week_start,applications,replies,response_rate');
		expect(off[1]).toMatch(/^\d{4}-\d\d-\d\d,0,0,$/);
		enableDol(db);
		const on = analyticsCsv(analyticsFor(db, '4w', at))
			.slice(1)
			.split('\r\n');
		expect(on[0]).toBe('week_start,dol_activities,dol_met,applications,replies,response_rate');
		expect(on[1]).toMatch(/^\d{4}-\d\d-\d\d,\d+,(yes|no),0,0,$/);
	});
});
