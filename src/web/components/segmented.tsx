import { cn } from 'cn';
import { useRef } from 'react';

export function Segmented<T extends string>({
	label,
	value,
	options,
	onChange,
	className,
}: {
	label: string;
	value: T;
	options: { value: T; label: React.ReactNode; disabled?: boolean }[];
	onChange: (v: T) => void;
	className?: string;
}) {
	const refs = useRef<(HTMLButtonElement | null)[]>([]);
	const go = (next: number) => {
		refs.current[next]?.focus();
		const opt = options[next];
		if (opt) onChange(opt.value);
	};
	const enabled = options.flatMap((o, i) => (o.disabled ? [] : [i]));
	const move = (e: React.KeyboardEvent, i: number) => {
		const step =
			e.key === 'ArrowRight' || e.key === 'ArrowDown'
				? 1
				: e.key === 'ArrowLeft' || e.key === 'ArrowUp'
					? -1
					: 0;
		const edge = e.key === 'Home' ? enabled[0] : e.key === 'End' ? enabled.at(-1) : undefined;
		if (!step && edge === undefined) return;
		e.preventDefault();
		if (edge !== undefined) return go(edge);
		// The next enabled option in that direction, wrapping.
		for (let k = 1; k < options.length; k++) {
			const next = (i + step * k + options.length * k) % options.length;
			if (!options[next]?.disabled) return go(next);
		}
	};
	const selected = options.findIndex((o) => o.value === value);
	return (
		<div
			role="radiogroup"
			aria-label={label}
			className={cn('inline-flex rounded-lg border border-border bg-background p-g3', className)}
		>
			{options.map((o, i) => {
				const checked = o.value === value;
				return (
					// biome-ignore lint/a11y/useSemanticElements: styled segmented buttons, not native radios
					<button
						key={o.value}
						ref={(el) => {
							refs.current[i] = el;
						}}
						type="button"
						role="radio"
						aria-checked={checked}
						disabled={o.disabled}
						tabIndex={checked || (selected < 0 && i === enabled[0]) ? 0 : -1}
						onClick={() => onChange(o.value)}
						onKeyDown={(e) => move(e, i)}
						className={cn(
							'h-11 rounded-md px-g13 text-body disabled:cursor-not-allowed disabled:opacity-50 md:h-8',
							checked
								? 'bg-card font-medium text-foreground shadow-sm'
								: 'text-muted-foreground hover:text-foreground',
						)}
					>
						{o.label}
					</button>
				);
			})}
		</div>
	);
}
