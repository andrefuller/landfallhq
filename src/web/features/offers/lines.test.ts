import { describe, expect, it } from 'vitest';
import { currentJob, northwind, TODAY } from './fixtures';
import { compare, shortDollars } from './lines';

describe('compare().vsLine', () => {
	it('subtracts the rounded totals, as the leader margin does', () => {
		const offer = {
			...northwind,
			baseSalary: 130000.6,
			signingBonus: null,
			bonusTargetPct: null,
			equityGrant: null,
			matchPct: null,
			healthPremiumMonthly: null,
		};
		const baseline = {
			...currentJob,
			baseSalary: 100000.4,
			bonusTargetPct: null,
			matchPct: null,
			healthPremiumMonthly: null,
		};
		const c = compare({ current: [offer], past: [], baseline, today: TODAY, menu: () => null });
		expect(c.vsLine('firstYear', offer)).toBe('+$30,001 vs Current job');
	});
});

describe('shortDollars', () => {
	it('picks k or m from the rounded value', () => {
		expect(shortDollars(999_949)).toBe('$999.9k');
		expect(shortDollars(999_950)).toBe('$1m');
		expect(shortDollars(999_999)).toBe('$1m');
		expect(shortDollars(-999_999)).toBe('−$1m');
		expect(shortDollars(225_000)).toBe('$225k');
		expect(shortDollars(1_200_000)).toBe('$1.2m');
		expect(shortDollars(999)).toBe('$999');
	});
});
