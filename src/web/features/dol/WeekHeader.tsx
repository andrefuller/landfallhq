import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { m } from 'motion/react';
import { monthDay, weekday } from '@/components/form';
import { Button } from '@/components/ui/button';
import type { DolWeekResponse } from '../../../shared/api';
import { addDays } from '../../../shared/dates';
import { runLine, useRingMoment } from '../moments/useRingMoment';
import { Deadline, Ring } from './DolProgress';
import { WeekStrip } from './WeekStrip';

/**
 * ‹ week › navigation, the week range, a per-day strip, the count ring and the deadline. For the
 * current week, the strip of recent weeks and the run under it; the ring closes the first time
 * this week shows as met (spec §4.3).
 */
export function WeekHeader({
	data,
	required,
	onWeek,
}: {
	data: DolWeekResponse;
	required: number;
	onWeek: (anyDateInWeek: string) => void;
}) {
	const { week, today } = data;
	const days = Array.from({ length: 7 }, (_, i) => addDays(week.start, i));
	const perDay = new Map<string, number>();
	for (const r of data.rows) perDay.set(r.date, (perDay.get(r.date) ?? 0) + 1);
	const current = week.start <= today && today <= week.end;
	const met = data.summary.met;
	const { run } = data;
	const ring = useRingMoment({ weekStart: week.start, current, met, inARow: run.inARow });
	const shownMet = met && ring.at('met');
	const line = current && met && run.inARow > 0 && ring.at('line');

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a tap skips the ring moment; Escape does the same from the keyboard
		<div
			className="flex flex-wrap items-center gap-g21 rounded-xl border border-border bg-card p-g13"
			onClick={() => ring.playing && ring.skip()}
		>
			<div className="flex min-w-0 flex-1 items-center gap-g5 md:flex-none">
				<Button
					variant="ghost"
					size="icon"
					className="size-11 md:size-9"
					aria-label="Previous week"
					onClick={(e) => {
						// Going to another week ends the moment anyway: the tap navigates, it doesn't skip.
						e.stopPropagation();
						onWeek(addDays(week.start, -1));
					}}
				>
					<ChevronLeftIcon aria-hidden />
				</Button>
				<div className="min-w-0 flex-1 text-center md:min-w-36 md:flex-none">
					<b className="block font-semibold">
						{monthDay(week.start)} – {monthDay(week.end)}
					</b>
					<span className="text-small text-muted-foreground">
						Log by {weekday(week.end)} 11:59 pm ·{' '}
						<m.span
							key={String(shownMet)}
							initial={ring.playing ? { opacity: 0 } : false}
							animate={{ opacity: 1 }}
							transition={{ duration: 0.25, ease: 'easeOut' }}
						>
							<Deadline
								deadline={data.deadline}
								today={today}
								weekEnd={week.end}
								met={shownMet}
								pending={met && !shownMet}
							/>
						</m.span>
					</span>
				</div>
				<Button
					variant="ghost"
					size="icon"
					className="size-11 md:size-9"
					aria-label="Next week"
					disabled={week.end >= today}
					onClick={(e) => {
						e.stopPropagation();
						onWeek(addDays(week.end, 1));
					}}
				>
					<ChevronRightIcon aria-hidden />
				</Button>
			</div>
			<ol
				className="order-last flex basis-full justify-between gap-g5 md:order-none md:basis-auto md:flex-1 md:justify-start"
				aria-label="Activities per day"
			>
				{days.map((d) => {
					const n = perDay.get(d) ?? 0;
					return (
						<li
							key={d}
							aria-current={d === today ? 'date' : undefined}
							className={`grid min-w-10 place-items-center rounded-md px-g5 py-g5 text-small ${d === today ? 'bg-accent' : ''} ${d > today ? 'opacity-50' : ''}`}
						>
							<span className="text-muted-foreground">{weekday(d)}</span>
							<b className={n > 0 ? 'font-semibold' : 'font-normal text-muted-foreground'}>
								{n > 0 ? n : '·'}
							</b>
						</li>
					);
				})}
			</ol>
			<Ring
				count={data.summary.count}
				required={required}
				met={met}
				celebrate={ring.playing ? { counted: ring.at('count') } : undefined}
			/>
			{current && run.weeks.length > 0 && (
				<div className="order-last flex basis-full flex-wrap items-end gap-x-g21 gap-y-g8">
					<WeekStrip weeks={run.weeks} pending={!ring.at('square')} smooth={ring.playing} />
					{line && (
						<m.p
							initial={ring.playing ? { opacity: 0 } : false}
							animate={{ opacity: 1 }}
							transition={{ duration: 0.25, ease: 'easeOut' }}
							className="text-body"
						>
							{runLine(run.inARow)}
						</m.p>
					)}
				</div>
			)}
		</div>
	);
}
