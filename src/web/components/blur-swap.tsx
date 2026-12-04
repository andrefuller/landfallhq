import { m, useReducedMotion } from 'motion/react';
import { type ReactNode, useEffect, useState } from 'react';
import { SWAP_MS } from '@/lib/motion-timing';

const CLEAR = { opacity: 1, filter: 'blur(0px)' };
const BLURRED = { opacity: 0, filter: 'blur(4px)' };
const CELL = 'col-start-1 row-start-1 inline-flex items-center gap-[inherit]';

/**
 * Content that crossfades, with a short blur, into its next version when `swapKey` changes. The
 * old one stays for SWAP_MS in the same spot, hidden from screen readers, then goes. With Reduce
 * Motion, or `quiet`, it swaps at once.
 */
export function BlurSwap({
	swapKey,
	quiet = false,
	children,
}: {
	swapKey: string;
	quiet?: boolean;
	children: ReactNode;
}) {
	const still = useReducedMotion() ?? false;
	const [current, setCurrent] = useState({ key: swapKey, node: children });
	const [old, setOld] = useState<{ key: string; node: ReactNode } | null>(null);
	if (swapKey !== current.key) {
		setOld(still || quiet ? null : current);
		setCurrent({ key: swapKey, node: children });
	} else if (children !== current.node) setCurrent({ key: swapKey, node: children });
	useEffect(() => {
		if (!old) return;
		const t = setTimeout(() => setOld(null), SWAP_MS);
		return () => clearTimeout(t);
	}, [old]);
	const timing = { duration: SWAP_MS / 1000, ease: 'easeOut' } as const;
	return (
		<span className="inline-grid gap-[inherit]">
			{old && (
				<m.span
					key={`old-${old.key}`}
					aria-hidden="true"
					className={CELL}
					initial={CLEAR}
					animate={BLURRED}
					transition={timing}
				>
					{old.node}
				</m.span>
			)}
			<m.span
				key={swapKey}
				className={CELL}
				initial={old ? BLURRED : false}
				animate={CLEAR}
				transition={timing}
			>
				{children}
			</m.span>
		</span>
	);
}
