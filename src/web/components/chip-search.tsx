import { cn } from 'cn';
import { XIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { composing } from '@/lib/keys';
import { type Chip, chipKey, type Suggestion } from '../lib/chips';
import { Button } from './ui/button';
import { Input } from './ui/input';

type Props = {
	/** Accessible name, e.g. "Search jobs". */
	label: string;
	chips: Chip[];
	text: string;
	suggestions: Suggestion[];
	onChipsChange: (chips: Chip[]) => void;
	onTextChange: (text: string) => void;
	/** Return true when the caller handled the pick itself; no chip is added then. */
	onPick?: (s: Suggestion) => boolean;
	/** Omitted: no count line and no Clear button. Null: Clear without numbers (not known yet). */
	count?: { shown: number; total: number; noun?: string } | null;
	className?: string;
};

export function ChipSearch({
	label,
	chips,
	text,
	suggestions,
	onChipsChange,
	onTextChange,
	onPick,
	count,
	className,
}: Props) {
	const id = useId();
	const listId = `${id}-list`;
	// The highlighted option, by key: when the suggestions change it is found again or gone, so
	// aria-activedescendant never names an option that isn't rendered, not even for one render.
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const [closed, setClosed] = useState(false);
	const signature = suggestions.map(chipKey).join('|');
	// New text or new suggestions: start again with nothing highlighted and the list allowed to
	// open. Reset during render, so the stale highlight never reaches the screen.
	const resetOn = `${text}\u0000${signature}`;
	const [seen, setSeen] = useState(resetOn);
	if (seen !== resetOn) {
		setSeen(resetOn);
		setActiveKey(null);
		setClosed(false);
	}
	const open = !closed && text.trim() !== '' && suggestions.length > 0;
	const optionId = (i: number) => `${id}-opt-${i}`;
	const active = activeKey === null ? -1 : suggestions.findIndex((s) => chipKey(s) === activeKey);
	const highlight = (i: number) => setActiveKey(chipKey(suggestions[i] as Suggestion));

	function pick(s: Suggestion) {
		const { count: _count, ...chip } = s;
		const present = chips.some((c) => chipKey(c) === chipKey(chip));
		if (!onPick?.(s) && !present) onChipsChange([...chips, chip]);
		onTextChange('');
	}

	function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
		if (e.key === 'ArrowDown' && suggestions.length > 0) {
			e.preventDefault();
			setClosed(false);
			highlight((active + 1) % suggestions.length);
		} else if (e.key === 'ArrowUp' && suggestions.length > 0) {
			e.preventDefault();
			setClosed(false);
			highlight(active <= 0 ? suggestions.length - 1 : active - 1);
		} else if (e.key === 'Enter' && !composing(e)) {
			// (An Enter that picks a word in an input method leaves the suggestions alone.)
			const s = open ? suggestions[active] : undefined;
			if (s) {
				e.preventDefault();
				pick(s);
			} else {
				// Nothing highlighted: the typed text stays as the filter and the list gets out of the way.
				setClosed(true);
			}
		} else if (e.key === 'Escape') {
			setClosed(true);
		} else if (e.key === 'Backspace' && text === '' && chips.length > 0) {
			onChipsChange(chips.slice(0, -1));
		}
	}

	return (
		<div className={cn('sticky top-14 z-20 bg-background py-g8 md:top-[65px]', className)}>
			<div className="relative">
				<div className="flex flex-wrap items-center gap-g5 rounded-md border border-input px-g8 py-g5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
					{chips.map((c) => (
						<button
							key={chipKey(c)}
							type="button"
							aria-label={`Remove ${c.kindLabel}: ${c.label}`}
							onClick={() => onChipsChange(chips.filter((x) => chipKey(x) !== chipKey(c)))}
							className="inline-flex h-11 items-center md:h-7 gap-g5 rounded-md bg-secondary px-g8 text-body"
						>
							<span className="text-[10px] text-muted-foreground uppercase tracking-wide">
								{c.kindLabel}
							</span>
							{c.label}
							<XIcon className="size-3" aria-hidden />
						</button>
					))}
					<Input
						role="combobox"
						aria-label={label}
						aria-expanded={open}
						// Only while the list is in the page: it names an element that must exist.
						aria-controls={open ? listId : undefined}
						aria-autocomplete="list"
						aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
						placeholder="Search…"
						value={text}
						onChange={(e) => onTextChange(e.target.value)}
						onKeyDown={onKeyDown}
						// A phone has no Escape: leaving the box closes the list. Options keep focus on mousedown.
						onBlur={() => setClosed(true)}
						className="h-11 min-w-32 flex-1 border-0 px-g5 text-body shadow-none focus-visible:ring-0 md:h-9"
					/>
				</div>
				{open && (
					<div
						id={listId}
						role="listbox"
						aria-label={`${label} suggestions`}
						className="absolute inset-x-0 top-full z-30 mt-g5 max-h-72 overflow-y-auto rounded-md border bg-popover p-g5 text-popover-foreground shadow-md"
					>
						{suggestions.map((s, i) => {
							return (
								// biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input (aria-activedescendant)
								// biome-ignore lint/a11y/useKeyWithClickEvents: the input handles the keys
								<div
									key={chipKey(s)}
									id={optionId(i)}
									role="option"
									aria-selected={i === active}
									// Keep focus in the input so a click doesn't blur and close the list.
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => pick(s)}
									className={cn(
										'flex h-11 cursor-pointer items-center gap-g8 rounded-sm px-g8 text-body md:h-9',
										i === active && 'bg-accent text-accent-foreground',
									)}
								>
									<span className="w-16 shrink-0 text-[10px] text-muted-foreground uppercase tracking-wide">
										{s.kindLabel}
									</span>
									<span className="flex-1 truncate">{s.label}</span>
									<span className="text-muted-foreground tabular-nums">{s.count}</span>
								</div>
							);
						})}
					</div>
				)}
			</div>
			{count !== undefined && (
				<p className="mt-g5 flex items-center gap-g8 text-muted-foreground text-body">
					{count && (
						<span>
							{count.shown} of {count.total}
							{count.noun ? ` ${count.noun}` : ''}
						</span>
					)}
					<Button
						variant="link"
						className="h-auto min-h-11 px-g8 py-0 md:min-h-0 md:px-0"
						onClick={() => {
							onChipsChange([]);
							onTextChange('');
						}}
					>
						Clear
					</Button>
				</p>
			)}
		</div>
	);
}
