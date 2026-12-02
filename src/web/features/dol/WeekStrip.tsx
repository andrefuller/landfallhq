import { cn } from 'cn';
import type { DolRun } from '../../../shared/api';

const MONTH = 'JFMAMJJASOND';

/** A week's label by its start: "2026-11-09" → "N9". */
export const weekLabel = (start: string) =>
	`${MONTH[Number(start.slice(5, 7)) - 1]}${Number(start.slice(8, 10))}`;

/**
 * The last DOL weeks of the search, oldest left (spec §4.3): a met week is a filled square, a
 * missed one an empty dashed square, this week amber-edged until it is met. `pending` holds this
 * week's square unfilled (the ring moment fills it at its beat); `smooth` eases that fill.
 */
export function WeekStrip({
	weeks,
	pending = false,
	smooth = false,
}: {
	weeks: DolRun['weeks'];
	pending?: boolean;
	smooth?: boolean;
}) {
	const met = weeks.filter((w) => w.met).length;
	return (
		<ol
			role="img"
			aria-label={`${met} of the last ${weeks.length} weeks met`}
			className="flex items-end gap-g5"
		>
			{weeks.map((w) => {
				const filled = w.met && !(w.current && pending);
				return (
					<li
						key={w.start}
						data-week={w.start}
						data-met={w.met}
						aria-hidden
						className="w-6 text-center text-[10px] text-muted-foreground"
					>
						<i
							className={cn(
								'mb-g3 block h-6 rounded-md',
								smooth && 'transition-colors duration-300 ease-out',
								filled
									? 'bg-primary opacity-85'
									: w.current
										? 'border-2 border-warn'
										: 'border border-border border-dashed',
							)}
						/>
						{weekLabel(w.start)}
					</li>
				);
			})}
		</ol>
	);
}
