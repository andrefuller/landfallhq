import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyButton } from './copy-button';

function clipboard(value: unknown) {
	Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

afterEach(() => vi.useRealTimers());

/** Fake timeouts; a click is fired and its clipboard promise settled inside act. */
function fakeTimers() {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	return {
		click: async (el: HTMLElement) => {
			await act(async () => {
				fireEvent.click(el);
			});
		},
	};
}

describe('CopyButton', () => {
	it('writes to the clipboard and shows Copied, then Copy again after 2 seconds', async () => {
		const user = fakeTimers();
		const writeText = vi.fn().mockResolvedValue(undefined);
		clipboard({ writeText });
		render(<CopyButton text="hello" label="salary" />);
		await user.click(screen.getByRole('button', { name: 'Copy salary' }));
		expect(writeText).toHaveBeenCalledWith('hello');
		const button = screen.getByRole('button', { name: 'Copy salary' });
		expect(button).toHaveTextContent('Copied');
		act(() => vi.advanceTimersByTime(1999));
		expect(button).toHaveTextContent('Copied');
		act(() => vi.advanceTimersByTime(1));
		expect(button).toHaveTextContent('Copy');
	});

	it('announces Copied in a status outside the labelled button, and clears it after', async () => {
		const user = fakeTimers();
		clipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
		render(<CopyButton text="hello" label="salary" />);
		const status = screen.getByRole('status');
		expect(screen.getByRole('button', { name: 'Copy salary' })).not.toContainElement(status);
		expect(status).toBeEmptyDOMElement();
		await user.click(screen.getByRole('button', { name: 'Copy salary' }));
		expect(status).toHaveTextContent('Copied salary');
		act(() => vi.advanceTimersByTime(2000));
		expect(status).toBeEmptyDOMElement();
	});

	it('clears its timer when unmounted', async () => {
		const user = fakeTimers();
		clipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
		const { unmount } = render(<CopyButton text="hello" />);
		await user.click(screen.getByRole('button', { name: 'Copy' }));
		expect(vi.getTimerCount()).toBe(1);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('is just Copy without a label', () => {
		render(<CopyButton text="x" />);
		expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
	});

	it('shows Copy failed when writeText rejects', async () => {
		clipboard({ writeText: () => Promise.reject(new Error('no')) });
		render(<CopyButton text="hello" />);
		await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
		expect(await screen.findByRole('status')).toHaveTextContent('Copy failed');
		expect(screen.getByRole('button', { name: 'Copy' })).toHaveTextContent('Copy failed');
	});

	it('shows Copy failed when the clipboard API is missing', async () => {
		clipboard(undefined);
		render(<CopyButton text="hello" />);
		await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Copy' })).toHaveTextContent('Copy failed'),
		);
	});
});
