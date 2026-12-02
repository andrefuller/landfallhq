import type { WeekRow } from '../../../shared/analytics';
import { usePhone } from './usePhone';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function weekLabel(iso: string, phone: boolean): string {
	const [, m = 1, d = 1] = iso.split('-').map(Number);
	return phone ? `${m}/${d}` : `${MONTHS[m - 1]} ${d}`;
}

export function WeeklyChart({ weeks, required }: { weeks: WeekRow[]; required: number }) {
	const phone = usePhone();
	const W = phone ? 320 : 640;
	const H = phone ? 150 : 170;
	// Room above the tallest bar for its count (font size plus the 4px gap).
	const top = phone ? 14 : 16;
	const bottom = 38;
	const plotH = H - top - bottom;
	const max = Math.max(required, ...weeks.map((w) => w.activities), 1);
	const slot = W / weeks.length;
	const barW = Math.min(slot * 0.6, 48);
	const y = (n: number) => top + plotH * (1 - n / max);
	const mid = Math.floor((weeks.length - 1) / 2);
	// Phone: first, middle, last. Desktop: all, thinned only when there are many weeks.
	const step = Math.ceil(weeks.length / 12);
	const met = weeks.filter((w) => w.met).length;
	const total = weeks.reduce((n, w) => n + w.activities, 0);
	const labelled = (i: number) =>
		phone
			? i === 0 || i === mid || i === weeks.length - 1
			: i % step === 0 || i === weeks.length - 1;
	// Past eight weeks on a phone (26 on desktop), only the current week and every other week
	// carry a count.
	const showCount = (i: number) =>
		weeks.length <= (phone ? 8 : 26) || weeks[i]?.current || (weeks.length - 1 - i) % 2 === 0;
	return (
		<div className="grid gap-g8">
			<p className="flex items-center gap-g8 text-small text-warn">
				<span aria-hidden="true" className="w-5 border-t-2 border-dashed border-warn" />
				DOL: {required} a week
			</p>
			<svg
				viewBox={`0 0 ${W} ${H}`}
				className="w-full"
				role="img"
				aria-label={`DOL activities per week: ${met} of ${weeks.length} weeks met, ${total} activities`}
			>
				<line
					x1={0}
					x2={W}
					y1={y(required)}
					y2={y(required)}
					className="stroke-warn"
					strokeWidth={1.5}
					strokeDasharray="4 3"
				/>
				{weeks.map((w, i) => {
					const cx = slot * i + slot / 2;
					return (
						<g key={w.start}>
							<rect
								x={cx - barW / 2}
								y={y(w.activities)}
								width={barW}
								height={plotH * (w.activities / max)}
								rx={2}
								className="fill-primary"
								opacity={w.current ? 0.55 : 1}
							/>
							{showCount(i) && (
								<text
									x={cx}
									y={y(w.activities) - 4}
									textAnchor="middle"
									className="fill-foreground"
									fontSize={phone ? 10 : 12}
								>
									{w.activities}
								</text>
							)}
							{labelled(i) && (
								<text
									x={cx}
									y={H - bottom + 14}
									textAnchor="middle"
									className="fill-muted-foreground"
									fontSize={phone ? 9 : 11}
								>
									{weekLabel(w.start, phone)}
								</text>
							)}
							{w.current && (
								<text
									x={cx}
									y={H - bottom + 27}
									textAnchor="middle"
									className="fill-muted-foreground"
									fontSize={phone ? 9 : 11}
								>
									(so far)
								</text>
							)}
						</g>
					);
				})}
			</svg>
		</div>
	);
}
