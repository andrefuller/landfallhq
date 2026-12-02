import { describe, expect, it } from 'vitest';
import { numbersIn } from './numbers.js';

type Want = { value: number; percent?: boolean; span?: 'year' | 'month'; raw?: string };

const cases: [string, Want[]][] = [
	// numerals
	['12 services', [{ value: 12 }]],
	['1,200 users', [{ value: 1200, raw: '1,200' }]],
	['1.5 hours', [{ value: 1.5 }]],
	['from 2019-03', [{ value: 2019 }, { value: 3 }]],
	['3x faster', [{ value: 3 }]],
	// words
	['twelve services', [{ value: 12, raw: 'twelve' }]],
	['zero downtime', [{ value: 0 }]],
	['thirty-five people', [{ value: 35 }]],
	['thirty five people', [{ value: 35 }]],
	['one hundred engineers', [{ value: 100 }]],
	['a hundred engineers', [{ value: 100 }]],
	['three thousand stores', [{ value: 3000 }]],
	['two hundred fifty thousand rows', [{ value: 250000 }]],
	['a dozen teams', [{ value: 12 }]],
	['Eleven releases', [{ value: 11 }]],
	// percentages
	['30%', [{ value: 30, percent: true, raw: '30%' }]],
	['30 percent', [{ value: 30, percent: true, raw: '30 percent' }]],
	['30 per cent', [{ value: 30, percent: true }]],
	['thirty percent', [{ value: 30, percent: true, raw: 'thirty percent' }]],
	['12.5% lift', [{ value: 12.5, percent: true }]],
	// money and scales
	['$2B', [{ value: 2e9 }]],
	['2B in payments', [{ value: 2e9 }]],
	['2 billion', [{ value: 2e9 }]],
	['two billion', [{ value: 2e9 }]],
	['$1.5M ARR', [{ value: 1.5e6 }]],
	['10K requests', [{ value: 1e4 }]],
	['$3 million', [{ value: 3e6 }]],
	['$4,500', [{ value: 4500 }]],
	// spans
	['7 years leading', [{ value: 7, span: 'year', raw: '7 years' }]],
	['8+ years', [{ value: 8, span: 'year', raw: '8+ years' }]],
	['1 year', [{ value: 1, span: 'year' }]],
	['6 months', [{ value: 6, span: 'month' }]],
	['seven years', [{ value: 7, span: 'year' }]],
	// a hyphenated N-year adjective is a plain number, not a span
	['a 5-year roadmap', [{ value: 5, raw: '5' }]],
	['a 7-month effort', [{ value: 7 }]],
	['over a decade', [{ value: 10, span: 'year' }]],
	['two decades', [{ value: 20, span: 'year' }]],
	// multipliers
	['doubled throughput', [{ value: 2, raw: 'doubled' }]],
	['twice as fast', [{ value: 2 }]],
	['tripling revenue', [{ value: 3 }]],
	['halved latency', [{ value: 0.5 }]],
	// fractions and -fold
	['half the cost', [{ value: 0.5, raw: 'half' }]],
	['a third of costs', [{ value: 1 / 3, raw: 'third' }]],
	['a quarter of the budget', [{ value: 0.25 }]],
	['cut by a third', [{ value: 1 / 3 }]],
	['one third', [{ value: 1 / 3 }]],
	['a quarter million users', [{ value: 250000 }]],
	// third and quarter that are not fractions
	['each quarter', []],
	['in a quarter', []],
	['2 quarters', [{ value: 2 }]],
	['ranked third', []],
	['third place', []],
	['in the second quarter', []],
	['the third quarter', []],
	['every quarter', []],
	['over 12 quarters', [{ value: 12 }]],
	// otherwise a fraction is a number (R12)
	['nearly a third', [{ value: 1 / 3, raw: 'third' }]],
	['costs a quarter', [{ value: 0.25 }]],
	['by a fifth', [{ value: 0.2, raw: 'fifth' }]],
	['a tenth of', [{ value: 0.1 }]],
	['three-fifths', [{ value: 0.6 }]],
	['a quarter century', [{ value: 25, span: 'year', raw: 'quarter century' }]],
	['half a century', [{ value: 50, span: 'year', raw: 'half a century' }]],
	['half a decade', [{ value: 5, span: 'year', raw: 'half a decade' }]],
	['half the decade', [{ value: 0.5 }, { value: 10, span: 'year' }]],
	// a count at or above the fraction's size counts periods, like "12 quarters"
	['over twelve quarters', [{ value: 12, raw: 'twelve quarters' }]],
	['six thirds', [{ value: 6 }]],
	['three quarters of revenue', [{ value: 0.75 }]],
	['two thirds', [{ value: 2 / 3 }]],
	// an ordinal before a person is a rank: a number
	['the first engineer', [{ value: 1, raw: 'first' }]],
	['our third hire', [{ value: 3, raw: 'third' }]],
	['the second PM', [{ value: 2 }]],
	['the first time', []],
	['at first', []],
	['first-class support', []],
	['two-thirds', [{ value: 2 / 3, raw: 'two-thirds' }]],
	['three-quarters', [{ value: 0.75 }]],
	// R13: "of" after a fraction always makes it a share, whatever precedes it
	['over a third of the fleet', [{ value: 1 / 3, raw: 'third' }]],
	['in a third of the time', [{ value: 1 / 3 }]],
	['over a quarter of revenue', [{ value: 0.25 }]],
	['within a quarter of the cost', [{ value: 0.25 }]],
	['finished a third of migrations', [{ value: 1 / 3 }]],
	['by over a third', [{ value: 1 / 3 }]],
	['by a third place', [{ value: 1 / 3 }]],
	['over the past quarter', [{ value: 0.25 }]],
	// the value is beside the point here: with "of" it needs evidence, so it fails safe
	['in the third quarter of 2024', [{ value: 1 / 12, raw: 'third quarter' }, { value: 2024 }]],
	// R13: the only non-number uses are a time word before "quarter" and a rank
	['came third', []],
	['finished a third', []],
	['took third place', []],
	['third parties', []],
	['the next quarter', []],
	['per quarter', []],
	['the fourth quarter', []],
	['threefold', [{ value: 3, raw: 'threefold' }]],
	['tenfold', [{ value: 10 }]],
	['2-fold', [{ value: 2 }]],
	// x before or after digits
	['x10 faster', [{ value: 10, raw: '10' }]],
	['3x', [{ value: 3 }]],
	// a comma or period only joins digit to digit
	['12 services,40 teams', [{ value: 12 }, { value: 40 }]],
	['ended.40 more', [{ value: 40 }]],
	// plural scale words are vague: never equal to anything
	['hundreds of services', [{ value: Number.NaN, raw: 'hundreds' }]],
	['dozens of teams', [{ value: Number.NaN }]],
	['thousands of users', [{ value: Number.NaN }]],
	['millions of rows', [{ value: Number.NaN }]],
	['decades of work', [{ value: Number.NaN, span: 'year' }]],
	// not numbers
	['one of the leads', []],
	['third-party APIs', []],
	['a third party', []],
	['ran EC2 and S3 for B2B', []],
	['someone often went alone', []],
	['no numbers here', []],
];

describe('numbersIn', () => {
	it.each(cases)('%s', (text, want) => {
		const got = numbersIn(text);
		expect(got).toHaveLength(want.length);
		want.forEach((w, i) => {
			const g = got[i];
			if (Number.isNaN(w.value)) expect(g?.value).toBeNaN();
			else expect(g?.value).toBeCloseTo(w.value, 6);
			expect(g?.percent).toBe(w.percent ?? false);
			expect(g?.span).toBe(w.span);
			if (w.raw !== undefined) expect(g?.raw).toBe(w.raw);
		});
	});
});
