import { describe, expect, it } from 'vitest';
import { sharedInput } from './shared-input';

const p = (q: string) => new URLSearchParams(q);

describe('sharedInput', () => {
	it('uses the url parameter when it is a web link', () => {
		expect(sharedInput(p('url=https%3A%2F%2Fboards.example.com%2Fjobs%2F42%3Fref%3Dx'))).toBe(
			'https://boards.example.com/jobs/42?ref=x',
		);
	});

	it('takes the first link out of shared text (Android puts it there)', () => {
		expect(
			sharedInput(
				p(
					`title=Job&text=${encodeURIComponent('Staff Engineer at Acme https://www.linkedin.com/jobs/view/123/ via LinkedIn')}`,
				),
			),
		).toBe('https://www.linkedin.com/jobs/view/123/');
	});

	it('falls back to the shared text when there is no link', () => {
		expect(sharedInput(p('text=%20Staff%20Engineer%2C%20Acme%20'))).toBe('Staff Engineer, Acme');
	});

	it('ignores links that are not http or https', () => {
		expect(sharedInput(p('url=javascript%3Aalert(1)'))).toBe('');
		expect(sharedInput(p('url=file%3A%2F%2F%2Fetc%2Fpasswd&text=hi'))).toBe('hi');
	});

	it('is empty when nothing was shared', () => {
		expect(sharedInput(p(''))).toBe('');
	});
});
