import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { foldMotion, SHUT, useFold, usePulses } from './fold';
import { GROW_MS, PULSE_MS } from './motion-timing';

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('useFold', () => {
	it('gone folds at once and drops once the fold has played', async () => {
		const drop = vi.fn();
		const { result } = renderHook(() => useFold<number>());
		act(() => result.current.gone(1, drop));
		expect(result.current.leaving.has(1)).toBe(true);
		await wait(GROW_MS - 1);
		expect(drop).not.toHaveBeenCalled();
		await wait(1);
		expect(drop).toHaveBeenCalledOnce();
		expect(result.current.leaving.has(1)).toBe(false);
	});

	it('unfold before the drop cancels it, and says the row is still there', async () => {
		const drop = vi.fn();
		const { result } = renderHook(() => useFold<number>());
		act(() => result.current.gone(1, drop));
		let still = false;
		act(() => {
			still = result.current.unfold(1);
		});
		expect(still).toBe(true);
		expect(result.current.leaving.has(1)).toBe(false);
		await wait(GROW_MS);
		expect(drop).not.toHaveBeenCalled();
		// Nothing pending: it has already gone.
		act(() => {
			still = result.current.unfold(2);
		});
		expect(still).toBe(false);
	});

	it('drops nothing after it unmounts', async () => {
		const drop = vi.fn();
		const { result, unmount } = renderHook(() => useFold<number>());
		act(() => result.current.gone(1, drop));
		unmount();
		await wait(GROW_MS);
		expect(drop).not.toHaveBeenCalled();
	});
});

describe('usePulses', () => {
	it('a flash lasts PULSE_MS', async () => {
		const { result } = renderHook(() => usePulses<string>());
		act(() => result.current.pulse('a'));
		expect(result.current.pulsing('a')).toBe(true);
		expect([...result.current.pulses.keys()]).toEqual(['a']);
		await wait(PULSE_MS);
		expect(result.current.pulsing('a')).toBe(false);
	});

	it('a flash ended early and started again keeps its full length', async () => {
		const { result } = renderHook(() => usePulses<number>());
		act(() => result.current.pulse(1));
		await wait(PULSE_MS / 2);
		act(() => result.current.unpulse(1));
		expect(result.current.pulsing(1)).toBe(false);
		act(() => result.current.pulse(1));
		// The first flash's timer must not cut the second one short.
		await wait(PULSE_MS / 2);
		expect(result.current.pulsing(1)).toBe(true);
		await wait(PULSE_MS / 2);
		expect(result.current.pulsing(1)).toBe(false);
	});
});

describe('foldMotion', () => {
	it('a row coming back grows from shut, unless motion is reduced', () => {
		expect(foldMotion(false, false, true).initial).toMatchObject(SHUT);
		expect(foldMotion(false, true, true).initial).toBe(false);
		expect(foldMotion(false, false).initial).toBe(false);
	});

	it('a leaving row is out of reach at once', () => {
		expect(foldMotion(true, false)).toMatchObject({ 'aria-hidden': true, inert: true });
		expect(foldMotion(false, false)).toMatchObject({ 'aria-hidden': undefined, inert: undefined });
	});
});
