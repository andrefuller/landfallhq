import type { AnalyticsResponse, Rate } from '../../shared/analytics.js';
import { BOM, cell } from '../dol/csv.js';

const line = (cells: unknown[]) => cells.map(cell).join(',');
const rateRows = (rows: Rate[]) => rows.map((r) => line([r.label, r.n, r.replied, r.rate ?? '']));

/** Numbers only: no company or person names. BOM first, CRLF line endings. */
export function analyticsCsv(a: AnalyticsResponse): string {
	const lines = [
		// The DOL columns are left out while DOL tracking is off.
		a.dolOn
			? 'week_start,dol_activities,dol_met,applications,replies,response_rate'
			: 'week_start,applications,replies,response_rate',
		...a.weeks.map((w) =>
			line([
				w.start,
				...(a.dolOn ? [w.activities, w.met ? 'yes' : 'no'] : []),
				w.applications,
				w.replies,
				w.applications === 0 ? '' : Math.round((w.replies / w.applications) * 100),
			]),
		),
		'',
		'How far jobs get',
		'stage,total,you_applied,recruiter_reached_out',
		...a.funnel.map((s) => line([s.label, s.total, s.applied, s.recruiter])),
		'',
		'Response rate by source',
		'source,n,replied,response_rate',
		...rateRows(a.bySource),
		'',
		'Response rate by fit score',
		'band,n,replied,response_rate',
		...rateRows(a.byFit),
		'',
		line(['Recruiter reached out', a.recruiter.jobs, a.recruiter.screened]),
	];
	return BOM + lines.map((l) => `${l}\r\n`).join('');
}
