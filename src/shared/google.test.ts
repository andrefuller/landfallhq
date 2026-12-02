import { describe, expect, it } from 'vitest';
import { googleSettings } from './google';

describe('googleSettings', () => {
	it.each(['24:00', '7:00', '12:60', 'noon', ''])('rejects dailyTime %j', (dailyTime) => {
		expect(googleSettings.safeParse({ dailyTime }).success).toBe(false);
	});
	it.each(['00:00', '07:00', '23:59'])('accepts dailyTime %s', (dailyTime) => {
		expect(googleSettings.parse({ dailyTime }).dailyTime).toBe(dailyTime);
	});
	it('rejects an empty alert sender', () => {
		expect(googleSettings.safeParse({ alertSenders: [''] }).success).toBe(false);
	});
});

describe('whenEmailArrives', () => {
	it('whenEmailArrives defaults every kind to ask', () => {
		expect(googleSettings.parse({}).whenEmailArrives).toEqual({
			contact: 'ask',
			interview: 'ask',
			task: 'ask',
			prep: 'ask',
		});
	});
	it('an old settings blob without whenEmailArrives still parses', () => {
		const old = { clientId: 'abc', dailyTime: '08:30', remoteOk: false };
		const parsed = googleSettings.parse(old);
		expect(parsed.clientId).toBe('abc');
		expect(parsed.whenEmailArrives.task).toBe('ask');
	});
	it('keeps a kind set to auto', () => {
		expect(googleSettings.parse({ whenEmailArrives: { task: 'auto' } }).whenEmailArrives).toEqual({
			contact: 'ask',
			interview: 'ask',
			task: 'auto',
			prep: 'ask',
		});
	});
});
