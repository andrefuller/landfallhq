import { cn } from 'cn';
import { ExternalLinkIcon, TriangleAlertIcon } from 'lucide-react';
import { m as motion } from 'motion/react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { CompanyLogo } from '@/components/CompanyLogo';
import { ChipSearch } from '@/components/chip-search';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import { foldMotion, pulseClass, useFold, usePulses } from '@/lib/fold';
import { getSettings } from '@/lib/settings';
import type { PipelineDuplicate } from '../../../shared/api';
import type {
	MatchesResponse,
	MatchItem,
	MatchSaveConflict,
	MatchSaveResponse,
	MatchTally,
	ReviewSection,
	ReviewSectionName,
} from '../../../shared/matches';
import { REVIEW_PAGE } from '../../../shared/matches-values';
import { useAnnounce } from '../moments/announce';
import { Tally } from '../moments/Tally';
import { clearOnce, markOnce, seenOnce } from '../moments/useOnce';
import { PasteDialog } from '../paste/PasteDialog';
import { Breakdown } from './Breakdown';
import { LookAtLater } from './LookAtLater';
import { type PagedSection, useReview } from './useReview';
import { useSwipe } from './useSwipe';

export const MATCHES_URL = '/api/matches?limit=200';
/** How long the Undo bar stays after a swipe. */
export const UNDO_MS = 5000;

/** What a swipe did, so Undo can put the row back in its section. */
type Undo = {
	kind: 'later' | 'dismissed';
	item: MatchItem;
	from: 'new' | 'later';
	section: ReviewSectionName;
};

/** How long the last row takes to slide out before the cleared-queue tally rises. */
export const LEAVE_MS = 220;
/** Which way a decided row leaves: left for a dismiss (the swipe's way), right for a save. */
type Leaving = { id: number; dir: 'left' | 'right' };

/** How long a match linked from Today (/review#match-7) stays highlighted. */
export const HIGHLIGHT_MS = 2500;

/** The match id named by the URL's #match-<id>, or null. */
function useTargetMatch(): number | null {
	const { hash } = useLocation();
	const id = /^#match-(\d+)$/.exec(hash)?.[1];
	return id ? Number(id) : null;
}

/** Today's daily list (the top `topMatches` seen today) and every other new match. */
export function dailyList(r: MatchesResponse): { today: MatchItem[]; earlier: MatchItem[] } {
	const seenToday = r.matches.filter((m) => m.seenOn === r.today);
	const today = seenToday.slice(0, r.topMatches);
	const shown = new Set(today.map((m) => m.id));
	return { today, earlier: r.matches.filter((m) => !shown.has(m.id)) };
}

/** "2026-11-06" → "Nov 6". */
const shortDate = (date: string) =>
	new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	});

/** "5 h ago" under a day, "3 d ago" after that. */
function postedAge(at: number): string {
	const hours = Math.max(1, Math.floor((Date.now() - at) / 3_600_000));
	return hours < 24 ? `posted ${hours} h ago` : `posted ${Math.floor(hours / 24)} d ago`;
}

const isHttps = (url: string) => {
	try {
		return new URL(url).protocol === 'https:';
	} catch {
		return false;
	}
};

/** The quick-fit number: a plain chip, no colour scale, so a 62 doesn't read as failing. */
export function Score({ value }: { value: number }) {
	return (
		<span
			title="Quick fit"
			className={cn(
				'inline-grid h-6 min-w-9.5 shrink-0 place-items-center rounded-md px-g5 font-bold text-small tabular-nums',
				// Strong fits use the accent; the rest stay neutral.
				value >= 76 ? 'bg-primary/15 text-primary' : 'bg-muted-foreground/15 text-foreground',
			)}
		>
			{value}
		</span>
	);
}

export function PipelineLine({ dup }: { dup: { status: string; date: string } }) {
	return (
		<>
			<TriangleAlertIcon className="mr-g5 inline size-4 align-[-3px] text-warn" aria-hidden />
			<b className="font-semibold text-warn">
				Already in your pipeline: {dup.status} {dup.date}
			</b>
		</>
	);
}

const warnBox = 'rounded-lg border border-warn/30 bg-warn/10 px-g8 py-g8 text-small';
const actBtn = 'h-11 px-g8 md:h-9 md:px-g13';

type RowState =
	| { kind: 'idle' }
	| { kind: 'busy' }
	| { kind: 'conflict'; duplicates: PipelineDuplicate[] }
	| { kind: 'error'; text: string; settingsLink: boolean };

/** What a row tells its list as a save or dismiss goes through. */
type RowMoves = {
	/** It starts leaving, before the server answers. `queue`: it leaves the queue (a dismiss). */
	onLeave: (id: number, queue: boolean) => void;
	/** It couldn't be saved: it comes back. */
	onStay: (id: number) => void;
	/** Dismissed or saved as a job: it goes, then `then` runs. */
	onGone: (id: number, then?: () => void) => void;
	/** Saved for later: it goes to Look at later, then `then` runs. */
	onLater: (m: MatchItem, then?: () => void) => void;
	onDraft: (r: MatchSaveResponse) => void;
};

function MatchRow({
	m,
	showSeen,
	later,
	onLeave,
	onStay,
	onGone,
	onLater,
	onDraft,
	onUndo,
	target,
	leaving,
	out,
	still,
	pulse,
}: RowMoves & {
	m: MatchItem;
	showSeen: boolean;
	/** True in Look at later: Open runs the AI read; otherwise Save sends it there. */
	later: boolean;
	onUndo: (u: Omit<Undo, 'section'>) => void;
	target: boolean;
	/** Sliding out this way (the last row, before the tally). */
	leaving?: Leaving['dir'];
	/** Folding away: saved or dismissed, the server not yet heard from. */
	out: boolean;
	still: boolean;
	/** Just landed here (saved for later, or undone): flashes once. */
	pulse: boolean;
}) {
	const [showBreakdown, setShowBreakdown] = useState(false);
	const titleId = useId();
	const ref = useRef<HTMLLIElement>(null);
	const [highlight, setHighlight] = useState(target);
	// Linked from Today: bring the row into view and flash it.
	useEffect(() => {
		if (!target) return;
		ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
		setHighlight(true);
		const t = setTimeout(() => setHighlight(false), HIGHLIGHT_MS);
		return () => clearTimeout(t);
	}, [target]);
	const [state, setState] = useState<RowState>({ kind: 'idle' });
	// Waiting on the AI read (Open), or already on its way out.
	const busy = state.kind === 'busy' || out || leaving !== undefined;

	async function save(force: boolean) {
		setState({ kind: 'busy' });
		try {
			const r = await api.send<MatchSaveResponse>(
				'POST',
				`/api/matches/${m.id}/save`,
				force ? { force: true } : {},
			);
			setState({ kind: 'idle' });
			onDraft(r);
		} catch (err) {
			const apiErr = err instanceof ApiError ? err : null;
			if (apiErr?.code === 'conflict') {
				const { duplicates } = apiErr.body as MatchSaveConflict;
				setState({ kind: 'conflict', duplicates });
				return;
			}
			const key = apiErr ? aiErrorMessage(apiErr) : null;
			setState(
				key
					? { kind: 'error', text: `${key.text} to read postings for you.`, settingsLink: true }
					: {
							kind: 'error',
							text: "Couldn't read that posting. Try again.",
							settingsLink: false,
						},
			);
		}
	}

	// Save for later and Dismiss leave at once; a failure brings the row back with a note. The
	// Undo bar shows once the row is out.
	async function saveForLater(swiped = false) {
		setState({ kind: 'idle' });
		onLeave(m.id, false);
		try {
			await api.send('POST', `/api/matches/${m.id}/later`);
		} catch {
			onStay(m.id);
			setState({
				kind: 'error',
				text: "Couldn't save it for later. Try again.",
				settingsLink: false,
			});
			return;
		}
		onLater({ ...m, state: 'later' }, () => {
			if (swiped) onUndo({ kind: 'later', item: m, from: 'new' });
		});
	}

	async function dismiss(swiped = false) {
		setState({ kind: 'idle' });
		onLeave(m.id, true);
		try {
			await api.send('POST', `/api/matches/${m.id}/dismiss`);
		} catch {
			onStay(m.id);
			setState({ kind: 'error', text: "Couldn't dismiss it. Try again.", settingsLink: false });
			return;
		}
		onGone(m.id, () => {
			if (swiped) onUndo({ kind: 'dismissed', item: m, from: later ? 'later' : 'new' });
		});
	}

	// Swipe right saves (not in Look at later, where Open is the action); left dismisses.
	const { ref: swipeRef, dx } = useSwipe({
		onLeft: () => !busy && dismiss(true),
		onRight: later ? undefined : () => !busy && saveForLater(true),
	});
	const rowRef = useCallback(
		(node: HTMLLIElement | null) => {
			ref.current = node;
			swipeRef(node);
		},
		[swipeRef],
	);

	const place = [
		m.company,
		m.location,
		m.postedAt !== null && postedAge(m.postedAt),
		showSeen && `seen ${shortDate(m.seenOn)}`,
	]
		.filter(Boolean)
		.join(' · ');

	return (
		<motion.li
			ref={rowRef}
			id={`match-${m.id}`}
			aria-labelledby={titleId}
			{...foldMotion(out, still)}
			data-highlighted={highlight || undefined}
			data-leaving={leaving}
			data-pulse={pulse ? 'ok' : undefined}
			className={cn(
				'group relative touch-pan-y touch-pinch-zoom scroll-mt-20 overflow-hidden',
				pulse && pulseClass,
			)}
		>
			{dx !== 0 && (
				<div
					aria-hidden
					className={cn(
						'absolute inset-0 flex items-center px-g21 font-semibold text-body',
						dx > 0
							? 'justify-start bg-primary/20 text-primary'
							: 'justify-end bg-destructive/20 text-destructive',
					)}
				>
					{dx > 0 ? 'Save' : 'Dismiss'}
				</div>
			)}
			<div
				style={
					leaving
						? {
								transform: `translateX(${leaving === 'left' ? '-110%' : '110%'})`,
								opacity: 0,
								transition: `transform ${LEAVE_MS - 20}ms ease-out, opacity ${LEAVE_MS - 20}ms ease-out`,
							}
						: {
								transform: dx ? `translateX(${dx}px)` : undefined,
								transition: dx ? 'none' : undefined,
							}
				}
				className="relative bg-card transition-[transform,background-color] duration-200 group-data-[highlighted]:bg-primary/10 motion-reduce:transition-none grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-g13 gap-y-g8 px-g21 py-g13 md:grid-cols-[2.5rem_minmax(0,1fr)_auto] md:items-start"
			>
				<CompanyLogo name={m.company} logoUrl={null} size="md" />
				<div className="min-w-0">
					<div className="flex items-start gap-g8">
						<span id={titleId} className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">
							{m.title}
						</span>
						{m.breakdown ? (
							<button
								type="button"
								aria-label={`Quick fit ${m.quickFit}, show breakdown`}
								aria-expanded={showBreakdown}
								className="-m-2.5 rounded-md p-g8 md:m-0 md:p-0"
								onClick={() => setShowBreakdown((v) => !v)}
							>
								<Score value={m.quickFit} />
							</button>
						) : (
							<Score value={m.quickFit} />
						)}
					</div>
					<div className="text-muted-foreground text-body">{place}</div>
					{m.pay && <div className="text-muted-foreground text-body">{m.pay}</div>}
					{m.breakdown && m.breakdown.location.status !== 'ok' && (
						<div
							className={`text-body ${m.breakdown.location.status === 'outside' ? 'text-warn' : 'text-muted-foreground'}`}
						>
							{m.breakdown.location.note}
						</div>
					)}
					{later && m.goneAt !== null && (
						<div className="text-body text-warn">No longer on the board</div>
					)}
					{showBreakdown && m.breakdown && (
						<div className="mt-g5">
							<Breakdown breakdown={m.breakdown} />
						</div>
					)}
					{m.why && <div className="mt-g5 text-small text-muted-foreground">{m.why}</div>}
				</div>
				{state.kind !== 'conflict' && (
					<div className="col-span-full grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-g8 md:col-span-1 md:flex">
						<Button
							type="button"
							className={actBtn}
							disabled={busy}
							onClick={() => (later ? save(false) : saveForLater())}
						>
							{later ? 'Open' : 'Save'}
						</Button>
						<Button
							type="button"
							variant="outline"
							className={actBtn}
							disabled={busy}
							onClick={() => dismiss()}
						>
							Dismiss
						</Button>
						{isHttps(m.url) ? (
							<Button asChild variant="outline" className={actBtn}>
								<a href={m.url} target="_blank" rel="noopener noreferrer">
									Open posting <ExternalLinkIcon aria-hidden />
								</a>
							</Button>
						) : (
							// Not https: shown to copy, never linked.
							<span className="max-w-40 self-center truncate text-muted-foreground text-small md:max-w-48">
								{m.url}
							</span>
						)}
					</div>
				)}
				{state.kind === 'conflict' ? (
					<div className={cn(warnBox, 'col-span-full grid gap-g8 md:col-start-2')}>
						{state.duplicates.map((d) => (
							<div key={d.id} className="grid gap-g5">
								<div>
									<PipelineLine dup={d} />
								</div>
								<div className="text-muted-foreground text-small">
									"{d.title}" at {d.company}
								</div>
							</div>
						))}
						<div className="grid grid-cols-2 gap-g8 md:flex">
							{state.duplicates.map((d) => (
								<Button key={d.id} asChild variant="outline" className={actBtn}>
									<Link to={`/pipeline?job=${d.id}`}>Open existing</Link>
								</Button>
							))}
							<Button type="button" className={actBtn} onClick={() => save(true)}>
								Save anyway
							</Button>
						</div>
					</div>
				) : (
					m.duplicate && (
						<div className={cn(warnBox, 'col-span-full md:col-start-2')}>
							<PipelineLine dup={m.duplicate} /> ·{' '}
							<Link to={`/pipeline?job=${m.duplicate.jobId}`} className="text-primary underline">
								Open job
							</Link>
						</div>
					)
				)}
				{state.kind === 'error' && (
					<p role="alert" className="col-span-full text-destructive text-body md:col-start-2">
						{state.settingsLink ? (
							<Link to="/settings/ai" className="underline">
								{state.text}
							</Link>
						) : (
							state.text
						)}
					</p>
				)}
			</div>
		</motion.li>
	);
}

const SHOWN = 5;

function MatchSection({
	name,
	title,
	info,
	meta,
	section,
	showSeen,
	onMore,
	loading = false,
	failed = false,
	onUndo,
	target,
	leaving,
	folding,
	pulsing,
	still,
	gen,
	...moves
}: RowMoves & {
	name: ReviewSectionName;
	title: string;
	info?: string;
	meta: string;
	section: ReviewSection;
	showSeen: boolean;
	/** Loads the section's next page; omitted for today's list, which isn't paged. */
	onMore?: () => void;
	loading?: boolean;
	failed?: boolean;
	onUndo: (u: Undo) => void;
	target: number | null;
	leaving: Leaving | null;
	/** Rows folding away while their save or dismiss goes through. */
	folding: ReadonlySet<number>;
	pulsing: (id: number) => boolean;
	still: boolean;
	/** Which /review answer the rows came from: a new one (a filter change) shows the first few again. */
	gen: number;
}) {
	const matches = section.items;
	const later = name === 'later';
	// The answer "Show all" was pressed under. A linked match past the first few opens the full
	// list so it can be shown.
	const [allFor, setAllFor] = useState<number | null>(() =>
		target !== null && matches.findIndex((m) => m.id === target) >= SHOWN ? gen : null,
	);
	const all = allFor === gen;
	const shown = all ? matches : matches.slice(0, SHOWN);
	const more = matches.length - shown.length;
	const linkBtn = 'min-h-11 text-foreground underline disabled:opacity-50 md:min-h-0';
	const footer =
		more > 0 ? (
			<>
				{more} more ·{' '}
				<button type="button" className={linkBtn} onClick={() => setAllFor(gen)}>
					Show all {matches.length}
				</button>
			</>
		) : section.next && onMore ? (
			<>
				Showing {matches.length} of {section.matched} ·{' '}
				<button type="button" className={linkBtn} disabled={loading} onClick={onMore}>
					Show {REVIEW_PAGE} more
				</button>
				{failed && (
					<span role="alert" className="ml-g8 text-destructive">
						Couldn't load more. Try again.
					</span>
				)}
			</>
		) : null;
	const rows = (
		<ul className="divide-y divide-border">
			{shown.map((m) => (
				<MatchRow
					key={m.id}
					m={m}
					showSeen={showSeen}
					later={later}
					{...moves}
					onUndo={(u) => onUndo({ ...u, section: name })}
					target={m.id === target}
					leaving={leaving?.id === m.id ? leaving.dir : undefined}
					out={folding.has(m.id)}
					still={still}
					pulse={pulsing(m.id)}
				/>
			))}
		</ul>
	);
	if (later)
		return (
			<LookAtLater
				count={section.matched}
				defaultOpen={shown.some((m) => m.id === target)}
				footer={footer}
			>
				{rows}
			</LookAtLater>
		);
	return (
		<SectionCard
			title={title}
			info={info}
			meta={meta}
			footerClassName="text-muted-foreground text-body"
			footer={footer}
		>
			{rows}
		</SectionCard>
	);
}

/** "Matches are paused." with Resume, while new matches are paused (from the wrap-up list). */
function PausedLine() {
	const [paused, setPaused] = useState(false);
	const [failed, setFailed] = useState(false);
	// Read again whenever the page regains focus: a failed read doesn't hide the line for good,
	// and a pause or Resume from another device shows up.
	useEffect(() => {
		let live = true;
		const read = () =>
			getSettings().then(
				(s) => live && setPaused(s.matches.paused),
				() => {},
			);
		void read();
		window.addEventListener('focus', read);
		return () => {
			live = false;
			window.removeEventListener('focus', read);
		};
	}, []);
	if (!paused) return null;
	async function resume() {
		setFailed(false);
		try {
			await api.send('PUT', '/api/settings', { matches: { paused: false } });
			setPaused(false);
		} catch {
			setFailed(true);
		}
	}
	return (
		<div className={cn(warnBox, 'flex flex-wrap items-center justify-between gap-g8 text-body')}>
			<span>Matches are paused.</span>
			<Button type="button" variant="outline" className="h-11 px-g13 md:h-9" onClick={resume}>
				Resume
			</Button>
			{failed && (
				<span role="alert" className="w-full text-destructive">
					Couldn't resume. Try again.
				</span>
			)}
		</div>
	);
}

/**
 * The cleared queue (spec §4.2). A save or dismiss that leaves no new and no later matches, with
 * no filter on, plays the Tally once and remembers `tally:{today}` (the DOL day). Coming back the
 * same day to an empty queue shows the finished tally, if anything was decided today. `decided`
 * marks the next data change as their doing; a list that loads empty, or empties under a filter,
 * plays nothing. Undefined `counts` is still loading; null failed to load.
 */
function useCleared(data: { today: string } | null, empty: boolean, filtering: boolean) {
	const say = useAnnounce();
	const decided = useRef(false);
	const [tally, setTally] = useState<{ play: boolean; counts?: MatchTally | null } | null>(null);
	const today = data?.today;

	// The latest tally asked for; an answer for an older one (the queue refilled since) is dropped.
	const seq = useRef(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on each data change (a decision lands as one)
	useEffect(() => {
		const mine = decided.current;
		decided.current = false;
		if (!today || !empty || filtering) {
			seq.current++;
			setTally(null);
			return;
		}
		const key = `tally:${today}`;
		if (mine) {
			markOnce(key);
			say('All caught up');
			setTally({ play: true });
		} else if (tally || !seenOnce(key)) {
			return;
		} else {
			setTally({ play: false });
		}
		const asked = ++seq.current;
		const settle = (next: typeof tally) => asked === seq.current && setTally(next);
		api.get<MatchTally>('/api/matches/tally').then(
			(counts) => {
				// Coming back: only a day with decisions in it shows the tally. Nothing decided
				// (they were all undone) forgets the clear, so the next visit doesn't show it at all.
				if (mine || counts.saved + counts.dismissed > 0) return settle({ play: mine, counts });
				clearOnce(key);
				settle(null);
			},
			// The queue was cleared today (it played here): keep the tally, without its numbers.
			() => settle({ play: mine, counts: null }),
		);
	}, [data]);

	return {
		tally,
		/** Call before a save or dismiss moves a row out. */
		decide: () => {
			decided.current = true;
		},
	};
}

/** The Matches page body: the search box, Look at later, watched boards, then alert emails (today, then older). */
export function MatchList() {
	const target = useTargetMatch();
	const review = useReview({ fresh: target !== null });
	const { data, move } = review;
	const [draft, setDraft] = useState<MatchSaveResponse | null>(null);
	const [undo, setUndo] = useState<Undo | null>(null);
	const [undoFailed, setUndoFailed] = useState(false);
	const empty = data ? data.matched === 0 && data.sections.later.matched === 0 : false;
	const cleared = useCleared(data, empty, review.filtering);
	// A saved or dismissed row leaves at once and comes back if the server says no.
	const rows = useFold<number>();
	const { still } = rows;
	const { pulsing, pulse } = usePulses<number>();
	const [leaving, setLeaving] = useState<Leaving | null>(null);
	// The sliding row and when it started, read after the save answers (past the render that set it).
	const sliding = useRef<{ id: number; at: number } | null>(null);
	const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(leaveTimer.current), []);

	// A new list (the filter changed) closes the Undo bar: its counts belong to the old one.
	const gen = data?.gen;
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when a new list lands
	useEffect(() => {
		setUndo(null);
		setUndoFailed(false);
	}, [gen]);

	// The Undo bar lasts 5 s; a newer swipe restarts it.
	useEffect(() => {
		if (!undo && !undoFailed) return;
		const t = setTimeout(() => {
			setUndo(null);
			setUndoFailed(false);
		}, UNDO_MS);
		return () => clearTimeout(t);
	}, [undo, undoFailed]);

	if (review.error && !data) return <LoadError what="matches" onRetry={review.retry} />;
	if (!data) return <Loading />;

	// A row starts leaving as the save or dismiss is sent. The queue's last one slides out (spec
	// §4.2), so the tally can rise in its place; the rest fold shut.
	const leave = (id: number, queue: boolean, dir: Leaving['dir'] = 'left') => {
		const last = queue && !review.filtering && data.matched + data.sections.later.matched === 1;
		if (!last || still) return rows.fold(id);
		clearTimeout(leaveTimer.current);
		sliding.current = { id, at: Date.now() };
		setLeaving({ id, dir });
	};
	const stay = (id: number) => {
		if (sliding.current?.id === id) {
			sliding.current = null;
			setLeaving(null);
		}
		rows.unfold(id);
	};
	// The server took it: `drop` takes the row out once its slide or fold has played.
	const done = (id: number, drop: () => void) => {
		const slide = sliding.current;
		if (slide?.id !== id) return rows.gone(id, drop);
		clearTimeout(leaveTimer.current);
		leaveTimer.current = setTimeout(
			() => {
				sliding.current = null;
				setLeaving(null);
				drop();
			},
			Math.max(0, LEAVE_MS - (Date.now() - slide.at)),
		);
	};
	// A row gone by a save or dismiss is their decision; the queue may now be cleared.
	const gone = (id: number, then?: () => void) =>
		done(id, () => {
			cleared.decide();
			move(id);
			then?.();
		});
	// Saved for later: it flashes as it lands in Look at later.
	const toLater = (m: MatchItem, then?: () => void) =>
		done(m.id, () => {
			move(m.id, { section: 'later', item: m });
			pulse(m.id);
			then?.();
		});
	async function undoLast() {
		if (!undo) return;
		const { kind, item, from, section } = undo;
		setUndo(null);
		try {
			await api.send('POST', `/api/matches/${item.id}/${from === 'later' ? 'later' : 'new'}`);
		} catch {
			setUndoFailed(true);
			return;
		}
		// A row swiped to Look at later is there even when not loaded (past its boundary).
		move(
			item.id,
			{ section, item: { ...item, state: from === 'later' ? 'later' : 'new' } },
			kind === 'later' ? 'later' : undefined,
		);
		pulse(item.id);
	}
	const clear = () => {
		review.changeChips([]);
		review.changeText('');
	};
	const { later, watched, today, earlier } = data.sections;
	const common = {
		onLeave: leave,
		onStay: stay,
		onGone: gone,
		onLater: toLater,
		onDraft: setDraft,
		onUndo: setUndo,
		target,
		leaving,
		folding: rows.leaving,
		pulsing,
		still,
		gen: data.gen,
	};
	const paging = (name: PagedSection) => ({
		onMore: () => void review.loadMore(name),
		loading: review.loading[name],
		failed: review.pageFailed[name],
	});

	return (
		<>
			<PausedLine />
			{(review.filtering || !empty) && (
				<ChipSearch
					label="Search matches"
					chips={review.chips}
					text={review.text}
					suggestions={review.suggestions}
					onChipsChange={review.changeChips}
					onTextChange={review.changeText}
					count={review.count}
				/>
			)}
			{review.error && <LoadError what="matches" onRetry={review.retry} />}
			{later.matched > 0 && (
				<MatchSection
					name="later"
					title="Look at later"
					meta={`${later.matched} saved for later`}
					section={later}
					showSeen={false}
					{...paging('later')}
					{...common}
				/>
			)}
			{empty ? (
				review.filtering ? (
					<p className="flex items-center gap-g8 text-muted-foreground">
						Nothing matches.
						<Button
							variant="link"
							className="h-auto min-h-11 px-g8 py-0 md:min-h-0 md:px-0"
							onClick={clear}
						>
							Clear
						</Button>
					</p>
				) : cleared.tally ? (
					<Tally counts={cleared.tally.counts} play={cleared.tally.play} />
				) : (
					<p className="rounded-xl border border-border bg-card px-g21 py-g21 text-muted-foreground text-body">
						No new matches. New ones come from your watched boards and job alert emails each
						morning.
					</p>
				)
			) : (
				<>
					{watched.matched > 0 && (
						<MatchSection
							name="watched"
							title="From companies you watch"
							meta={`${watched.matched} new`}
							section={watched}
							showSeen={false}
							{...paging('watched')}
							{...common}
						/>
					)}
					{today.matched > 0 && (
						<MatchSection
							name="today"
							title="From your alerts"
							info="Ranked by quick fit, 0 to 100: how well the title, location and level match what you're looking for. Worked out in code, no AI."
							meta={`${today.matched} new today`}
							section={today}
							showSeen={false}
							{...common}
						/>
					)}
					{earlier.matched > 0 && (
						<MatchSection
							name="earlier"
							title="Earlier"
							meta={`${earlier.matched} not handled · kept ${data.keepDays} days`}
							section={earlier}
							showSeen
							{...paging('earlier')}
							{...common}
						/>
					)}
				</>
			)}
			{(undo || undoFailed) && (
				<div
					role="status"
					className="fixed inset-x-3 bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4.5rem)] z-50 flex items-center justify-between gap-g13 rounded-xl border bg-card px-g21 py-g8 text-body shadow-lg md:inset-x-auto md:right-6 md:bottom-6"
				>
					<span>
						{undo
							? undo.kind === 'later'
								? 'Saved for later'
								: 'Dismissed'
							: "Couldn't undo. Try again."}
					</span>
					{undo && (
						<Button type="button" variant="ghost" className="h-11 px-g13 md:h-9" onClick={undoLast}>
							Undo
						</Button>
					)}
				</div>
			)}
			<PasteDialog
				open={draft !== null}
				initial=""
				fromMatch={draft ?? undefined}
				onSaved={() => {
					if (!draft) return;
					leave(draft.matchId, true, 'right');
					gone(draft.matchId);
				}}
				onOpenChange={(o) => {
					if (!o) setDraft(null);
				}}
			/>
		</>
	);
}
