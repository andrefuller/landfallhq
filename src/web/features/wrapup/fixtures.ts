import type { WrapUp } from '../../../shared/api';

export const wrapUpItem = (over: Partial<WrapUp> = {}): WrapUp => ({
	id: 7,
	job: { id: 1, title: 'Staff Engineer', company: 'Acme' },
	done: [],
	open: [
		{ id: 11, title: 'Platform Engineer', company: 'Globex', statusId: 2, status: 'Applied' },
		{ id: 12, title: 'Data Engineer', company: 'Initech', statusId: 3, status: 'Recruiter Screen' },
	],
	weekStart: '2026-11-09',
	...over,
});
