import { describe, expect, it } from 'vitest';
import { routeInput } from './route-input';

describe('routeInput', () => {
	it('sends a bare link to paste', () => {
		expect(routeInput('https://jobs.ashbyhq.com/acme/1')).toBe('paste');
	});
	it('sends a question with a link to paste', () => {
		expect(routeInput('is https://acme.com/jobs/1 a fit?')).toBe('paste');
	});
	it('sends multi-line text to paste', () => {
		expect(routeInput('line one\nline two')).toBe('paste');
	});
	it('sends long text to paste', () => {
		expect(routeInput('a'.repeat(301))).toBe('paste');
		expect(routeInput('a'.repeat(300))).toBe('ask');
	});
	it('sends questions to ask', () => {
		expect(routeInput("which jobs haven't heard back in 2 weeks")).toBe('ask');
		expect(routeInput('compare my two offers')).toBe('ask');
	});
	it('ignores surrounding whitespace', () => {
		expect(routeInput('  compare my two offers\n')).toBe('ask');
	});
});
