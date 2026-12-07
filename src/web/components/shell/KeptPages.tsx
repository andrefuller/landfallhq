import { m, useReducedMotion } from 'motion/react';
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from 'react';
import { type Location, useLocation } from 'react-router';

/**
 * How long the last page stays up while the next one loads. Past this the next shows anyway,
 * with its own Loading…, so a slow load still answers the click.
 */
export const KEEP_MAX_MS = 500;

/** One key per page: every chat path shares one, so /ask → /ask/:id keeps the chat mounted. */
export const pageKey = (pathname: string) => (/^\/ask(?:\/|$)/.test(pathname) ? '/ask' : pathname);

/** A page's hold on being shown: taken while something in it says Loading…, given back after. */
const Hold = createContext<(() => () => void) | null>(null);

/** Keeps the page this is in from replacing the last page while mounted. Loading… calls it. */
export function useHoldPage() {
	const hold = useContext(Hold);
	useLayoutEffect(() => hold?.(), [hold]);
}

type Entry = { key: string; location: Location };

/**
 * The pages, switched without a Loading… flash: on a switch the last page stays on screen while
 * the next one mounts out of sight, and the next replaces it once nothing in it says Loading…
 * (or after KEEP_MAX_MS). Each page renders at its own location, so the one being left doesn't
 * see the new URL. Moves within a page (its search, /ask → /ask/:id) render in place.
 */
export function KeptPages({ children }: { children: (location: Location) => ReactNode }) {
	const location = useLocation();
	const still = useReducedMotion();
	const key = pageKey(location.pathname);
	const [shown, setShown] = useState<Entry>({ key, location });
	const next = key === shown.key ? null : { key, location };
	const latest = useRef(next);
	latest.current = next;
	const showNext = useCallback(() => {
		if (latest.current) setShown(latest.current);
	}, []);
	useEffect(() => {
		if (!next?.key) return;
		const t = setTimeout(showNext, KEEP_MAX_MS);
		return () => clearTimeout(t);
	}, [next?.key, showNext]);

	const pages = next ? [shown, next] : [{ key, location }];
	return (
		<div className="relative" aria-busy={next ? true : undefined}>
			{pages.map((p) => (
				<Page key={p.key} waiting={p === next} still={!!still} onReady={showNext}>
					{children(p.location)}
				</Page>
			))}
		</div>
	);
}

function Page({
	waiting,
	still,
	onReady,
	children,
}: {
	waiting: boolean;
	still: boolean;
	onReady: () => void;
	children: ReactNode;
}) {
	const holds = useRef(0);
	// Bumped when a hold is given back, to look again once that commit settles (a Loading… can
	// go and another come in the same commit: a page's code arriving, then its data loading).
	const [given, setGiven] = useState(0);
	const hold = useCallback(() => {
		holds.current++;
		return () => {
			holds.current--;
			setGiven((n) => n + 1);
		};
	}, []);
	// Layout effects: a page with nothing loading takes over before the browser paints it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: given re-checks after a hold goes
	useLayoutEffect(() => {
		if (waiting && holds.current === 0) onReady();
	}, [waiting, given, onReady]);
	return (
		<Hold.Provider value={hold}>
			<m.div
				// Out of sight and out of reach until shown, at the page's width, so what it lays out
				// while waiting is laid out right. No height: it doesn't stretch the page meanwhile.
				className={waiting ? 'invisible absolute inset-x-0 top-0 h-0 overflow-hidden' : undefined}
				inert={waiting}
				aria-hidden={waiting || undefined}
				initial={still ? false : { opacity: 0, y: 8 }}
				animate={waiting ? undefined : { opacity: 1, y: 0 }}
				transition={{ duration: 0.2, ease: 'easeOut' }}
			>
				{children}
			</m.div>
		</Hold.Provider>
	);
}
