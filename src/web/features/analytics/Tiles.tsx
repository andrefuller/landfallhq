import type { AnalyticsResponse } from '../../../shared/analytics';
import { usePhone } from './usePhone';

function Tile({
	label,
	value,
	sub,
	tone,
}: {
	label: string;
	value: string;
	sub: string;
	tone?: string;
}) {
	return (
		<div className="rounded-xl border bg-card p-g13 md:p-g21">
			<p className="text-small text-muted-foreground">{label}</p>
			<p className="font-heading text-heading font-semibold">{value}</p>
			<p className={`text-small ${tone ?? 'text-muted-foreground'}`}>{sub}</p>
		</div>
	);
}

export function Tiles({ data }: { data: AnalyticsResponse }) {
	const phone = usePhone();
	const { tiles, required } = data;
	const delta = tiles.activitiesThisWeek - tiles.activitiesLastWeek;
	const arrow = delta > 0 ? '▲' : delta < 0 ? '▼' : '=';
	const tone = delta > 0 ? 'text-ok' : delta < 0 ? 'text-warn' : undefined;
	return (
		<div className={`grid grid-cols-2 gap-g13 ${data.dolOn ? 'md:grid-cols-4' : 'md:grid-cols-2'}`}>
			{data.dolOn && (
				<Tile
					label={phone ? 'This week' : 'DOL activities this week'}
					value={String(tiles.activitiesThisWeek)}
					sub={`${arrow} ${Math.abs(delta)} vs last${phone ? '' : ` week (${tiles.activitiesLastWeek})`}`}
					tone={tone}
				/>
			)}
			<Tile
				label="Response rate"
				value={tiles.rate === null ? '—' : `${tiles.rate}%`}
				sub={
					tiles.rate === null
						? ''
						: phone
							? `${tiles.replies} of ${tiles.applications}`
							: `${tiles.replies} replies from ${tiles.applications} applications`
				}
			/>
			<Tile
				label={phone ? 'Days to reply' : 'Median days to first reply'}
				value={tiles.medianDays === null ? '—' : String(tiles.medianDays)}
				sub={tiles.medianDays === null ? '' : `from ${tiles.medianFrom} replies`}
			/>
			{data.dolOn && (
				<Tile
					label="DOL weeks met"
					value={phone ? `${tiles.weeksMet}/${tiles.weeks}` : `${tiles.weeksMet} of ${tiles.weeks}`}
					sub={`${required} activities a week`}
				/>
			)}
		</div>
	);
}
