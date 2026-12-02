import { describe, expect, it } from 'vitest';
import { parseDollars, parsePercent } from './parse';

describe('parseDollars', () => {
	it.each([
		['', null],
		['  ', null],
		['210000', 210000],
		['210,000', 210000],
		['$210,000', 210000],
		['$210k', 210000],
		['1.5m', 1500000],
		['12.4k', 12400],
		['100.6', 101],
		['-5', 'invalid'],
		['-$5k', 'invalid'],
		['10000000000', 10000000000],
		['10000000001', 'invalid'],
		['$20000m', 'invalid'],
		['abc', 'invalid'],
		['$', 'invalid'],
		['12k5', 'invalid'],
	])('%j gives %j', (input, out) => {
		expect(parseDollars(input)).toBe(out);
	});
});

describe('parsePercent', () => {
	it.each([
		['', null],
		['15', 15],
		['15%', 15],
		['12.5%', 12.5],
		['0', 0],
		['100', 100],
		['-1', 'invalid'],
		['101', 'invalid'],
		['120%', 'invalid'],
		['abc', 'invalid'],
		['%', 'invalid'],
	])('%j gives %j', (input, out) => {
		expect(parsePercent(input)).toBe(out);
	});
});
