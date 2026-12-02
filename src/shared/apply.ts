// The apply package (spec M3 §11): what they send, read-only. Nothing is sent from here (H3).

export type ApplyDoc = { versionId: number; n: number; hasPdf: boolean };

export type AppliedInfo = {
	date: string;
	method: string | null;
	resume: ApplyDoc | null;
	cover: ApplyDoc | null;
	answers: ApplyDoc | null;
	/** The standard answers Apply showed when no answers version was pinned, as they were then. */
	standardAnswers: { label: string; text: string }[] | null;
};

export type ApplyPackage = {
	applyMethod: 'email' | 'web' | 'other' | null;
	applyTarget: string | null;
	ready: boolean;
	/**
	 * Why it isn't ready: the documents still to approve ('cover' when the resume is approved,
	 * or only blocked), or 'blocked' when nothing needs approving but an approved newest version
	 * now fails the H1 check on current facts. `blocked` always names the blocked documents.
	 */
	notReady: 'resume' | 'cover' | 'resume_and_cover' | 'blocked' | null;
	/** Approved newest versions that now block, in this order. */
	blocked: ('resume' | 'cover_letter')[];
	/** The newest resume version, if approved and it passes the check on current facts. */
	resume: ApplyDoc | null;
	/** The newest cover letter version, if approved and it passes the check on current facts. */
	cover: ApplyDoc | null;
	/** The newest answers version, if approved and it passes the check on current facts. */
	answers: { versionId: number; n: number; items: { label: string; text: string }[] } | null;
	/** An answers version exists, but its newest isn't approved or now blocks. */
	answersWaiting: boolean;
	/** Stored non-empty standard answers (shown when answers is null). */
	standard: { label: string; text: string }[];
	/** Only when applyMethod is 'email'. */
	email: { to: string; subject: string; body: string } | null;
	application: AppliedInfo | null;
};
