import { describe, expect, it } from 'vitest';
import type { OfferRow } from './api.js';
import {
	daysLeft,
	formatDollars,
	leader,
	nearestDeadline,
	offerMoney,
	vsBaseline,
	winners,
} from './offers.js';

const row = (over: Partial<OfferRow> = {}): OfferRow => ({
	id: 1,
	kind: 'offer',
	jobId: 1,
	label: null,
	baseSalary: null,
	signingBonus: null,
	bonusTargetPct: null,
	equityGrant: null,
	vestYears: 4,
	cliffMonths: 12,
	matchPct: null,
	matchCap: null,
	healthPremiumMonthly: null,
	ptoDays: null,
	workMode: null,
	workNote: null,
	startDate: null,
	answerBy: null,
	notes: null,
	createdAt: 0,
	updatedAt: 0,
	...over,
});

const northwind = row({
	baseSalary: 210000,
	signingBonus: 25000,
	bonusTargetPct: 15,
	equityGrant: 320000,
	matchPct: 4,
	healthPremiumMonthly: 180,
	ptoDays: 20,
});
const ridgeline = row({
	baseSalary: 225000,
	signingBonus: 10000,
	bonusTargetPct: 10,
	equityGrant: 200000,
	matchPct: 6,
	healthPremiumMonthly: 95,
	ptoDays: 25,
});
const pair = (a: OfferRow, b: OfferRow) => [
	{ id: 1, row: a },
	{ id: 2, row: b },
];

describe('offerMoney', () => {
	it('totals match the approved mockup', () => {
		expect(offerMoney(northwind)).toMatchObject({
			firstYear: 352740,
			averageYear: 327740,
			bonus: 31500,
			equityPerYear: 80000,
			match: 8400,
			healthYear: 2160,
		});
		expect(offerMoney(ridgeline)).toMatchObject({ firstYear: 319860, averageYear: 309860 });
	});
	it('a cliff over 12 months leaves equity out of the first year', () => {
		const m = offerMoney({ ...northwind, cliffMonths: 18 });
		expect(m.firstYearEquity).toBe(0);
		expect(m.averageYear).toBe(327740);
		expect(m.firstYear).toBe(352740 - 80000);
	});
	it('the match is capped', () => {
		const m = offerMoney(row({ baseSalary: 300000, matchPct: 6, matchCap: 10000 }));
		expect(m.match).toBe(10000);
	});
	it('no base means no totals', () => {
		const m = offerMoney(row({ signingBonus: 5000 }));
		expect(m.base).toBeNull();
		expect(m.firstYear).toBeNull();
		expect(m.averageYear).toBeNull();
	});
});

describe('winners', () => {
	it('higher wins, health lower wins, bonus and match in dollars', () => {
		const a = row({ baseSalary: 180000, bonusTargetPct: 15, healthPremiumMonthly: 180 });
		const b = row({ baseSalary: 250000, bonusTargetPct: 12, healthPremiumMonthly: 95 });
		const w = winners(pair(a, b));
		expect(w.base).toBe(2);
		expect(w.bonus).toBe(2);
		expect(w.health).toBe(2);
	});
	it('ties, one-sided lines and a single offer get none', () => {
		const w = winners(pair(row({ baseSalary: 100, ptoDays: 20 }), row({ baseSalary: 100 })));
		expect(w.base).toBeNull();
		expect(w.pto).toBeNull();
		const one = winners([{ id: 1, row: northwind }]);
		expect(Object.values(one).every((v) => v === null)).toBe(true);
	});
	it('a blank is no value, not zero', () => {
		const w = winners(pair(row({ healthPremiumMonthly: 0 }), row({})));
		expect(w.health).toBeNull();
	});
	it('totals and equity lines pick a winner', () => {
		const w = winners(pair(northwind, ridgeline));
		expect(w.firstYear).toBe(1);
		expect(w.equityGrant).toBe(1);
		expect(w.match).toBe(2);
		expect(w.pto).toBe(2);
	});
});

describe('rounded comparison', () => {
	// 100001 * 0.1% = 100.001 vs 100000.4 * 0.1% = 100.0004: equal once shown as whole dollars.
	const a = row({ baseSalary: 100001, bonusTargetPct: 0.1 });
	const b = row({ baseSalary: 100000, bonusTargetPct: 0.1004 });
	it('lines that tie after rounding have no winner', () => {
		expect(winners(pair(a, b)).bonus).toBeNull();
	});
	it('totals that tie after rounding have no margin', () => {
		const x = row({ baseSalary: 100000, bonusTargetPct: 0.0004 });
		const y = row({ baseSalary: 100000 });
		expect(leader(pair(x, y), 'firstYear')?.margin).toBe(0);
	});
});

describe('leader', () => {
	it('leader and margin', () => {
		expect(leader(pair(northwind, ridgeline), 'firstYear')).toEqual({ id: 1, margin: 32880 });
	});
	it('an offer without a base never leads', () => {
		expect(leader(pair(northwind, row({ signingBonus: 999999 })), 'firstYear')).toBeNull();
	});
});

describe('deadlines', () => {
	it('days left: today is 0, tomorrow is 1, yesterday is -1', () => {
		expect(daysLeft('2026-11-12', '2026-11-12')).toBe(0);
		expect(daysLeft('2026-11-13', '2026-11-12')).toBe(1);
		expect(daysLeft('2026-11-11', '2026-11-12')).toBe(-1);
	});
	it('nearest deadline skips passed ones', () => {
		const offers = [
			{ id: 1, row: row({ answerBy: '2026-11-10' }) },
			{ id: 2, row: row({ answerBy: '2026-11-20' }) },
			{ id: 3, row: row({ answerBy: '2026-11-15' }) },
			{ id: 4, row: row({}) },
		];
		expect(nearestDeadline(offers, '2026-11-12')).toBe(3);
		expect(nearestDeadline(offers.slice(0, 1), '2026-11-12')).toBeNull();
	});
});

describe('vsBaseline and formatDollars', () => {
	it('vsBaseline', () => {
		expect(vsBaseline(100, 60)).toBe(40);
		expect(vsBaseline(null, 60)).toBeNull();
		expect(vsBaseline(100, null)).toBeNull();
	});
	it('formatDollars', () => {
		expect(formatDollars(352740)).toBe('$352,740');
		expect(formatDollars(-2160)).toBe('−$2,160');
		expect(formatDollars(1234.6)).toBe('$1,235');
	});
});
