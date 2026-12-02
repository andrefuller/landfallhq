import { cn } from 'cn';
import { InfoIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useEffect, useId, useRef, useState } from 'react';

/** How long the tip waits before closing once the pointer leaves, so it can cross onto the tip. */
const GRACE_MS = 150;

export function Tip({
	content,
	children,
}: {
	content: React.ReactNode;
	children: React.ReactElement;
}) {
	const [open, setOpen] = useState(false);
	const openedAt = useRef(0);
	// The pointer type of the last press on the trigger; '' after a key, so Enter or Space toggles.
	const press = useRef('');
	// Set by a click on the trigger, for the open change Radix sends right after it.
	const clicked = useRef<string | null>(null);
	const overTip = useRef(false);
	const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const id = useId();
	const cancelClose = () => clearTimeout(closing.current);
	const show = () => {
		cancelClose();
		openedAt.current = Date.now();
		setOpen(true);
	};
	const hide = () => {
		cancelClose();
		overTip.current = false;
		setOpen(false);
	};
	const hideSoon = () => {
		cancelClose();
		closing.current = setTimeout(() => setOpen(false), GRACE_MS);
	};
	useEffect(() => () => clearTimeout(closing.current), []);
	return (
		<Popover.Root
			open={open}
			onOpenChange={(next) => {
				const by = clicked.current;
				clicked.current = null;
				if (next) show();
				// A mouse is over the trigger it clicks: the tip stays. A tap focuses (opens) then clicks
				// (toggles); ignore the close that follows the open. Escape and outside presses close.
				else if (by === 'mouse') return;
				else if (by === null || by === '' || Date.now() - openedAt.current > 400) hide();
			}}
		>
			<Popover.Trigger
				asChild
				aria-haspopup={false}
				// Radix points this at its own content id, which this tooltip replaces.
				aria-controls={undefined}
				aria-describedby={open ? id : undefined}
				onPointerDown={(e) => {
					press.current = e.pointerType || 'mouse';
				}}
				onKeyDown={() => {
					press.current = '';
				}}
				onClick={() => {
					clicked.current = press.current;
				}}
				onPointerEnter={(e) => e.pointerType === 'mouse' && show()}
				onPointerLeave={(e) => e.pointerType === 'mouse' && hideSoon()}
				onFocus={show}
				onBlur={() => !overTip.current && hide()}
			>
				{children}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Content
					id={id}
					role="tooltip"
					side="top"
					sideOffset={6}
					collisionPadding={8}
					onOpenAutoFocus={(e) => e.preventDefault()}
					onCloseAutoFocus={(e) => e.preventDefault()}
					onPointerEnter={(e) => {
						if (e.pointerType !== 'mouse') return;
						overTip.current = true;
						cancelClose();
					}}
					onPointerLeave={(e) => {
						if (e.pointerType !== 'mouse') return;
						overTip.current = false;
						hideSoon();
					}}
					className="z-50 max-w-64 rounded-md border border-border bg-popover px-g8 py-g5 text-popover-foreground text-small shadow-md"
				>
					{content}
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}

export function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<Tip content={children}>
			<button
				type="button"
				aria-label={label}
				className={cn(
					'inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground md:size-6',
				)}
			>
				<InfoIcon className="size-4" aria-hidden />
			</button>
		</Tip>
	);
}
