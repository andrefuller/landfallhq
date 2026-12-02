import { cn } from 'cn';
import { SearchIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ModelInfo } from '../../../../shared/ai';
import { priceText } from './format';

type Option = { id: string; price?: string; typed?: boolean };

/**
 * A searchable list of the provider's models (ARIA combobox, list autocomplete). Typing keeps
 * the text as the model id even without a pick, and the last option always offers it as typed.
 * Renders a label and the field as two siblings, so the caller lays them out.
 */
export function ModelCombobox({
	id,
	label,
	value,
	models,
	onChange,
}: {
	id: string;
	label: string;
	value: string;
	models: ModelInfo[];
	onChange: (id: string) => void;
}) {
	// What's typed since the field was last picked or left; null shows `value` and every model.
	const [query, setQuery] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(-1);
	const listId = `${id}-list`;
	const q = (query ?? '').trim();
	const options: Option[] = models
		.filter((m) => m.id.toLowerCase().includes(q.toLowerCase()))
		.map((m) => ({ id: m.id, price: priceText(m) }));
	if (q && !models.some((m) => m.id === q)) options.push({ id: q, typed: true });
	const current = models.find((m) => m.id === value);
	const shown = open && options.length > 0;

	useEffect(() => {
		if (active >= 0)
			document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
	}, [active, listId]);

	const pick = (o: Option) => {
		onChange(o.id);
		setQuery(null);
		setOpen(false);
		setActive(-1);
	};
	const move = (step: number) => {
		if (!open) {
			setOpen(true);
			setActive(step > 0 ? 0 : options.length - 1);
			return;
		}
		if (options.length) setActive((i) => (i + step + options.length) % options.length);
	};
	const onKeyDown = (e: React.KeyboardEvent) => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			move(e.key === 'ArrowDown' ? 1 : -1);
		} else if (e.key === 'Enter' && shown) {
			// Keep Enter from submitting the form while the list is open.
			e.preventDefault();
			const o = options[active];
			if (o) pick(o);
			else setOpen(false);
		} else if (e.key === 'Escape' && open) {
			e.preventDefault();
			setOpen(false);
			setActive(-1);
		}
	};

	return (
		<>
			<Label htmlFor={id}>{label}</Label>
			<div className="grid min-w-0 gap-g5 md:max-w-md">
				<div className="relative">
					<SearchIcon
						aria-hidden
						className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 size-4 text-muted-foreground"
					/>
					<Input
						id={id}
						role="combobox"
						aria-expanded={shown}
						aria-controls={listId}
						aria-autocomplete="list"
						aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
						autoComplete="off"
						spellCheck={false}
						required
						maxLength={100}
						className="h-11 pl-g34 font-mono md:h-9"
						value={query ?? value}
						onChange={(e) => {
							setQuery(e.target.value);
							setOpen(true);
							setActive(-1);
							onChange(e.target.value);
						}}
						onClick={() => setOpen(true)}
						onKeyDown={onKeyDown}
						onBlur={() => {
							setQuery(null);
							setOpen(false);
							setActive(-1);
						}}
					/>
				</div>
				{/* In the flow rather than floating, so the card's rounded clip never cuts it off. */}
				<div
					id={listId}
					role="listbox"
					aria-label={`${label} options`}
					hidden={!shown}
					// Pressing anywhere in the list (its scrollbar too) keeps focus in the input, so blur doesn't close it.
					onMouseDown={(e) => e.preventDefault()}
					className="max-h-60 overflow-y-auto rounded-md border border-border bg-popover p-g5 text-popover-foreground shadow-sm"
				>
					{shown &&
						options.map((o, i) => (
							// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/useFocusableInteractive: focus stays on the combobox input (aria-activedescendant), which handles the keys
							<div
								key={o.typed ? `typed:${o.id}` : o.id}
								id={`${listId}-${i}`}
								role="option"
								aria-selected={i === active}
								onClick={() => pick(o)}
								className={cn(
									'flex min-h-11 cursor-pointer items-center justify-between gap-g13 rounded px-g8 text-body md:min-h-8',
									i === active && 'bg-accent text-accent-foreground',
								)}
							>
								{o.typed ? (
									<span className="text-muted-foreground text-small">Use '{o.id}' as typed</span>
								) : (
									<>
										<span className="truncate font-mono">{o.id}</span>
										{o.price && (
											<span className="shrink-0 text-muted-foreground text-small">{o.price}</span>
										)}
									</>
								)}
							</div>
						))}
				</div>
				{!shown && current && priceText(current) && (
					<p className="text-muted-foreground text-small">{priceText(current)}</p>
				)}
			</div>
		</>
	);
}
