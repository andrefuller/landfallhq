import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLoginLimiter } from './rate-limit.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const K = 'user:casey';

describe('login limiter', () => {
	it('three misses are free, then each miss doubles the wait', () => {
		const l = createLoginLimiter();
		for (let i = 0; i < 4; i++) expect(l.attempt(K).allowed).toBe(true);
		// The 4th miss set a 2 s wait.
		expect(l.attempt(K)).toEqual({ allowed: false, retryAfterSec: 2 });
		vi.advanceTimersByTime(2000);
		expect(l.attempt(K).allowed).toBe(true);
		expect(l.attempt(K)).toEqual({ allowed: false, retryAfterSec: 4 });
		vi.advanceTimersByTime(4000);
		expect(l.attempt(K).allowed).toBe(true);
		expect(l.attempt(K)).toEqual({ allowed: false, retryAfterSec: 8 });
	});

	it('the wait stops growing at 15 minutes', () => {
		const l = createLoginLimiter();
		for (let i = 0; i < 30; i++) {
			l.attempt(K);
			vi.advanceTimersByTime(15 * 60_000);
		}
		l.attempt(K);
		expect(l.attempt(K).retryAfterSec).toBe(15 * 60);
	});

	it('misses on other usernames never slow the real one', () => {
		const l = createLoginLimiter();
		for (let i = 0; i < 20; i++) l.attempt(`user:guess${i}`);
		expect(l.attempt(K).allowed).toBe(true);
	});

	it('success clears the count', () => {
		const l = createLoginLimiter();
		for (let i = 0; i < 3; i++) l.attempt(K);
		l.succeed(K);
		for (let i = 0; i < 3; i++) l.attempt(K);
		expect(l.attempt(K).allowed).toBe(true);
	});

	it('refused attempts are not counted, so waiting is always enough', () => {
		const l = createLoginLimiter();
		for (let i = 0; i < 4; i++) l.attempt(K);
		for (let i = 0; i < 10; i++) expect(l.attempt(K).allowed).toBe(false);
		vi.advanceTimersByTime(2000);
		expect(l.attempt(K).allowed).toBe(true);
	});

	it('a day without attempts starts the count over', () => {
		const l = createLoginLimiter();
		for (let i = 0; i < 4; i++) l.attempt(K);
		vi.advanceTimersByTime(24 * 60 * 60_000);
		for (let i = 0; i < 3; i++) expect(l.attempt(K).allowed).toBe(true);
	});
});
