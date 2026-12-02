import { useCallback, useEffect, useRef, useState } from 'react';

/** Movement (px) before the gesture is called horizontal or vertical. */
const LOCK_AT = 10;

type Gesture = { x: number; y: number; id: number; lock: 'h' | 'v' | null };

/**
 * Touch swipe left/right. It locks to horizontal only if the first 10 px of movement is more
 * horizontal than vertical; otherwise it lets go so the page scrolls. A direction with no handler
 * doesn't move.
 *
 * Touch events, not pointer events: iPhone Safari cancels a pointer gesture as soon as it starts
 * scrolling the page, which made rows slide and snap back. Here a sideways drag calls
 * preventDefault on touchmove (a non-passive listener) so the page never takes it over, and a
 * move the browser won't let us cancel (it's already scrolling) counts as vertical.
 */
export function useSwipe({
	onLeft,
	onRight,
	threshold = 96,
}: {
	onLeft?: () => void;
	onRight?: () => void;
	threshold?: number;
}): { ref: (el: HTMLElement | null) => void; dx: number } {
	const [dx, setDx] = useState(0);
	const [el, setEl] = useState<HTMLElement | null>(null);
	const latest = useRef({ onLeft, onRight, threshold });
	latest.current = { onLeft, onRight, threshold };

	useEffect(() => {
		if (!el) return;
		let g: Gesture | null = null;
		const touchOf = (e: TouchEvent) =>
			g ? Array.from(e.changedTouches).find((t) => t.identifier === g?.id) : undefined;
		const clamp = (v: number) => {
			const { onLeft, onRight } = latest.current;
			return (v > 0 && !onRight) || (v < 0 && !onLeft) ? 0 : v;
		};
		const reset = () => {
			g = null;
			setDx(0);
		};
		const onStart = (e: TouchEvent) => {
			const t = e.touches[0];
			if (e.touches.length !== 1 || !t) {
				if (g) reset();
				return;
			}
			g = { x: t.clientX, y: t.clientY, id: t.identifier, lock: null };
		};
		const onMove = (e: TouchEvent) => {
			const t = touchOf(e);
			if (!g || !t || g.lock === 'v') return;
			const mx = t.clientX - g.x;
			const my = t.clientY - g.y;
			if (g.lock === null) {
				if (Math.max(Math.abs(mx), Math.abs(my)) < LOCK_AT) return;
				g.lock = Math.abs(mx) > Math.abs(my) && e.cancelable ? 'h' : 'v';
				if (g.lock === 'v') return;
			}
			e.preventDefault();
			setDx(clamp(mx));
		};
		const onEnd = (e: TouchEvent) => {
			const t = touchOf(e);
			if (!g || !t) return;
			const mx = t.clientX - g.x;
			const { onLeft, onRight, threshold } = latest.current;
			const fire =
				g.lock === 'h' ? (mx >= threshold ? onRight : mx <= -threshold ? onLeft : null) : null;
			reset();
			fire?.();
		};
		el.addEventListener('touchstart', onStart, { passive: true });
		el.addEventListener('touchmove', onMove, { passive: false });
		el.addEventListener('touchend', onEnd);
		el.addEventListener('touchcancel', reset);
		return () => {
			el.removeEventListener('touchstart', onStart);
			el.removeEventListener('touchmove', onMove);
			el.removeEventListener('touchend', onEnd);
			el.removeEventListener('touchcancel', reset);
		};
	}, [el]);

	return { ref: useCallback((node: HTMLElement | null) => setEl(node), []), dx };
}
