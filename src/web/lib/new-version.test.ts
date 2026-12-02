import { describe, expect, it, vi } from 'vitest';
import { reloadForNewVersion, reloadPending, watchForNewVersion } from './new-version';

describe('reloadForNewVersion', () => {
	it('reloads once, and says a reload is pending', () => {
		const reload = vi.fn();
		expect(reloadForNewVersion(1_000_000, reload)).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(reloadPending()).toBe(true);
		// A second failed file while that reload runs doesn't reload again.
		expect(reloadForNewVersion(1_000_100, reload)).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it('right after a reload (within 10 s), it lets the error show instead of looping', () => {
		sessionStorage.setItem('lfq.newVersionReloadAt', String(1_000_000));
		const reload = vi.fn();
		expect(reloadForNewVersion(1_009_000, reload)).toBe(false);
		expect(reload).not.toHaveBeenCalled();
		expect(reloadForNewVersion(1_011_000, reload)).toBe(true);
	});

	it('without browser storage it never reloads, so it can never loop', () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		const reload = vi.fn();
		expect(reloadForNewVersion(1_000_000, reload)).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});

	it("Vite's load-error event starts it", () => {
		const reload = vi.fn();
		watchForNewVersion(reload);
		window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
		expect(reload).toHaveBeenCalledTimes(1);
	});
});
