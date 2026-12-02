import { cn } from 'cn';
import { LoadError, Loading } from '@/components/load-error';
import { Button, buttonVariants } from '@/components/ui/button';
import {
	ANALYTICS_RANGES,
	type AnalyticsRange,
	type AnalyticsResponse,
	type Rate,
} from '../../shared/analytics';
import { BarList } from '../features/analytics/BarList';
import { ChartCard, type TableData } from '../features/analytics/ChartCard';
import { SummaryCard } from '../features/analytics/SummaryCard';
import { Tiles } from '../features/analytics/Tiles';
import { useAnalytics } from '../features/analytics/useAnalytics';
import { usePhone } from '../features/analytics/usePhone';
import { WeeklyChart, weekLabel } from '../features/analytics/WeeklyChart';

const NO_APPS = 'No applications in this range yet';
const NO_DATA = 'Nothing to show yet. This page fills in as you log DOL activities and apply.';
const NO_DATA_OFF = 'Nothing to show yet. This page fills in as you apply.';
const LAYOFF_HINT =
	'From your first logged DOL activity until you set Laid off on in Settings → DOL';

const rateValue = (r: Rate) => `${r.rate ?? '—'}${r.rate === null ? '' : '%'} · n=${r.n}`;
const rateItems = (rates: Rate[]) =>
	rates.map((r) => ({
		key: r.key,
		label: r.label,
		pct: r.rate ?? 0,
		value: rateValue(r),
		few: r.few,
	}));
const rateTable = (what: string, rates: Rate[]): TableData => ({
	head: [what, 'Applications', 'Replied', 'Response rate'],
	rows: rates.map((r) => [r.label, r.n, r.replied, r.rate === null ? '—' : `${r.rate}%`]),
});

function RangeSwitch({
	range,
	layoffSet,
	dolOn,
	onPick,
}: {
	range: AnalyticsRange;
	layoffSet: boolean;
	dolOn: boolean;
	onPick: (r: AnalyticsRange) => void;
}) {
	const phone = usePhone();
	const labels: Record<AnalyticsRange, string> = {
		'4w': phone ? '4 wk' : '4 weeks',
		'8w': phone ? '8 wk' : '8 weeks',
		layoff: 'Since layoff',
	};
	// "Since layoff" starts from the first logged DOL activity, so it goes with DOL.
	const ranges = ANALYTICS_RANGES.filter((r) => dolOn || r !== 'layoff');
	return (
		<div
			className={cn(
				'order-last grid w-full gap-g5 rounded-lg border bg-muted p-g5 md:order-none md:inline-flex md:w-auto',
				dolOn ? 'grid-cols-3' : 'grid-cols-2',
			)}
		>
			{ranges.map((r) => (
				<button
					key={r}
					type="button"
					aria-pressed={range === r}
					title={r === 'layoff' && !layoffSet ? LAYOFF_HINT : undefined}
					onClick={() => onPick(r)}
					className={cn(
						'h-11 rounded-md px-g13 text-body outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:h-9',
						range === r ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
					)}
				>
					{labels[r]}
				</button>
			))}
		</div>
	);
}

function Charts({ data }: { data: AnalyticsResponse }) {
	const phone = usePhone();
	const { weeks, required, funnel, tiles, recruiter, dolOn } = data;
	const started = funnel[0]?.total ?? 0;
	const noActivity = weeks.every((w) => w.activities === 0);
	return (
		<>
			{dolOn && (
				<ChartCard
					title="DOL activities per week"
					chart={
						noActivity ? (
							<p className="text-body text-muted-foreground">No DOL activities in this range yet</p>
						) : (
							<WeeklyChart weeks={weeks} required={required} />
						)
					}
					table={{
						head: ['Week of', 'DOL activities', `Met (${required} a week)`],
						rows: weeks.map((w) => [
							weekLabel(w.start, false) + (w.current ? ' (so far)' : ''),
							w.activities,
							w.met ? 'Yes' : 'No',
						]),
					}}
				/>
			)}
			<div className="grid grid-cols-[minmax(0,1fr)] gap-g21 md:grid-cols-2">
				<ChartCard
					title="How far jobs get"
					chart={
						started === 0 ? (
							<p className="text-body text-muted-foreground">{NO_APPS}</p>
						) : (
							<BarList
								items={funnel.map((s) => ({
									key: s.key,
									label: s.label,
									pct: started ? (s.total / started) * 100 : 0,
									value:
										s.key === 'started'
											? String(s.total)
											: `${s.total} · ${started ? Math.round((s.total / started) * 100) : 0}%`,
									sub:
										s.key === 'started'
											? phone
												? `${s.applied} applied · ${s.recruiter} recruiter`
												: `${s.applied} you applied · ${s.recruiter} recruiter reached out`
											: undefined,
								}))}
							/>
						)
					}
					table={{
						head: ['Stage', 'Total', 'You applied', 'Recruiter reached out'],
						rows: funnel.map((s) => [s.label, s.total, s.applied, s.recruiter]),
					}}
				/>
				<ChartCard
					title="Response rate by source"
					chart={
						<div className="grid gap-g13">
							{tiles.applications === 0 ? (
								<p className="text-body text-muted-foreground">{NO_APPS}</p>
							) : (
								<BarList items={rateItems(data.bySource)} />
							)}
							{recruiter.jobs > 0 && (
								<p className="text-body">
									{phone ? 'Recruiters' : 'Recruiter reached out'}: {recruiter.jobs} jobs,{' '}
									{recruiter.screened} reached a screen
								</p>
							)}
							<p className="text-small text-muted-foreground">
								Rates cover applications tracked in the app.
							</p>
						</div>
					}
					table={rateTable('Source', data.bySource)}
				/>
				<ChartCard
					title="Response rate by fit score"
					chart={
						tiles.applications === 0 ? (
							<p className="text-body text-muted-foreground">{NO_APPS}</p>
						) : (
							<BarList items={rateItems(data.byFit)} />
						)
					}
					table={rateTable('Fit score', data.byFit)}
				/>
				<SummaryCard key={data.range} summary={data.summary} range={data.range} />
			</div>
		</>
	);
}

export function Analytics() {
	const { range, setRange, data, error, retry } = useAnalytics();
	const phone = usePhone();
	if (error && !data)
		return (
			<div className="mx-auto max-w-6xl">
				<LoadError what="analytics" onRetry={retry} />
			</div>
		);
	if (!data)
		return (
			<div className="mx-auto max-w-6xl">
				<Loading />
			</div>
		);
	// The numbers shown belong to data.range; while another range loads they are dimmed.
	const switching = !error && data.range !== range;
	const empty =
		(!data.dolOn || data.weeks.every((w) => w.activities === 0)) &&
		data.tiles.applications === 0 &&
		data.recruiter.jobs === 0;
	return (
		<section className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-g21">
			<div className="flex flex-wrap items-center justify-between gap-g13">
				<h1 className="text-heading font-semibold">Analytics</h1>
				<RangeSwitch
					range={range}
					layoffSet={data.layoffSet}
					dolOn={data.dolOn}
					onPick={setRange}
				/>
				<a
					href={`/api/analytics/export.csv?range=${range}`}
					download
					className={cn(buttonVariants({ variant: 'outline' }), 'h-11 md:h-9')}
				>
					{phone ? 'CSV' : 'Export CSV'}
				</a>
			</div>
			{error ? (
				<div
					role="alert"
					className="flex flex-wrap items-center gap-g13 text-body text-destructive"
				>
					Couldn't load these numbers. Try again.
					<Button type="button" variant="outline" className="h-11 md:h-9" onClick={retry}>
						Try again
					</Button>
				</div>
			) : (
				<div
					aria-busy={switching}
					className={cn('grid grid-cols-[minmax(0,1fr)] gap-g21', switching && 'opacity-60')}
				>
					{empty ? (
						<p className="text-body text-muted-foreground">{data.dolOn ? NO_DATA : NO_DATA_OFF}</p>
					) : (
						<>
							<Tiles data={data} />
							<Charts data={data} />
						</>
					)}
				</div>
			)}
		</section>
	);
}
