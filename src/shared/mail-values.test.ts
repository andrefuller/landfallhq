import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ISO_INSTANT, timeOf } from './mail-values.js';

const zodInstant = z.string().datetime({ offset: true });

describe('ISO_INSTANT', () => {
	const samples = [
		'2026-11-30T15:00:00Z',
		'2026-11-30T15:00:00.123Z',
		'2026-11-30T15:00:00-05:00',
		'2026-11-30T15:00:00+14:00',
		'2026-11-30T15:00Z',
		'2026-11-30T15:00:00',
		'2026-11-30 15:00:00Z',
		'2026-11-30T24:00:00Z',
		'2026-11-30T15:60:00Z',
		'2026-11-30T15:00:00+2400',
		'2026-11-30T15:00:00+24:00',
		'2026-02-29T10:00:00Z',
		'2028-02-29T10:00:00Z',
		'2000-02-29T10:00:00Z',
		'1900-02-29T10:00:00Z',
		'2026-04-31T10:00:00Z',
		'2026-13-01T10:00:00Z',
		'Thursday afternoon',
		'',
	];
	it.each(samples)('agrees with zod on %j', (s) => {
		expect(ISO_INSTANT.test(s)).toBe(zodInstant.safeParse(s).success);
	});

	it('timeOf keeps a usable instant and drops free text', () => {
		expect(timeOf('2026-11-30T15:00:00-05:00')).toBe('2026-11-30T15:00:00-05:00');
		expect(timeOf('Thursday afternoon')).toBeNull();
		expect(timeOf(null)).toBeNull();
	});
});
