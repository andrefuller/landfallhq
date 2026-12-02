import type { ThreadDol, ThreadReview } from '../../../shared/thread';

/** The review the server builds for the Northwind fixture (src/server/threads/fixtures). Test data. */
export const NORTHWIND_REVIEW: ThreadReview = {
	pasteDate: '2026-11-06',
	channel: 'linkedin',
	direction: 'inbound',
	contact: {
		existingId: null,
		draft: {
			name: 'Jordan Lee',
			title: 'Senior Talent Acquisition Sourcer',
			company: 'Northwind Ads',
			bookingUrl: 'https://booking.example/jordan-lee/30min',
		},
		fill: [],
		conflicts: [],
	},
	employer: { existingId: null, name: 'Northwind Ads', website: null },
	agency: null,
	job: {
		existingId: null,
		title: 'Staff Full Stack Engineer (frontend focus)',
		location: 'Remote',
		workMode: 'remote',
		notes:
			"Recruiter's claims (Jordan Lee, 2026-11-06):\n- Grown to $2B in valuation and 1,200 people\n- Profitable, driving 35% YoY revenue growth",
		fill: [],
		conflicts: [],
	},
	jobRole: 'recruiter',
	interactions: [
		{
			key: 'm0',
			date: '2026-11-06',
			dateFlagged: true,
			kind: 'message',
			channel: 'linkedin',
			direction: 'inbound',
			summary:
				'Jordan Lee (Northwind Ads) reached out about a Staff Full Stack Engineer role and asked for a quick video call.',
		},
	],
	task: {
		title: 'Reply to Jordan / book a call — https://booking.example/jordan-lee/30min',
		dueDate: null,
	},
	interview: null,
	rejection: false,
	dol: [],
};

const dolRow = (interactionKey: string, date: string, method: ThreadDol['method']): ThreadDol => ({
	interactionKey,
	date,
	dateFlagged: false,
	position: 'Staff Full Stack Engineer (frontend focus)',
	employer: 'Northwind Ads',
	personNameTitle: 'Jordan Lee, Senior Talent Acquisition Sourcer',
	method,
	contactInfo: '',
	result: '',
});

/** Northwind after they replied (Nov 2) and took a call (Nov 4): two DOL rows. */
export const NORTHWIND_WITH_DOL: ThreadReview = {
	...NORTHWIND_REVIEW,
	interactions: [
		NORTHWIND_REVIEW.interactions[0] as ThreadReview['interactions'][number],
		{
			key: 'm1',
			date: '2026-11-02',
			dateFlagged: false,
			kind: 'message',
			channel: 'linkedin',
			direction: 'outbound',
			summary: 'Replied that I am interested',
		},
		{
			key: 'm2',
			date: '2026-11-04',
			dateFlagged: false,
			kind: 'call',
			channel: 'phone',
			direction: 'outbound',
			summary: 'Intro call with Jordan',
		},
	],
	dol: [dolRow('m1', '2026-11-02', 'Web site'), dolRow('m2', '2026-11-04', 'Phone')],
};
