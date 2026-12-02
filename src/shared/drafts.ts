import { z } from 'zod';
import type { AiError } from './ai.js';
import { contactInput, jobContactRole } from './api.js';
import { BODY_MAX, GUIDANCE_MAX, SUBJECT_MAX } from './drafts-values.js';
import { type NotClaim, notClaims } from './not-claims.js';
import type { CheckIssue } from './resume.js';

export { BODY_MAX, GUIDANCE_MAX, NO_RESUME_REASON, SUBJECT_MAX } from './drafts-values.js';

/** Follow-ups and thank-yous (spec §8): Gmail drafts they review and send themselves. */

export const DRAFT_KINDS = ['follow_up', 'thank_you'] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

/**
 * `needs_contact`: clean, but nobody to send it to. `blocked`: an unkept H1 issue, so it isn't in
 * Gmail. `in_gmail`: a Gmail draft exists. `sent` and `dismissed` are closed.
 */
export const DRAFT_STATES = ['needs_contact', 'blocked', 'in_gmail', 'sent', 'dismissed'] as const;
export type DraftState = (typeof DRAFT_STATES)[number];
export const OPEN_DRAFT_STATES = ['needs_contact', 'blocked', 'in_gmail'] as const;

/**
 * A question about a draft: `sent_draft` when it was sent and a copy stayed in Gmail, `own_sent`
 * when they sent their own thank-you instead and the app's draft is still in Gmail, `own_confirm`
 * when an email of their looks like the round's thank-you and they are asked whether it was.
 */
export const DRAFT_LEFTOVERS = ['sent_draft', 'own_sent', 'own_confirm'] as const;
export type DraftLeftover = (typeof DRAFT_LEFTOVERS)[number];

/** Why the last redraft failed: the AI, or Google/Gmail when it came to saving it. */
export type DraftError = AiError | 'google_not_connected' | 'google_reconnect' | 'gmail_failed';

export type DraftContact = { id: number; name: string; email: string; role: string | null };

export type DraftItem = {
	id: number;
	kind: DraftKind;
	state: DraftState;
	subject: string;
	body: string;
	/** The text H1 checked (the subject too, unless it's their thread's): `notClaims` keep on it. */
	checkedText: string;
	issues: CheckIssue[];
	notClaims: NotClaim[];
	job: { id: number; title: string; company: string };
	/** Thank-yous only. */
	interview: { round: number | null; kind: string } | null;
	to: DraftContact | null;
	/** The job's contacts with an email: the "Add a contact first" picker. */
	contacts: DraftContact[];
	/** Follow-ups only: which one this is, of the most there will be. */
	followUp: { n: number; of: number } | null;
	/** The application date (follow-ups). */
	appliedOn: string | null;
	/** Opens the Gmail draft; null until it is in Gmail, and once it is gone from there. */
	gmailUrl: string | null;
	/** Gone from Gmail with no sent message seen yet: sent or deleted? They are asked. */
	gone: boolean;
	/** Sent, but the app's Gmail draft is still there (see DRAFT_LEFTOVERS); null otherwise. */
	leftover: DraftLeftover | null;
	/** The day it was sent (YYYY-MM-DD, their zone), once sent. */
	sentOn: string | null;
	/** `own_confirm`: the email of their that may have been the thank-you, for them to confirm. */
	ownEmail: { subject: string; to: string; sentOn: string } | null;
	/** A redraft is running in the background. */
	working: boolean;
	/** The last redraft's failure, if it failed. */
	error: DraftError | null;
	/** Their notes on what it should say, given with Redraft. */
	guidance: string | null;
	/** The resume version attached to it, or null. */
	resume: DraftResume | null;
	/** Whether a resume can be attached (the job's newest approved resume with a PDF). */
	canAttachResume: CanAttachResume;
	createdAt: number;
};

export type DraftResume = { versionId: number; n: number; fileName: string };
export type CanAttachResume = { ok: true; n: number } | { ok: false; reason: string };

/** A round's thank-you, on the job's interview rows. */
export type InterviewThankYou = {
	draftId: number;
	state: DraftState;
	gmailUrl: string | null;
	/** Gone from Gmail, not yet known to be sent: they say which on Today. */
	gone: boolean;
	/** The day of an email of their that may be this round's thank-you, until they confirm; else null. */
	confirmOwn: string | null;
};

export const gmailDraftUrl = (messageId: string) =>
	`https://mail.google.com/mail/u/0/#drafts?compose=${messageId}`;

export const draftPatch = z
	.object({
		subject: z.string().trim().min(1).max(SUBJECT_MAX).optional(),
		body: z.string().trim().min(1).max(BODY_MAX).optional(),
		notClaims: notClaims.optional(),
		contactId: z.number().int().positive().optional(),
		/** Someone new: made a contact, linked to the job with `role`, and addressed. */
		newContact: z
			.object({
				name: contactInput.shape.name,
				email: z.string().trim().max(320).pipe(z.email()),
				role: jobContactRole,
			})
			.strict()
			.optional(),
	})
	.strict()
	.refine((p) => p.contactId === undefined || p.newContact === undefined, {
		message: 'contactId or newContact, not both',
	});

/** POST /api/drafts/:id/confirm-own: whether their own email was the round's thank-you. */
export const confirmOwnBody = z.object({ yes: z.boolean() }).strict();

/** POST /api/interviews/:id/thank-you */
export const thankYouBody = z.object({ attachResume: z.boolean().optional() }).strict();
export type DraftPatch = z.infer<typeof draftPatch>;

/** Redraft, optionally with their notes on what it should say (empty clears them). */
export const redraftBody = z.object({ guidance: z.string().trim().max(GUIDANCE_MAX).optional() });
