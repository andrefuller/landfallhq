import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { FlagRaised, OFFER_MS } from './FlagRaised';

const motion = vi.hoisted(() => ({ still: false }));
vi.mock('motion/react', async (original) => ({
	...(await original<typeof import('motion/react')>()),
	useReducedMotion: () => motion.still,
}));

afterEach(() => {
	motion.still = false;
	vi.useRealTimers();
});

function mount(play: boolean, onDone = vi.fn()) {
	const view = render(
		<FlagRaised play={play} onDone={onDone}>
			{(offer, flag) => (
				<span data-testid="badge">
					{flag}
					{offer ? 'Offer' : 'Interviewing'}
				</span>
			)}
		</FlagRaised>,
	);
	return { onDone, view };
}

describe('FlagRaised', () => {
	it('keeps the old badge until the badge step, then reads Offer, then calls onDone', async () => {
		vi.useFakeTimers();
		const { onDone } = mount(true);
		expect(screen.getByTestId('badge')).toHaveTextContent('Interviewing');
		await act(() => vi.advanceTimersByTimeAsync(OFFER_MS.badge - 1));
		expect(screen.getByTestId('badge')).toHaveTextContent('Interviewing');
		expect(onDone).not.toHaveBeenCalled();
		await act(() => vi.advanceTimersByTimeAsync(1));
		expect(screen.getByTestId('badge')).toHaveTextContent('Offer');
		expect(onDone).not.toHaveBeenCalled();
		await act(() => vi.advanceTimersByTimeAsync(OFFER_MS.done - OFFER_MS.badge));
		expect(onDone).toHaveBeenCalledTimes(1);
		expect(OFFER_MS.done).toBeLessThanOrEqual(1400);
	});

	it('does nothing while play is false', async () => {
		vi.useFakeTimers();
		const { onDone } = mount(false);
		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(screen.getByTestId('badge')).toHaveTextContent('Interviewing');
		expect(onDone).not.toHaveBeenCalled();
		expect(document.querySelector('svg[data-raised]')).toBeNull();
	});

	it('Escape skips to the end state', () => {
		vi.useFakeTimers();
		const { onDone } = mount(true);
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(screen.getByTestId('badge')).toHaveTextContent('Offer');
		expect(onDone).toHaveBeenCalledTimes(1);
		act(() => vi.advanceTimersByTime(5000));
		expect(onDone).toHaveBeenCalledTimes(1);
	});

	it('a skip snaps the flag to the top at once', () => {
		vi.useFakeTimers();
		mount(true);
		const flag = () => document.querySelector('svg[data-raised] path + path') as SVGPathElement;
		expect(flag().style.transform).toBe('translateY(120px) scaleX(0.35)');
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(flag().style.transform).toBe('none');
	});

	it('the first Escape only skips: a sheet around the moment stays open', async () => {
		vi.useFakeTimers();
		const onOpenChange = vi.fn();
		const onDone = vi.fn();
		render(
			<Sheet open onOpenChange={onOpenChange}>
				<SheetContent>
					<SheetTitle>Job</SheetTitle>
					<FlagRaised play onDone={onDone}>
						{(offer) => <span data-testid="badge">{offer ? 'Offer' : 'Interviewing'}</span>}
					</FlagRaised>
				</SheetContent>
			</Sheet>,
		);
		fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(onDone).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId('badge')).toHaveTextContent('Offer');
		// Once the moment is over, Escape closes the sheet as usual.
		fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('a tap on the moment skips to the end state', () => {
		vi.useFakeTimers();
		const { onDone } = mount(true);
		fireEvent.click(screen.getByTestId('badge'));
		expect(screen.getByTestId('badge')).toHaveTextContent('Offer');
		expect(onDone).toHaveBeenCalledTimes(1);
	});

	it('a tap mid-moment only skips: it never reaches the card under it', () => {
		vi.useFakeTimers();
		const onCard = vi.fn();
		const onDone = vi.fn();
		render(
			<FlagRaised play onDone={onDone}>
				{(offer) => (
					<button type="button" onClick={onCard}>
						{offer ? 'Offer' : 'Interviewing'}
					</button>
				)}
			</FlagRaised>,
		);
		fireEvent.click(screen.getByRole('button'));
		expect(onCard).not.toHaveBeenCalled();
		expect(onDone).toHaveBeenCalledTimes(1);
		expect(screen.getByRole('button')).toHaveTextContent('Offer');
		// Once it's over, taps reach the card again.
		fireEvent.click(screen.getByRole('button'));
		expect(onCard).toHaveBeenCalledTimes(1);
	});

	it('a press mid-moment skips on pointer-down and swallows its click', () => {
		vi.useFakeTimers();
		const onDown = vi.fn();
		const onCard = vi.fn();
		render(
			<FlagRaised play>
				{(offer) => (
					<button type="button" onPointerDown={onDown} onClick={onCard}>
						{offer ? 'Offer' : 'Interviewing'}
					</button>
				)}
			</FlagRaised>,
		);
		const button = screen.getByRole('button');
		fireEvent.pointerDown(button);
		expect(button).toHaveTextContent('Offer');
		fireEvent.click(button);
		expect(onDown).not.toHaveBeenCalled();
		expect(onCard).not.toHaveBeenCalled();
		// The next press is the card's again.
		fireEvent.pointerDown(button);
		fireEvent.click(button);
		expect(onDown).toHaveBeenCalledTimes(1);
		expect(onCard).toHaveBeenCalledTimes(1);
	});

	it('the flag runs up in the badge: the content keeps its layout, and it goes once played', () => {
		vi.useFakeTimers();
		const { view } = mount(true);
		const badge = screen.getByTestId('badge');
		// The content sits straight in the moment's wrapper, which adds no padding of its own.
		expect(badge.parentElement?.className).toBe('relative');
		expect(badge.querySelector('svg[data-raised="true"]')).not.toBeNull();
		view.rerender(
			<FlagRaised play={false}>
				{(offer, flag) => (
					<span data-testid="badge">
						{flag}
						{offer ? 'Offer' : 'Interviewing'}
					</span>
				)}
			</FlagRaised>,
		);
		expect(document.querySelector('svg[data-raised]')).toBeNull();
	});

	it('with Reduce Motion shows the end state at once and calls onDone', () => {
		motion.still = true;
		const { onDone } = mount(true);
		expect(screen.getByTestId('badge')).toHaveTextContent('Offer');
		expect(document.querySelector('svg[data-raised="true"]')).not.toBeNull();
		expect(onDone).toHaveBeenCalledTimes(1);
	});
});
