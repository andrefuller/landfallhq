export const ANALYTICS_RANGES = ['4w', '8w', 'layoff'] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

/** A group under this is drawn faded and not compared. */
export const FEW = 5;

export type WeekRow = {
	start: string;
	end: string;
	current: boolean;
	/** The DOL page's weekly total (all logged activities, collapse applied) and met flag. */
	activities: number;
	met: boolean;
	applications: number;
	replies: number;
};

/** A response rate for one group. `rate` is a whole percent, null when `n` is 0; `few` when n < FEW. */
export type Rate = {
	key: string;
	label: string;
	n: number;
	replied: number;
	rate: number | null;
	few: boolean;
};

/** One bar of "How far jobs get": jobs that reached at least this stage. */
export type Stage = {
	key: 'started' | 'screen' | 'interviews' | 'offer';
	label: string;
	total: number;
	applied: number;
	recruiter: number;
};

export type SummaryView = { at: number; paragraphs: string[]; dropped: number; stale: boolean };

export type AnalyticsResponse = {
	range: AnalyticsRange;
	today: string;
	required: number;
	/** Whether DOL tracking is on; the DOL tiles and chart are left out while it is off. */
	dolOn: boolean;
	layoffSet: boolean;
	weeks: WeekRow[];
	tiles: {
		activitiesThisWeek: number;
		activitiesLastWeek: number;
		applications: number;
		replies: number;
		rate: number | null;
		medianDays: number | null;
		/** Replies whose wait is known: the ones the median is taken over. */
		medianFrom: number;
		weeksMet: number;
		weeks: number;
	};
	/** Always all four stages, in order. */
	funnel: Stage[];
	/** Applications only; groups with n = 0 are left out. */
	bySource: Rate[];
	/** Applications only; groups with n = 0 are left out. */
	byFit: Rate[];
	recruiter: { jobs: number; screened: number };
	summary: SummaryView | null;
};

export const STAGE_LABELS: Record<Stage['key'], string> = {
	started: 'Started',
	screen: 'Recruiter screen',
	interviews: 'Interviews',
	offer: 'Offer',
};

export const SOURCE_LABELS = {
	pasted: 'Pasted by you',
	boards: 'Watched boards',
	linkedin: 'LinkedIn alerts',
	other: 'Other',
} as const;

export const FIT_LABELS = {
	high: '80–100',
	mid: '60–79',
	low: 'Under 60',
	none: 'Not scored',
} as const;
