import type {
	MatchesResponse,
	MatchItem,
	ReviewResponse,
	ReviewSection,
	ReviewSectionName,
} from '../../../shared/matches';

export const TODAY = '2026-11-09';

export const matchItem = (
	over: Partial<MatchItem> & Pick<MatchItem, 'id' | 'title'>,
): MatchItem => ({
	source: 'linkedin',
	boardId: String(over.id),
	company: 'Northwind Robotics',
	location: 'Remote (US)',
	url: `https://www.linkedin.com/jobs/view/${over.id}`,
	quickFit: 80,
	why: 'Title matches "Staff Software Engineer" · Remote',
	firstSeenAt: 0,
	lastSeenAt: 0,
	seenOn: TODAY,
	seenCount: 1,
	state: 'new',
	jobId: null,
	breakdown: null,
	outside: false,
	postedAt: null,
	pay: null,
	goneAt: null,
	otherSources: [],
	watched: false,
	duplicate: null,
	...over,
});

export const matchesResponse = (matches: MatchItem[], over: Partial<MatchesResponse> = {}) =>
	({ matches, today: TODAY, topMatches: 15, keepDays: 30, ...over }) satisfies MatchesResponse;

const section = (items: MatchItem[]): ReviewSection => ({
	items,
	matched: items.length,
	next: null,
});

/** GET /api/matches/review, split into sections the way the server does. */
export function reviewResponse(
	matches: MatchItem[],
	later: MatchItem[] = [],
	over: Partial<Omit<ReviewResponse, 'sections'>> & {
		sections?: Partial<Record<ReviewSectionName, ReviewSection>>;
	} = {},
): ReviewResponse {
	const { sections, ...rest } = over;
	const topMatches = over.topMatches ?? 15;
	const alerts = matches.filter((m) => !m.watched);
	const today = alerts.filter((m) => m.seenOn === TODAY).slice(0, topMatches);
	const earlier = alerts.filter((m) => !today.includes(m));
	return {
		total: matches.length,
		matched: matches.length,
		today: TODAY,
		topMatches,
		keepDays: 30,
		...rest,
		sections: {
			later: section(later),
			watched: section(matches.filter((m) => m.watched)),
			today: section(today),
			earlier: section(earlier),
			...sections,
		},
	};
}
