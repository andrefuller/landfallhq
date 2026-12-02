import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { usePhone } from './usePhone';

const original = window.matchMedia;
afterEach(() => {
	window.matchMedia = original;
});

/** A phone-width media query whose matches can be flipped; counts its listeners. */
function fakeQuery(matches: boolean) {
	const listeners = new Set<() => void>();
	const mq = {
		matches,
		media: '(max-width: 767px)',
		adds: 0,
		removes: 0,
		addEventListener: (_: string, l: () => void) => {
			mq.adds++;
			listeners.add(l);
		},
		removeEventListener: (_: string, l: () => void) => {
			mq.removes++;
			listeners.delete(l);
		},
		flip(next: boolean) {
			mq.matches = next;
			for (const l of listeners) l();
		},
	};
	window.matchMedia = ((q: string) =>
		q.includes('max-width') ? mq : original.call(window, q)) as unknown as typeof window.matchMedia;
	return mq;
}

function Probe({ name }: { name: string }) {
	return <p>{`${name}: ${usePhone() ? 'phone' : 'desktop'}`}</p>;
}

describe('usePhone', () => {
	it('every component shares one media-query subscription, and all follow a change', () => {
		const mq = fakeQuery(false);
		const { unmount } = render(
			<>
				<Probe name="a" />
				<Probe name="b" />
				<Probe name="c" />
			</>,
		);
		expect(screen.getByText('a: desktop')).toBeInTheDocument();
		expect(mq.adds).toBe(1);
		act(() => mq.flip(true));
		expect(screen.getByText('a: phone')).toBeInTheDocument();
		expect(screen.getByText('c: phone')).toBeInTheDocument();
		unmount();
		expect(mq.removes).toBe(1);
	});

	it('reads the screen on first render', () => {
		fakeQuery(true);
		render(<Probe name="a" />);
		expect(screen.getByText('a: phone')).toBeInTheDocument();
	});
});
