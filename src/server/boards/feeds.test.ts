import { describe, expect, it } from 'vitest';
import { boardCompany, parseFeed } from './feeds';
import { BoardFeedError } from './fetch';
import ashby from './fixtures/ashby.json';
import greenhouse from './fixtures/greenhouse.json';
import lever from './fixtures/lever.json';

describe('parseFeed', () => {
	it('reads Greenhouse', () => {
		const r = parseFeed('greenhouse', greenhouse);
		expect(r).toHaveLength(3);
		expect(r[0]).toMatchObject({
			boardId: '101',
			title: 'Senior Frontend Engineer',
			location: 'Remote - US',
			url: 'https://boards.greenhouse.io/acme/jobs/101',
			postedAt: Date.parse('2026-09-20T12:00:00-04:00'),
			pay: null,
		});
		expect(r[0]?.description).toBe('Build great UI&UX.\nReact');
		expect(r[1]?.postedAt).toBe(Date.parse('2026-10-02T12:00:00Z'));
		expect(r[2]?.location).toBeUndefined();
		for (const x of r) expect(x.description).not.toMatch(/[<>]/);
	});
	it('reads Lever', () => {
		const r = parseFeed('lever', lever);
		expect(r).toHaveLength(3);
		expect(r[0]).toMatchObject({
			boardId: 'a1',
			workplace: 'remote',
			postedAt: 1760000000000,
			pay: '$210k–250k',
			location: 'Remote - US',
		});
		expect(r[0]?.description).toBe('Lead the platform team.\nWe offer great benefits.');
		expect(r[1]?.workplace).toBe('onsite');
		expect(r[2]?.workplace).toBeUndefined();
		expect(r[2]?.location).toBeUndefined();
		expect(r[1]?.pay).toBeNull();
	});
	it('reads Ashby and skips unlisted roles', () => {
		const r = parseFeed('ashby', ashby);
		expect(r.map((x) => x.boardId)).toEqual(['b1', 'b2', 'b3']);
		expect(r[0]).toMatchObject({
			workplace: 'remote',
			pay: '$180K – $220K • Offers Equity',
			postedAt: Date.parse('2026-10-05T10:00:00Z'),
		});
		expect(r[1]?.workplace).toBe('onsite');
		expect(r[2]?.location).toBeUndefined();
		expect(r[2]?.pay).toBeNull();
	});
	it('throws bad_shape on anything unexpected', () => {
		for (const k of ['greenhouse', 'lever', 'ashby'] as const)
			for (const bad of [{}, null, 'x', [1], { jobs: 'x' }]) {
				try {
					parseFeed(k, bad);
					expect.unreachable();
				} catch (e) {
					expect(e).toBeInstanceOf(BoardFeedError);
					expect((e as BoardFeedError).code).toBe('bad_shape');
				}
			}
	});
});

describe('boardCompany', () => {
	it('uses the Greenhouse board name, else the slug in title case', () => {
		expect(boardCompany('greenhouse', 'acme', { name: 'Acme Inc' })).toBe('Acme Inc');
		expect(boardCompany('greenhouse', 'acme-corp', {})).toBe('Acme Corp');
		expect(boardCompany('lever', 'big_co')).toBe('Big Co');
		expect(boardCompany('ashby', 'acme')).toBe('Acme');
	});
});
