import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useCanHover } from './use-can-hover';

/** A matchMedia whose "(hover: none)" answer can change while mounted. */
function fakeMedia(hoverNone: boolean) {
	let matches = hoverNone;
	const listeners = new Set<() => void>();
	vi.spyOn(window, 'matchMedia').mockImplementation(
		(query: string) =>
			({
				get matches() {
					return query === '(hover: none)' && matches;
				},
				media: query,
				addEventListener: (_: string, fn: () => void) => listeners.add(fn),
				removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
			}) as unknown as MediaQueryList,
	);
	return {
		set(next: boolean) {
			matches = next;
			for (const fn of listeners) fn();
		},
		listeners,
	};
}

describe('useCanHover', () => {
	it('is true with a mouse and false on a touch-first device', () => {
		fakeMedia(false);
		const mouse = renderHook(() => useCanHover());
		expect(mouse.result.current).toBe(true);
		mouse.unmount();
		fakeMedia(true);
		expect(renderHook(() => useCanHover()).result.current).toBe(false);
	});

	it('follows a change of input device, and stops listening when unmounted', () => {
		const media = fakeMedia(false);
		const { result, unmount } = renderHook(() => useCanHover());
		act(() => media.set(true));
		expect(result.current).toBe(false);
		act(() => media.set(false));
		expect(result.current).toBe(true);
		unmount();
		expect(media.listeners.size).toBe(0);
	});

	it('shares one listener between every component that asks', () => {
		const media = fakeMedia(false);
		const a = renderHook(() => useCanHover());
		const b = renderHook(() => useCanHover());
		expect(media.listeners.size).toBe(1);
		act(() => media.set(true));
		expect(a.result.current).toBe(false);
		expect(b.result.current).toBe(false);
		a.unmount();
		expect(media.listeners.size).toBe(1);
		b.unmount();
		expect(media.listeners.size).toBe(0);
	});
});
