import { m, useReducedMotion } from 'motion/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Flag } from './Flag';
import { useBeats } from './useBeats';

/** The beats, in ms from the start: about 1.4 s. */
export const OFFER_MS = { badge: 900, done: 1150 } as const;

const BEATS = { badge: OFFER_MS.badge };

/**
 * Flag raised (spec §4.1): a soft light passes across the card, the planted l's flag runs up its
 * pole in the status badge, then the badge turns to Offer. `children` gets whether the badge
 * should read Offer yet and the flag to put in that badge; `onDone` fires when the follow-up
 * should slide in. A tap or Escape skips to the end; with Reduce Motion the end state shows at
 * once. While it plays, a tap only skips: it never reaches the card under it (a Pipeline row would
 * open its job, its status button its menu). The flag sits in the badge, so the card keeps its
 * layout as the moment starts and ends.
 */
export function FlagRaised({
	play,
	onDone,
	children,
}: {
	play: boolean;
	onDone?: () => void;
	children: ReactNode | ((offer: boolean, flag: ReactNode) => ReactNode);
}) {
	const still = useReducedMotion() ?? false;
	const { playing, skipped, at, skip } = useBeats(play, BEATS, OFFER_MS.done);
	const done = useRef(onDone);
	done.current = onDone;
	// onDone once per play: when the timeline ends, is skipped, or (Reduce Motion) at once.
	const told = useRef(false);
	useEffect(() => {
		if (!play) {
			told.current = false;
			return;
		}
		if (playing || told.current) return;
		told.current = true;
		done.current?.();
	}, [play, playing]);

	const swallow = useRef(false);

	const offer = play && at('badge');
	const flag = play ? (
		<Flag key={String(skipped)} raised instant={skipped} className="size-3.5! shrink-0" />
	) : null;
	const content = typeof children === 'function' ? children(offer, flag) : children;
	if (!play) return <>{content}</>;
	return (
		// A tap skips the animation; Escape does the same from the keyboard (useBeats).
		<div
			className="relative"
			// The press is the skip: taken on pointer-down (a menu trigger opens there) and its click
			// swallowed too, since by then the moment is over.
			onPointerDownCapture={(e) => {
				swallow.current = playing;
				if (!playing) return;
				e.stopPropagation();
				skip();
			}}
			onClickCapture={(e) => {
				if (!playing && !swallow.current) return;
				swallow.current = false;
				e.stopPropagation();
				if (playing) skip();
			}}
		>
			{/* The light outlasts the timeline a little; it stays mounted, faded out, once it ends. */}
			{!still && !skipped && (
				<m.div
					aria-hidden
					className="pointer-events-none absolute inset-0 rounded-[inherit]"
					style={{
						backgroundImage:
							'linear-gradient(100deg, transparent 30%, rgba(125,211,252,.22) 50%, transparent 70%)',
						backgroundSize: '250% 100%',
					}}
					initial={{ opacity: 1, backgroundPosition: '120% 0%' }}
					animate={{ opacity: 0, backgroundPosition: '-30% 0%' }}
					transition={{ delay: 0.25, duration: 1.1, ease: 'easeOut' }}
				/>
			)}
			{content}
		</div>
	);
}
