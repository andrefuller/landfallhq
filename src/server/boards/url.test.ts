import { describe, expect, it } from 'vitest';
import { feedUrl, parseBoardUrl } from './url';

describe('parseBoardUrl', () => {
	it('reads the four board hosts', () => {
		expect(parseBoardUrl('https://boards.greenhouse.io/acme')).toEqual({
			kind: 'greenhouse',
			slug: 'acme',
		});
		expect(parseBoardUrl('https://job-boards.greenhouse.io/acme')).toEqual({
			kind: 'greenhouse',
			slug: 'acme',
		});
		expect(parseBoardUrl('https://jobs.lever.co/acme')).toEqual({ kind: 'lever', slug: 'acme' });
		expect(parseBoardUrl('http://jobs.ashbyhq.com/acme')).toEqual({ kind: 'ashby', slug: 'acme' });
	});
	it('ignores a path after the slug, a query and case', () => {
		expect(parseBoardUrl('https://boards.greenhouse.io/acme/jobs/123?gh_jid=123')).toEqual({
			kind: 'greenhouse',
			slug: 'acme',
		});
		expect(parseBoardUrl('HTTPS://Jobs.Lever.co/Acme/abc')).toEqual({
			kind: 'lever',
			slug: 'acme',
		});
		expect(parseBoardUrl('  jobs.ashbyhq.com/Acme?x=1 ')).toEqual({ kind: 'ashby', slug: 'acme' });
	});
	it('accepts the API addresses', () => {
		expect(
			parseBoardUrl('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true'),
		).toEqual({ kind: 'greenhouse', slug: 'acme' });
		expect(parseBoardUrl('https://api.lever.co/v0/postings/acme?mode=json')).toEqual({
			kind: 'lever',
			slug: 'acme',
		});
		expect(parseBoardUrl('https://api.ashbyhq.com/posting-api/job-board/acme')).toEqual({
			kind: 'ashby',
			slug: 'acme',
		});
	});
	it('returns null for anything else', () => {
		for (const u of [
			'https://www.linkedin.com/jobs/view/123',
			'https://boards.greenhouse.io',
			'https://boards.greenhouse.io/',
			'ftp://jobs.lever.co/acme',
			'https://vercel.com/careers',
			'https://jobs.lever.co.evil.com/acme',
			'https://boards.greenhouse.io/a%2Fb',
			'not a url',
			'',
		])
			expect(parseBoardUrl(u), u).toBeNull();
	});
});

describe('feedUrl', () => {
	it('builds each feed address', () => {
		expect(feedUrl('greenhouse', 'acme')).toBe(
			'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
		);
		expect(feedUrl('lever', 'acme')).toBe('https://api.lever.co/v0/postings/acme?mode=json');
		expect(feedUrl('ashby', 'acme')).toBe(
			'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true',
		);
	});
});
