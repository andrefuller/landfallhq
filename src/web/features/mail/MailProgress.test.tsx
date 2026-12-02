import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, mockRoutes } from '../../test-api';
import { idleProgress, running } from './fixtures';
import { MailProgressLine, useMailProgress } from './MailProgress';

function Line() {
	const { progress } = useMailProgress();
	return <MailProgressLine progress={progress} />;
}

const setHidden = (hidden: boolean) => {
	Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
	Object.defineProperty(document, 'visibilityState', {
		configurable: true,
		get: () => (hidden ? 'hidden' : 'visible'),
	});
	document.dispatchEvent(new Event('visibilitychange'));
};

afterEach(() => {
	setHidden(false);
	vi.useRealTimers();
});

describe('useMailProgress', () => {
	it('keeps polling through one failed read during a run', async () => {
		vi.useFakeTimers();
		const answers: (() => unknown)[] = [
			() => running(3, 12, 1),
			() => json(500, { error: 'boom' }),
			() => running(9, 12, 1),
			() => idleProgress,
		];
		let asked = 0;
		mockRoutes({ 'GET /api/mail/progress': () => answers[Math.min(asked++, 3)]?.() });
		render(<Line />);
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(screen.getByText('Checking mail: 3 of 12 · 1 skipped')).toBeInTheDocument();
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(asked).toBe(2);
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(asked).toBe(3);
		expect(screen.getByText('Checking mail: 9 of 12 · 1 skipped')).toBeInTheDocument();
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(screen.queryByText(/Checking mail/)).not.toBeInTheDocument();
	});

	it('pauses while the tab is hidden and reads again when it comes back', async () => {
		vi.useFakeTimers();
		let asked = 0;
		mockRoutes({
			'GET /api/mail/progress': () => {
				asked++;
				return running(asked, 12, 0);
			},
		});
		render(<Line />);
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(asked).toBe(1);
		act(() => setHidden(true));
		await act(() => vi.advanceTimersByTimeAsync(10_000));
		expect(asked).toBe(1);
		act(() => setHidden(false));
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(asked).toBe(2);
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(asked).toBe(3);
	});
});
