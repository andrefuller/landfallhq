import type { DraftItem } from '../../../shared/drafts';
import { NO_RESUME_REASON } from '../../../shared/drafts-values';

/** An in-Gmail thank-you to Sam at Kestrel Ads. */
export const thankYou = (over: Partial<DraftItem> = {}): DraftItem => ({
	id: 1,
	kind: 'thank_you',
	state: 'in_gmail',
	subject: "Thank you for today's conversation",
	body: 'Hi Sam, thanks for walking me through the roadmap today.\nI enjoyed it.\nBest,\nRenée',
	checkedText: '',
	issues: [],
	notClaims: [],
	job: { id: 4, title: 'Staff Engineer', company: 'Kestrel Ads' },
	interview: { round: 2, kind: 'technical' },
	to: { id: 9, name: 'Sam Rivera', email: 'sam.rivera@kestrelads.example', role: 'interviewer' },
	contacts: [],
	followUp: null,
	appliedOn: '2026-10-20',
	gmailUrl: 'https://mail.google.com/mail/u/0/#drafts?compose=dm1',
	gone: false,
	leftover: null,
	sentOn: null,
	ownEmail: null,
	working: false,
	error: null,
	guidance: null,
	resume: null,
	canAttachResume: { ok: false, reason: NO_RESUME_REASON },
	createdAt: 0,
	...over,
});
