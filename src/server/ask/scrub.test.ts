import { describe, expect, it } from 'vitest';
import { scrub } from './scrub';

describe('scrub', () => {
	it('replaces emails', () => {
		expect(scrub('Ping jane.doe@acme.com')).toBe('Ping [email]');
	});
	it('replaces phone numbers', () => {
		expect(scrub('Call (212) 555-0142 or +44 20 7946 0958')).toBe('Call [phone] or [phone]');
		expect(scrub('212.555.0142')).toBe('[phone]');
	});
	it('replaces links', () => {
		expect(scrub('https://meet.google.com/abc-defg-hij')).toBe('[link]');
		expect(scrub('www.acme.com/careers')).toBe('[link]');
		expect(scrub('See https://acme.com/a?b=1, then go')).toBe('See [link], then go');
	});
	it('replaces phone numbers without separators', () => {
		expect(scrub('2125550142')).toBe('[phone]');
		expect(scrub('+12125550142')).toBe('[phone]');
		expect(scrub('(212)5550142')).toBe('[phone]');
	});
	it('replaces bare hosts with a path', () => {
		expect(scrub('meet.google.com/abc-defg-hij')).toBe('[link]');
		expect(scrub('acme.com/careers/123')).toBe('[link]');
	});
	it('keeps dotted words and number ranges', () => {
		const same = 'e.g. Node.js v2.5 on 2026-12-07 2026-12-14, 150000 180000, offer 215000 220000';
		expect(scrub(same)).toBe(same);
	});
	it('keeps salaries, dates, years and times', () => {
		const same = '$215,000 base, 20 PTO days, start 2026-12-07, 3 rounds, since 2019';
		expect(scrub(same)).toBe(same);
		expect(scrub('Round 3 at 1:00 PM')).toBe('Round 3 at 1:00 PM');
	});
	it('gives an empty string for null and undefined', () => {
		expect(scrub(null)).toBe('');
		expect(scrub(undefined)).toBe('');
	});
});
