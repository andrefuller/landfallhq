import { describe, expect, it } from 'vitest';
import northwind from '../server/threads/fixtures/northwind.txt?raw';
import { classifyPaste } from './paste';

describe('classifyPaste', () => {
	it('reads the Northwind LinkedIn message (Appendix A) as a thread', () => {
		expect(classifyPaste(northwind)).toBe('thread');
	});

	it('reads a short posting as a job', () => {
		const posting = [
			'Staff Engineer at Acme',
			'Remote, US',
			'Requirements',
			'- 8+ years of TypeScript',
			'- Postgres',
			'Apply now',
		].join('\n');
		expect(classifyPaste(posting)).toBe('job');
	});

	it('reads a lone link as a job', () => {
		expect(classifyPaste('https://example.com/jobs/1')).toBe('job');
		expect(classifyPaste('  https://example.com/jobs/1\n')).toBe('job');
	});

	it('breaks a tie toward job', () => {
		expect(classifyPaste('Hi there\nRequirements: TypeScript')).toBe('job');
		expect(classifyPaste('')).toBe('job');
	});

	it('counts a greeting and a sign-off as a thread', () => {
		expect(classifyPaste('Hey Renée,\nAre you free Tuesday?\nThanks!')).toBe('thread');
	});
});
