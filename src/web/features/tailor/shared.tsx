import { useCallback, useRef } from 'react';
import { Link } from 'react-router';
import { aiErrorMessage } from '@/lib/ai-errors';
import type { RunError } from '../../../shared/ai';
import type { NotClaim } from '../../../shared/not-claims';
import { canKeep, isKept } from '../../../shared/not-claims-values';
import type { CheckIssue, VersionSummary } from '../../../shared/resume';

// Pieces the Cover letter and Answers tabs share.

export const POLL_MS = 2000;
export const btn = 'h-11 md:h-9';
export const mini = 'h-11 md:h-8';
export const TEXT_MAX = 2000;
/** The scrolling body of a document's tab, above its save bar. */
export const SCROLL = 'min-h-0 flex-1 space-y-g21 overflow-y-auto p-g21';

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Just the list fields of a version view, whatever else its kind carries. */
export const summaryOf = (v: VersionSummary): VersionSummary => ({
	id: v.id,
	kind: v.kind,
	n: v.n,
	cause: v.cause,
	restoredFrom: v.restoredFrom,
	createdAt: v.createdAt,
	approvedAt: v.approvedAt,
	hasPdf: v.hasPdf,
});

/** The versions list with `v` in it: replaced in place, or added as the newest. */
export const withVersion = (list: VersionSummary[], v: VersionSummary) =>
	list.some((x) => x.id === v.id)
		? list.map((x) => (x.id === v.id ? summaryOf(v) : x))
		: [summaryOf(v), ...list];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The text with every case-insensitive, word-bounded occurrence of each term in a `mark`: words
 * from the job (`job`), or the words an issue is about (`issue`).
 */
export function Marked({
	text,
	terms,
	tone = 'job',
}: {
	text: string;
	terms: string[];
	tone?: 'job' | 'issue';
}) {
	const list = terms.filter(Boolean);
	if (list.length === 0) return <>{text}</>;
	const alone = '(?<![\\p{L}\\p{N}_])';
	const re = new RegExp(`${alone}(?:${list.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
	const out: React.ReactNode[] = [];
	let at = 0;
	for (const m of text.matchAll(re)) {
		if (m.index > at) out.push(text.slice(at, m.index));
		out.push(
			tone === 'job' ? (
				<mark
					key={m.index}
					data-from-job
					className="rounded-sm bg-primary/20 px-g3 text-foreground"
				>
					{m[0]}
				</mark>
			) : (
				<mark key={m.index} data-issue className="rounded-sm bg-warn/20 px-g3 text-foreground">
					{m[0]}
				</mark>
			),
		);
		at = m.index + m[0].length;
	}
	if (at < text.length) out.push(text.slice(at));
	return <>{out}</>;
}

/** "about 14 years": the time a span was measured against. */
function about(months: number): string {
	if (months < 12) return `about ${months} ${months === 1 ? 'month' : 'months'}`;
	const y = Math.floor(months / 12);
	return `about ${y} ${y === 1 ? 'year' : 'years'}`;
}

/**
 * What's wrong. `free`: text whose spans are measured against their whole career, not cited roles:
 * a cover letter's opening and close, a "why here" answer, and the resume summary (R22).
 */
export function reason(i: CheckIssue, opts?: { free?: boolean }): string {
	switch (i.kind) {
		case 'uncited':
			return 'Not traced to your profile';
		case 'bad_span': {
			const roles = opts?.free ? 'your roles' : 'the cited roles';
			const total = i.months > 0 ? about(i.months) : opts?.free ? 'none listed' : 'none cited';
			return `"${i.term}" is longer than your time in ${roles} (${total})`;
		}
		case 'stock_phrase':
			return `"${i.term}" is a stock phrase`;
		default:
			return `"${i.term}" isn't in your profile`;
	}
}

/**
 * How the part can be fixed: edited in a visible box or with an Edit button, or not at all here
 * (`none`: an old version open read-only), and whether it has Remove and "It's true, add to
 * profile" buttons.
 */
export type FixWays = { edit: 'box' | 'button' | 'none'; remove: boolean; add: boolean };

const or = (parts: string[]) =>
	parts.length < 3
		? parts.join(' or ')
		: `${parts.slice(0, -1).join(', ')}, or ${parts[parts.length - 1]}`;
const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

/** How to fix an issue, naming the ways in the order the buttons appear. */
function howToFix(i: CheckIssue, ways: FixWays): string {
	if (ways.edit === 'none') return 'Restore this version to change it.';
	const edit = ways.edit === 'box' ? 'in the box above' : 'with Edit';
	const remove = ways.remove ? ['remove it'] : [];
	const add = ways.add ? ["add it to your profile if it's true"] : [];
	switch (i.kind) {
		case 'stock_phrase':
			return sentence(`reword "${i.term}" ${edit}, in your own words`);
		case 'bad_span':
		case 'unknown_number':
			return sentence(or([...remove, `change the number ${edit}`, ...add]));
		case 'unknown_term':
			return sentence(or([...remove, `take "${i.term}" out ${edit}`, ...add]));
		case 'uncited':
			// Rewording keeps it uncited: only removing it or citing a fact clears it.
			return sentence(
				or(remove.length + add.length > 0 ? [...remove, ...add] : [`take it out ${edit}`]),
			);
	}
}

const issueKey = (i: CheckIssue) => `${i.kind}-${'term' in i ? i.term : ''}`;

/** Each issue with how to fix it, and the part's fix buttons under them. */
/** A part's issues split into the ones that block and the ones they kept as not a claim. */
export function splitKept(issues: CheckIssue[], text: string, list?: readonly NotClaim[]) {
	return {
		active: issues.filter((i) => !isKept(list, text, i)),
		kept: issues.filter((i) => isKept(list, text, i)),
	};
}

/**
 * The draft's kept list with `term` kept (or no longer kept) on `text`. An empty list is
 * dropped, so keeping then undoing leaves the draft unchanged.
 */
export function toggleKept(
	list: readonly NotClaim[] | undefined,
	text: string,
	term: string,
	keep: boolean,
): NotClaim[] | undefined {
	const rest = (list ?? []).filter(
		(k) => !(k.text === text && k.term.toLowerCase() === term.toLowerCase()),
	);
	const out = keep ? [...rest, { text, term }] : rest;
	return out.length > 0 ? out : undefined;
}

const keepLabel = (i: CheckIssue) =>
	i.kind === 'stock_phrase' ? 'Keep this phrase' : 'Not a claim, keep it';
const keptLabel = (i: CheckIssue) =>
	'term' in i
		? i.kind === 'stock_phrase'
			? `"${i.term}" kept`
			: `"${i.term}" kept as not a claim`
		: '';
const link = 'min-h-11 text-primary text-small underline underline-offset-2 md:min-h-0';

/**
 * Each issue with how to fix it, and the part's fix buttons under them. `onKeep` adds "Not a
 * claim, keep it" (or "Keep this phrase") to each issue that can be kept; `kept` lists the ones
 * already kept, with Undo when `onUndo` is given.
 */
export function IssueFix({
	issues,
	free,
	ways,
	children,
	kept = [],
	onKeep,
	onUndo,
}: {
	issues: CheckIssue[];
	free?: boolean;
	ways: FixWays;
	children?: React.ReactNode;
	kept?: CheckIssue[];
	onKeep?: (term: string) => void;
	onUndo?: (term: string) => void;
}) {
	return (
		<>
			{issues.length > 0 && (
				<div className="space-y-g8 rounded-md border border-warn/30 bg-warn/10 p-g8 text-body">
					{issues.map((i) => (
						<div key={issueKey(i)}>
							<p className="font-medium text-warn">{reason(i, { free })}</p>
							<p className="text-foreground/80 text-small leading-relaxed">{howToFix(i, ways)}</p>
							{onKeep && canKeep(i) && (
								<button type="button" className={link} onClick={() => onKeep(i.term)}>
									{keepLabel(i)}
								</button>
							)}
						</div>
					))}
					{children}
				</div>
			)}
			{kept.map((i) => (
				<p key={issueKey(i)} className="text-muted-foreground text-small">
					<span>{keptLabel(i)}</span>
					{onUndo && 'term' in i && (
						<>
							<span aria-hidden> · </span>
							<button type="button" className={link} onClick={() => onUndo(i.term)}>
								Undo
							</button>
						</>
					)}
				</p>
			))}
		</>
	);
}

/** The issues a part had before they edited it, crossed out until a save checks it again. */
export function StaleIssues({ issues, free }: { issues: CheckIssue[]; free?: boolean }) {
	if (issues.length === 0) return null;
	return (
		<div className="space-y-g3 rounded-md border border-warn/40 border-dashed p-g8 text-muted-foreground text-small">
			{issues.map((i) => (
				<p key={issueKey(i)}>
					<s>{reason(i, { free })}</s>
				</p>
			))}
			<p>Edited. Checked again when you save.</p>
		</div>
	);
}

/** Scrolls to the next part marked `data-blocked` (focusable, `tabIndex={-1}`) inside `ref`, wrapping round. */
export function useShowNext() {
	const ref = useRef<HTMLDivElement>(null);
	const at = useRef(-1);
	const next = useCallback(() => {
		const parts = [...(ref.current?.querySelectorAll<HTMLElement>('[data-blocked]') ?? [])];
		if (parts.length === 0) return;
		at.current = (at.current + 1) % parts.length;
		const part = parts[at.current] as HTMLElement;
		part.scrollIntoView({ behavior: 'smooth', block: 'center' });
		part.focus({ preventScroll: true });
	}, []);
	return { ref, next };
}

/** The issue count with a "Show next" link, and what to do about it. */
export function IssueCount({ n, onNext }: { n: number; onNext: () => void }) {
	return (
		<>
			<span className="text-warn">{`${n} ${n === 1 ? 'issue' : 'issues'} to resolve`}</span>
			<span aria-hidden> · </span>
			<button
				type="button"
				onClick={onNext}
				className="min-h-11 text-primary underline underline-offset-2 md:min-h-0"
			>
				Show next <span aria-hidden>↓</span>
			</button>
		</>
	);
}

/** Shown by the disabled Approve while an older version is open read-only. */
export const viewingNote = (opened: { n: number }, current: { n: number }) =>
	`Viewing v${opened.n} read-only. Choose Back to approve v${current.n}.`;

export const fixToApprove = (n: number) =>
	`Fix the ${n} ${n === 1 ? 'issue' : 'issues'} below to approve.`;

/** The last failed AI run: a link to AI settings when that is the fix, else plain text. */
export function LastError({
	error,
	fallback = "The draft didn't finish. Try again.",
}: {
	error: RunError | null;
	/** Said for any error but a missing or rejected key. */
	fallback?: string;
}) {
	if (!error) return null;
	const copy = aiErrorMessage({ code: error }) ?? { settingsLink: false, text: fallback };
	return copy.settingsLink ? (
		<Link to="/settings/ai" className="block text-body underline">
			{copy.text}
		</Link>
	) : (
		<p role="alert" className="text-destructive text-body">
			{copy.text}
		</p>
	);
}

/** By a PDF or print page made from the saved version while their edits aren't saved yet. */
export function SavedOnlyNote({ what = 'Showing' }: { what?: string }) {
	return (
		<p className="text-muted-foreground text-body">
			{`${what} the saved version. Your unsaved edits aren't in it.`}
		</p>
	);
}

/** The words a part's issues are about, to mark in its text. */
export const issueTerms = (issues: CheckIssue[]) =>
	issues.flatMap((i) => ('term' in i ? [i.term] : []));
