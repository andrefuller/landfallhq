import { describe, expect, it } from 'vitest';
import { isKept, notClaims, unkept } from './not-claims';

const KEPT = [{ text: 'Worked with Product and Design.', term: 'Product' }];

describe('not claims', () => {
	it('a kept term matches only the exact text it was kept on, in any case', () => {
		const issue = { kind: 'unknown_term', term: 'product' } as const;
		expect(isKept(KEPT, 'Worked with Product and Design.', issue)).toBe(true);
		expect(isKept(KEPT, 'Worked with Product and Design!', issue)).toBe(false);
		expect(isKept(undefined, 'Worked with Product and Design.', issue)).toBe(false);
	});

	it('"Not traced to your profile" can never be kept', () => {
		expect(isKept(KEPT, 'Worked with Product and Design.', { kind: 'uncited' })).toBe(false);
	});

	it('unkept drops only the kept issues', () => {
		expect(
			unkept(
				[
					{ kind: 'unknown_term', term: 'Product' },
					{ kind: 'unknown_number', term: '40%' },
				],
				'Worked with Product and Design.',
				KEPT,
			),
		).toEqual([{ kind: 'unknown_number', term: '40%' }]);
	});

	it('the list is bounded', () => {
		expect(notClaims.safeParse(KEPT).success).toBe(true);
		expect(notClaims.safeParse([{ text: 'x', term: 'y', extra: 1 }]).success).toBe(false);
		expect(notClaims.safeParse(Array.from({ length: 201 }, () => KEPT[0])).success).toBe(false);
	});
});
