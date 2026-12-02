import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pageText } from '../net/html.js';
import { postingData } from './posting-data.js';

// A saved copy of a public Ashby job page (2026-11-13): built by JavaScript, posting in JSON-LD.
const ashby = readFileSync(join(import.meta.dirname, 'fixtures/ashby-posting.html'), 'utf8');

const page = (...blocks: string[]) =>
	`<html><head>${blocks.map((b) => `<script type="application/ld+json">${b}</script>`).join('')}</head><body></body></html>`;

describe('postingData', () => {
	it('reads the Ashby page whose visible text is too thin', () => {
		expect(pageText(ashby).length).toBeLessThan(200);
		const text = postingData(ashby);
		expect(text.split('\n').slice(0, 7)).toEqual([
			'Title: Senior Software Engineer, Frontend',
			'Company: Tabs',
			'Company website: https://www.tabs.com/',
			'Location: New York, New York, United States',
			'Employment type: FULL_TIME',
			'Salary: USD 175000–240000 per year',
			'Date posted: 2026-08-18',
		]);
		expect(text).toContain('Tabs is the AI Operating System for Revenue');
		expect(text).not.toMatch(/<\/?(p|strong|li)\b/);
		expect(text.length).toBeGreaterThan(2000);
	});

	it('a page with several postings uses the one for its own address, or none', () => {
		const a = { '@type': 'JobPosting', title: 'Staff Engineer', url: 'https://jobs.test/a' };
		const b = { '@type': 'JobPosting', title: 'Designer', url: 'https://jobs.test/b/' };
		const both = page(JSON.stringify([a, b]));
		expect(postingData(both, 'https://jobs.test/b')).toContain('Title: Designer');
		expect(postingData(both, 'https://jobs.test/a?utm_source=x#apply')).toContain(
			'Title: Staff Engineer',
		);
		// A list of jobs with none for this address: no single posting to read.
		expect(postingData(both, 'https://jobs.test/c')).toBe('');
		expect(postingData(both)).toBe('');
		// The same posting stated twice is still one posting.
		expect(postingData(page(JSON.stringify(a), JSON.stringify(a)))).toContain(
			'Title: Staff Engineer',
		);
	});

	it('finds a posting in an array or an @graph, with @type as a list', () => {
		const job = { '@type': ['JobPosting'], title: 'Staff Engineer', description: 'Build things.' };
		expect(postingData(page(JSON.stringify([{ '@type': 'Organization' }, job])))).toContain(
			'Title: Staff Engineer',
		);
		expect(
			postingData(page(JSON.stringify({ '@context': 'https://schema.org', '@graph': [job] }))),
		).toContain('Title: Staff Engineer');
	});

	it('turns an entity-escaped description into plain text', () => {
		const text = postingData(
			page(
				JSON.stringify({
					'@type': 'JobPosting',
					title: 'X',
					description:
						'&lt;p&gt;Ship &amp;amp; learn&lt;/p&gt;&lt;ul&gt;&lt;li&gt;React&lt;/li&gt;&lt;/ul&gt;',
				}),
			),
		);
		expect(text).toBe('Title: X\n\nShip & learn\nReact');
	});

	it('says Remote for a telecommute job and joins several places', () => {
		const text = postingData(
			page(
				JSON.stringify({
					'@type': 'JobPosting',
					title: 'X',
					jobLocationType: 'TELECOMMUTE',
					jobLocation: [
						{ '@type': 'Place', address: { addressLocality: 'Austin', addressRegion: 'TX' } },
						{ '@type': 'Place', address: { addressCountry: { name: 'Canada' } } },
					],
				}),
			),
		);
		expect(text).toContain('Location: Austin, TX; Canada; Remote');
	});

	it('skips a broken block and keeps looking', () => {
		const text = postingData(
			page('{not json', JSON.stringify({ '@type': 'JobPosting', title: 'Second block' })),
		);
		expect(text).toBe('Title: Second block');
	});

	it('is empty with no JSON-LD posting, or one only in an ordinary script', () => {
		expect(postingData('<p>Hello</p>')).toBe('');
		expect(postingData(page(JSON.stringify({ '@type': 'Organization', name: 'Acme' })))).toBe('');
		expect(
			postingData(
				`<script>var x = ${JSON.stringify({ '@type': 'JobPosting', title: 'Y' })}</script>`,
			),
		).toBe('');
	});

	it('stops at an unclosed script without hanging', () => {
		const start = performance.now();
		expect(postingData(`<script type="application/ld+json">${'{'.repeat(200_000)}`)).toBe('');
		expect(performance.now() - start).toBeLessThan(1000);
	});
});
