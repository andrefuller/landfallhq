import type { AnalyticsResponse } from '../../../shared/analytics';

/** Eight DOL weeks, the last one in progress; the weeks and rates match the page's labels. */
export function analyticsResponse(over: Partial<AnalyticsResponse> = {}): AnalyticsResponse {
	const counts = [3, 4, 2, 5, 3, 3, 5, 4];
	const starts = [
		'2026-09-21',
		'2026-09-28',
		'2026-10-05',
		'2026-10-12',
		'2026-10-19',
		'2026-10-26',
		'2026-11-02',
		'2026-11-09',
	];
	return {
		range: '8w',
		today: '2026-11-12',
		required: 3,
		dolOn: true,
		layoffSet: true,
		weeks: starts.map((start, i) => {
			const activities = counts[i] ?? 0;
			return {
				start,
				end: start,
				current: i === 7,
				activities,
				met: activities >= 3,
				applications: 2,
				replies: 1,
			};
		}),
		tiles: {
			activitiesThisWeek: 4,
			activitiesLastWeek: 5,
			applications: 9,
			replies: 3,
			rate: 33,
			medianDays: 6,
			medianFrom: 2,
			weeksMet: 7,
			weeks: 8,
		},
		funnel: [
			{ key: 'started', label: 'Started', total: 36, applied: 29, recruiter: 7 },
			{ key: 'screen', label: 'Recruiter screen', total: 9, applied: 6, recruiter: 3 },
			{ key: 'interviews', label: 'Interviews', total: 5, applied: 4, recruiter: 1 },
			{ key: 'offer', label: 'Offer', total: 1, applied: 1, recruiter: 0 },
		],
		bySource: [
			{ key: 'pasted', label: 'Pasted by you', n: 6, replied: 2, rate: 33, few: false },
			{ key: 'boards', label: 'Watched boards', n: 3, replied: 1, rate: 33, few: true },
		],
		byFit: [
			{ key: 'high', label: '80–100', n: 5, replied: 2, rate: 40, few: false },
			{ key: 'mid', label: '60–79', n: 3, replied: 1, rate: 33, few: true },
		],
		recruiter: { jobs: 7, screened: 3 },
		summary: {
			at: 1_794_500_000_000,
			paragraphs: ['You logged 4 activities.'],
			dropped: 0,
			stale: false,
		},
		...over,
	};
}
