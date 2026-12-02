import type { MailProgress, MailProgressResponse } from '../../shared/mail.js';

/**
 * How far the running mail check or audit scan has got (Global Constraints, "Progress"). In
 * memory, one per process; never carries a subject or body.
 */

const idle: MailProgress = {
	running: false,
	kind: null,
	total: 0,
	done: 0,
	skipped: 0,
	read: 0,
	found: 0,
	current: null,
};

type Kind = 'check' | 'audit';

/** One line per kind, so an audit scan running beside a mail check never overwrites it. */
const runs: Record<Kind, MailProgress> = { check: { ...idle }, audit: { ...idle } };
let last: MailProgressResponse['last'] = null;

export function startProgress(kind: Kind, total: number): void {
	runs[kind] = { ...idle, running: true, kind, total };
}

export function updateProgress(
	kind: Kind,
	patch: Partial<Omit<MailProgress, 'running' | 'kind'>>,
): void {
	if (runs[kind].running) runs[kind] = { ...runs[kind], ...patch };
}

/** Ends the run; a run that finished (rather than threw) records its counts as the last one. */
export function finishProgress(
	kind: Kind,
	counts: Record<string, number> | null,
	at: number,
): void {
	if (counts && runs[kind].running) last = { kind, finishedAt: at, counts };
	runs[kind] = { ...idle };
}

/** That kind's progress; with none, the running mail check, else the running audit, else idle. */
export const readProgress = (kind?: Kind): MailProgressResponse => {
	const p = kind ? runs[kind] : runs.check.running ? runs.check : runs.audit;
	return { ...p, last };
};

/** "{sender name} · {date}". */
export const currentOf = (fromName: string, fromEmail: string, date: string) =>
	`${fromName || fromEmail} · ${date}`;
