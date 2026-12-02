import { m, useReducedMotion } from 'motion/react';

/** How far the flag sits down the pole before it runs up (units of the 256 grid). */
export const LOWERED = 120;

/**
 * The planted l's small cut (docs/brand/symbol-small.svg), sized for a badge: the L takes the
 * text colour, the flag the brand flag colour. Decorative: the badge text and the announcement
 * carry the meaning. When `raised`, the flag runs up the pole and unfurls on mount, unless motion
 * is reduced or `instant` (a skipped moment) asks for the end state.
 */
export function Flag({
	raised,
	instant = false,
	className,
}: {
	raised: boolean;
	instant?: boolean;
	className?: string;
}) {
	const still = useReducedMotion();
	return (
		<svg
			viewBox="40 8 176 228"
			width="12"
			height="15.5"
			aria-hidden="true"
			data-raised={raised}
			className={className}
		>
			<path fill="currentColor" d="M44.70 14h34V196h132.60V230H44.70z" />
			<m.path
				d="M78.70 31h89.25l-29.75 29.75 29.75 29.75H78.70z"
				fill="var(--brand-flag)"
				style={{ transformBox: 'fill-box', originX: 0 }}
				initial={still || instant || !raised ? false : { y: LOWERED, scaleX: 0.35 }}
				animate={raised ? { y: 0, scaleX: 1 } : { y: LOWERED, scaleX: 0.35 }}
				// A skipped moment snaps to the end state; it never finishes the climb.
				transition={
					instant ? { duration: 0 } : { delay: 0.3, duration: 0.8, ease: [0.16, 1, 0.3, 1] }
				}
			/>
		</svg>
	);
}
