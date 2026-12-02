import { z } from 'zod';
import { type DolRow, isoDate, ws5Method } from './api.js';

export { AUDIT_KIND_LABELS, SAME_EMPLOYER_WARNING } from './audit-values.js';

/** The DOL audit (spec §9): candidate activities found in Gmail, week by week. */

export const AUDIT_KINDS = ['sent', 'confirmation', 'interview'] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];
export const AUDIT_STATES = ['open', 'added', 'dismissed', 'duplicate'] as const;
export type AuditState = (typeof AUDIT_STATES)[number];

export type AuditCandidate = {
	id: number;
	gmailId: string;
	kind: AuditKind;
	date: string;
	weekStart: string;
	subject: string;
	fromName: string;
	fromEmail: string;
	employer: string;
	position: string;
	method: string;
	contactInfo: string;
	/** False when the employer isn't a company in the app: the form offers to create it. */
	knownCompany: boolean;
	/** Add all adds it: a known company, and a date Add to log accepts (an interview today isn't). */
	addable: boolean;
	/** The latest date Add to log accepts (YYYY-MM-DD): today, or yesterday for an interview. */
	maxDate: string;
	/** A row for the same employer is already logged on another day of this week. */
	sameEmployerThisWeek: boolean;
};

export type AuditWeek = {
	start: string;
	end: string;
	required: number;
	logged: DolRow[];
	/** The week's count as the WS5 counts it (repeats collapsed when the week says so). */
	count: number;
	candidates: AuditCandidate[];
	/** Met as the WS 5 counts it: enough, and not all on one day. */
	met: boolean;
	/** Enough activities, but all on one day. */
	sameDay: boolean;
	/** Not met, and over (the current week isn't short until it ends). */
	short: boolean;
	current: boolean;
};

export const auditAddBody = z
	.object({
		employer: z.string().trim().min(1).max(500).optional(),
		position: z.string().trim().max(500).optional(),
		method: ws5Method.optional(),
		contactInfo: z.string().trim().max(500).optional(),
		createJob: z.boolean().optional(),
		/** The date they checked; defaults to the candidate's. */
		date: isoDate.optional(),
	})
	.strict();
export type AuditAddBody = z.infer<typeof auditAddBody>;

/** The scan's stored state (sync_state `audit_scan`), so it resumes after a restart. */
export type AuditScanState = {
	/** Run id: a new scan replaces it, and a run still going stops writing. */
	id: number;
	start: string;
	queries: {
		q: string;
		pageToken: string | null;
		done: boolean;
		/** Gmail's resultSizeEstimate from the first page; null before it was listed. */
		estimate: number | null;
		listed: number;
		/** Listed ids not scanned yet. */
		pending: string[];
	}[];
	total: number;
	scanned: number;
	skipped: number;
	read: number;
	found: number;
	running: boolean;
};

export type AuditScanStatus = {
	running: boolean;
	start: string | null;
	total: number;
	scanned: number;
	skipped: number;
	read: number;
	found: number;
	/** "{sender name} · {date}" while a run reads a message. */
	current: string | null;
};
