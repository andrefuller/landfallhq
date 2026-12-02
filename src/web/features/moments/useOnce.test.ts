import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { markOnce, seenOnce, useOnce } from './useOnce';

describe('useOnce', () => {
	it('starts unseen, marks, and reads it back under lf_moment:{key}', () => {
		const { result } = renderHook(() => useOnce('offer:7:12'));
		expect(result.current.seen).toBe(false);
		act(() => result.current.mark());
		expect(result.current.seen).toBe(true);
		expect(localStorage.getItem('lf_moment:offer:7:12')).not.toBeNull();
		expect(renderHook(() => useOnce('offer:7:12')).result.current.seen).toBe(true);
		expect(seenOnce('offer:7:12')).toBe(true);
	});

	it('clear forgets it', () => {
		markOnce('ring:2026-11-09');
		const { result } = renderHook(() => useOnce('ring:2026-11-09'));
		expect(result.current.seen).toBe(true);
		act(() => result.current.clear());
		expect(result.current.seen).toBe(false);
		expect(localStorage.getItem('lf_moment:ring:2026-11-09')).toBeNull();
	});

	it('a different key is a different moment', () => {
		markOnce('offer:7:12');
		const { result, rerender } = renderHook(({ k }) => useOnce(k), {
			initialProps: { k: 'offer:7:12' },
		});
		expect(result.current.seen).toBe(true);
		rerender({ k: 'offer:7:13' });
		expect(result.current.seen).toBe(false);
	});

	it('survives a throwing localStorage: unseen, and mark does nothing', () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		const { result } = renderHook(() => useOnce('offer:1:1'));
		expect(result.current.seen).toBe(false);
		act(() => result.current.mark());
		expect(result.current.seen).toBe(false);
		expect(() => markOnce('offer:1:1')).not.toThrow();
		expect(seenOnce('offer:1:1')).toBe(false);
	});
});
