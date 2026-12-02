// Zod-free: the browser imports these from here, not ./api.js, so zod stays out of its bundle.

import type { InteractionChannel, InterviewKind, StandardAnswers, StatusRow } from './api.js';

export const STANDARD_ANSWER_LABELS: Record<keyof StandardAnswers, string> = {
	workAuthorization: 'Work authorization',
	salary: 'Salary expectations',
	startDate: 'Start date',
	relocation: 'Relocation',
};

/** Largest proof file, in bytes. The server and the attach button both enforce it. */
export const MAX_UPLOAD = 10 * 1024 * 1024;

/**
 * Where new jobs may start: not Applied (only the "I applied" flow puts a job there), not an end
 * state, and not hidden (the job would vanish from the pipeline).
 */
export const canStartJobs = (s: Pick<StatusRow, 'role' | 'isEnd' | 'hidden'>) =>
	s.role !== 'applied' && !s.isEnd && !s.hidden;

// The WS5 method box is free text: the video services print as named.
export const WS5_METHODS = [
	'In person',
	'Phone',
	'Email',
	'Web site',
	'Zoom',
	'Google Meet',
	'Microsoft Teams',
	'Fax',
	'Mail',
	'Social media',
] as const;

/** An interview really happened in person, by phone or on a video call: no other method fits. */
export const INTERVIEW_METHODS = [
	'In person',
	'Phone',
	'Zoom',
	'Google Meet',
	'Microsoft Teams',
] as const satisfies readonly (typeof WS5_METHODS)[number][];

export const INTERACTION_CHANNELS = [
	'email',
	'linkedin',
	'phone',
	'video',
	'in_person',
	'other',
] as const;

export const CHANNEL_LABELS: Record<InteractionChannel, string> = {
	email: 'Email',
	linkedin: 'LinkedIn',
	phone: 'Phone call',
	video: 'Video call',
	in_person: 'In person',
	other: 'Other',
};

/** What each kind is called, in the app and in the Calendar event title. */
export const INTERVIEW_KIND_LABELS: Record<InterviewKind, string> = {
	phone_screen: 'Phone screen',
	technical: 'Technical',
	portfolio_review: 'Portfolio review',
	onsite: 'Onsite',
	final: 'Final',
	other: 'Other',
};

/** A round whose Calendar push failed this many runs in a row is left alone until it is edited. */
export const MAX_CALENDAR_PUSH_FAILS = 3;
