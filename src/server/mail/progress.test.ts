import { afterEach, describe, expect, it } from 'vitest';
import { finishProgress, readProgress, startProgress, updateProgress } from './progress.js';

describe('mail progress', () => {
	afterEach(() => {
		finishProgress('check', null, 0);
		finishProgress('audit', null, 0);
	});

	it('the mail check and the audit scan keep separate progress', () => {
		startProgress('check', 12);
		startProgress('audit', 300);
		updateProgress('check', { done: 3, skipped: 1 });
		updateProgress('audit', { done: 40, current: 'Kim · 2026-09-02' });
		expect(readProgress('check')).toMatchObject({
			running: true,
			kind: 'check',
			total: 12,
			done: 3,
		});
		expect(readProgress('audit')).toMatchObject({
			running: true,
			kind: 'audit',
			total: 300,
			done: 40,
			current: 'Kim · 2026-09-02',
		});
		finishProgress('audit', { found: 2 }, 5);
		expect(readProgress('check')).toMatchObject({ running: true, total: 12, done: 3 });
		expect(readProgress('audit').running).toBe(false);
		expect(readProgress('check').last).toEqual({
			kind: 'audit',
			finishedAt: 5,
			counts: { found: 2 },
		});
	});

	it('with no kind, reads the running mail check first, then a running audit', () => {
		expect(readProgress().running).toBe(false);
		startProgress('audit', 5);
		expect(readProgress().kind).toBe('audit');
		startProgress('check', 2);
		expect(readProgress().kind).toBe('check');
	});
});
