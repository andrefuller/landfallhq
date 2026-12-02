import { cn } from 'cn';
import { CheckIcon, EllipsisIcon, type LucideIcon } from 'lucide-react';
import { Fragment, useId, useRef, useState } from 'react';
import { useCanHover } from '../lib/use-can-hover';
import { InfoTip } from './tip';
import { Button } from './ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from './ui/sheet';

type MenuItem = {
	label: string;
	icon?: LucideIcon;
	onSelect: () => void;
	destructive?: boolean;
	checked?: boolean;
	/** Shown but not pickable, e.g. while a change is in flight. */
	disabled?: boolean;
	/** Runs inside the tap itself in the touch sheet: a file picker opens only in the user's gesture. */
	gesture?: boolean;
};
export type MenuGroup = { heading?: string; info?: string; items: MenuItem[] };

const SWIPE_CLOSE_PX = 60;

const isRadio = (group: MenuGroup) => group.items.some((item) => item.checked !== undefined);

export function ActionMenu({
	label,
	title,
	groups,
	trigger,
}: {
	label: string;
	title?: string;
	groups: MenuGroup[];
	trigger?: React.ReactNode;
}) {
	const canHover = useCanHover();
	const [open, setOpen] = useState(false);
	const touchStartY = useRef<number | null>(null);
	const body = useRef<HTMLDivElement>(null);
	// Set when a sheet item runs, so the sheet's focus return doesn't take focus back from it.
	const picked = useRef(false);
	const infoId = useId();
	const triggerEl = trigger ?? (
		<Button
			variant="ghost"
			size="icon"
			aria-label={label}
			className={canHover ? 'size-11 md:size-8' : 'size-11'}
		>
			<EllipsisIcon aria-hidden />
		</Button>
	);

	if (canHover) {
		return (
			<DropdownMenu open={open} onOpenChange={setOpen}>
				<DropdownMenuTrigger asChild>{triggerEl}</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					{groups.map((group, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: groups have no stable id
						<Fragment key={i}>
							{i > 0 && <DropdownMenuSeparator />}
							{group.heading && (
								// Info is plain text here: Radix menus trap Tab, and arrow keys skip buttons in a label.
								<DropdownMenuLabel className="text-muted-foreground text-small">
									{group.heading}
									{group.info && (
										<span id={`${infoId}-${i}`} className="block max-w-64 font-normal">
											{group.info}
										</span>
									)}
								</DropdownMenuLabel>
							)}
							{group.items.map((item, j) => (
								<DropdownMenuItem
									// biome-ignore lint/suspicious/noArrayIndexKey: labels can repeat (two roles with one title)
									key={j}
									variant={item.destructive ? 'destructive' : 'default'}
									disabled={item.disabled}
									// A group whose items say checked or not is a pick-one set (Move to).
									{...(isRadio(group) && { role: 'menuitemradio', 'aria-checked': !!item.checked })}
									aria-describedby={group.heading && group.info ? `${infoId}-${i}` : undefined}
									onSelect={item.onSelect}
								>
									{item.icon && <item.icon aria-hidden />}
									{item.label}
									{item.checked && <CheckIcon className="ml-auto" aria-hidden />}
								</DropdownMenuItem>
							))}
						</Fragment>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		);
	}

	return (
		<Sheet open={open} onOpenChange={setOpen}>
			<SheetTrigger asChild>{triggerEl}</SheetTrigger>
			<SheetContent
				side="bottom"
				showCloseButton={false}
				aria-describedby={undefined}
				onCloseAutoFocus={(e) => {
					const ran = picked.current;
					picked.current = false;
					// The item opened something that took focus (a dialog): leave it there.
					if (ran && document.activeElement && document.activeElement !== document.body)
						e.preventDefault();
				}}
				className="max-h-[85dvh] gap-g8 rounded-t-2xl px-g8 pb-[max(1rem,env(safe-area-inset-bottom))]"
				onTouchStart={(e) => {
					// A drag that starts inside a scrolled list scrolls it; it never closes the sheet.
					const scrolled = (body.current?.scrollTop ?? 0) > 0;
					touchStartY.current = scrolled ? null : (e.touches[0]?.clientY ?? null);
				}}
				onTouchEnd={(e) => {
					const start = touchStartY.current;
					touchStartY.current = null;
					const end = e.changedTouches[0]?.clientY;
					const atTop = (body.current?.scrollTop ?? 0) === 0;
					if (start !== null && end !== undefined && atTop && end - start > SWIPE_CLOSE_PX)
						setOpen(false);
				}}
			>
				<div aria-hidden className="mx-auto mt-g8 h-1 w-9 shrink-0 rounded-full bg-border" />
				<SheetTitle className="shrink-0 truncate px-g8 text-body">{title ?? label}</SheetTitle>
				<div ref={body} data-slot="action-sheet-body" className="min-h-0 flex-1 overflow-y-auto">
					{groups.map((group, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: groups have no stable id
						<div key={i} className={cn(i > 0 && 'border-border border-t pt-g5')}>
							{group.heading && (
								<div className="flex items-center justify-between px-g8 text-muted-foreground text-small">
									{group.heading}
									{group.info && <InfoTip label={`About ${group.heading}`}>{group.info}</InfoTip>}
								</div>
							)}
							{group.items.map((item, j) => (
								<button
									// biome-ignore lint/suspicious/noArrayIndexKey: labels can repeat (two roles with one title)
									key={j}
									type="button"
									disabled={item.disabled}
									// Buttons in a dialog, not a menu: aria-current marks the one in use.
									aria-current={item.checked ? 'true' : undefined}
									onClick={() => {
										setOpen(false);
										picked.current = true;
										// After the close starts, so a dialog the item opens isn't fought by the sheet's
										// focus trap. A file picker takes no focus and needs the tap itself.
										if (item.gesture) item.onSelect();
										else setTimeout(item.onSelect, 0);
									}}
									className={cn(
										'flex h-11 w-full items-center gap-g13 rounded-md px-g8 text-left text-body active:bg-accent disabled:opacity-50',
										item.destructive && 'text-destructive',
									)}
								>
									{item.icon && <item.icon className="size-4 shrink-0" aria-hidden />}
									<span className="flex-1">{item.label}</span>
									{item.checked && <CheckIcon className="size-4" aria-hidden />}
								</button>
							))}
						</div>
					))}
				</div>
			</SheetContent>
		</Sheet>
	);
}
