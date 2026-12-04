import { ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react';
import { m, useReducedMotion } from 'motion/react';
import {
	createContext,
	memo,
	type ReactNode,
	useCallback,
	useContext,
	useDeferredValue,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { BlurSwap } from '@/components/blur-swap';
import { CompanyLogo } from '@/components/CompanyLogo';
import { ChipSearch } from '@/components/chip-search';
import { shortDate } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet';
import { ApiError, api } from '@/lib/api';
import { GROW_MS, PULSE_MS } from '@/lib/motion-timing';
import type { ClosedQuiet, JobDetail, JobListItem, StatusRow } from '../../shared/api';
import { daysBetween, todayIn } from '../../shared/dates';
import { AppliedDialog } from '../features/jobs/AppliedDialog';
import { JobForm } from '../features/jobs/JobForm';
import { JobPanel } from '../features/jobs/JobPanel';
import { StatusMenu } from '../features/jobs/StatusMenu';
import { useJobs } from '../features/jobs/useJobs';
import { useAnnounce } from '../features/moments/announce';
import { FlagRaised } from '../features/moments/FlagRaised';
import { Landfall } from '../features/moments/Landfall';
import { OfferFollowUp } from '../features/moments/OfferFollowUp';
import { markOnce, seenOnce } from '../features/moments/useOnce';
import {
	type Chip,
	chipKey,
	type KindDef,
	loadChips,
	pruneChips,
	rowMatches,
	saveFilter,
	suggest,
	textMatches,
} from '../lib/chips';

const QUIET_AFTER_DAYS = 7;
/** Moves that wait for the server's answer before the row moves (see setStatus). */
const WAITS = new Set(['applied', 'offer', 'accepted']);

type Scope = 'active' | 'all';
const FILTER_KEY = 'pipeline';
// Rows past this many may be drawn only once they scroll near (the below-fold utility).
const FOLD_ROWS = 10;

const KINDS: KindDef<JobListItem>[] = [
	{
		kind: 'status',
		kindLabel: 'Status',
		values: (j) => [{ value: String(j.statusId), label: j.status.label }],
	},
	{
		kind: 'company',
		kindLabel: 'Company',
		values: (j) => [{ value: String(j.company.id), label: j.company.name }],
	},
	{
		kind: 'person',
		kindLabel: 'Person',
		values: (j) => j.people.map((p) => ({ value: String(p.id), label: p.name })),
	},
	{ kind: 'title', kindLabel: 'Title', values: (j) => [{ value: j.title, label: j.title }] },
];

/** What was remembered, checked: the stored JSON is not trusted. */
function loadPipelineFilter(): { chips: Chip[]; scope: Scope } {
	const { chips, saved } = loadChips(FILTER_KEY);
	return { chips, scope: saved.scope === 'all' ? 'all' : 'active' };
}

/** What closed jobs' badges count, and the time zone their days are counted in. */
const QuietSettings = createContext<{ closedQuiet: ClosedQuiet; timeZone: string }>({
	closedQuiet: 'last_contact',
	timeZone: 'America/New_York',
});

function QuietBadge({ job }: { job: JobListItem }) {
	const { closedQuiet, timeZone } = useContext(QuietSettings);
	const closed = job.status.isEnd;
	if (closed && closedQuiet === 'off') return null;
	if (closed && closedQuiet === 'closed' && job.closedOn) {
		const days = Math.max(0, daysBetween(job.closedOn, todayIn(timeZone)));
		return (
			<Badge
				variant="outline"
				title={`Closed ${shortDate(job.closedOn)}`}
				className="text-muted-foreground"
			>
				closed {days}d ago
			</Badge>
		);
	}
	const warn =
		!closed &&
		job.daysQuiet > QUIET_AFTER_DAYS &&
		(job.status.role === 'applied' || job.status.role === 'screen');
	return (
		<Badge
			variant="outline"
			title={`Last contact ${shortDate(job.lastContact)}`}
			data-tone={warn ? 'warn' : undefined}
			className={warn ? 'border-warn text-warn' : 'text-muted-foreground'}
		>
			{job.daysQuiet}d quiet
		</Badge>
	);
}

const SHUT = { height: 0, clipPath: 'inset(0 0 100% 0)' };
const OPEN = { height: 'auto', clipPath: 'inset(0 0 0% 0)' };

/**
 * A group's rows. A group opened or closed on its own grows from its header while its rows wipe
 * in from the top, and shrinks back when closed (its rows stay until then). Others (on load,
 * Expand all, a filter) just appear and go, as does everything with Reduce Motion.
 */
function GroupBody({
	open,
	animate,
	children,
}: {
	open: boolean;
	animate: boolean;
	/** The rows, built only while they show. */
	children: () => ReactNode;
}) {
	const still = useReducedMotion() ?? false;
	const moving = animate && !still;
	const [shown, setShown] = useState(open);
	const [was, setWas] = useState(open);
	if (open !== was) {
		setWas(open);
		if (open) setShown(true);
		else if (!moving) setShown(false);
	}
	useEffect(() => {
		if (open || !shown) return;
		const t = setTimeout(() => setShown(false), GROW_MS);
		return () => clearTimeout(t);
	}, [open, shown]);
	if (!shown) return null;
	return (
		<m.div
			data-group-body
			data-animate={String(animate)}
			initial={moving ? SHUT : false}
			animate={open ? OPEN : SHUT}
			transition={{ duration: moving ? GROW_MS / 1000 : 0, ease: 'easeOut' }}
			className="overflow-hidden"
		>
			{children()}
		</m.div>
	);
}

/** A job just moved to Offer: its row plays Flag raised, from the status it left. */
type OfferMoment = { jobId: number; from: StatusRow };

// Memoized, so typing in the search re-renders only the rows that come or go.
const JobRowItem = memo(function JobRowItem({
	job,
	statuses,
	selected,
	onSelect,
	onChoose,
	moment,
	onMomentDone,
	pending,
	saving,
	pulsing,
	belowFold,
}: {
	job: JobListItem;
	statuses: StatusRow[];
	selected: boolean;
	pending: boolean;
	/** Shown in its new status while the move saves. */
	saving: boolean;
	/** Its move (or its adding) was just saved: it flashes once. */
	pulsing: boolean;
	/** Past the first screenful of rows: the browser may skip drawing it until it scrolls near. */
	belowFold: boolean;
	onSelect: (id: number) => void;
	onChoose: (job: JobListItem, status: StatusRow) => void;
	/** Set while this row plays the offer moment (steps 1–3; the follow-up is a toast). */
	moment?: OfferMoment;
	onMomentDone?: () => void;
}) {
	const row = (offer: boolean, flag?: ReactNode) => (
		<JobRow
			job={job}
			statuses={statuses}
			selected={selected}
			onSelect={onSelect}
			onChoose={onChoose}
			pending={pending}
			saving={saving}
			// Until the badge step the status still reads the one it left.
			shown={moment && !offer ? { ...job, statusId: moment.from.id, status: moment.from } : job}
			tone={moment ? (offer ? 'border-ok text-ok' : '') : undefined}
			flag={flag}
		/>
	);
	return (
		<li
			data-job-id={job.id}
			data-pulse={pulsing ? 'ok' : undefined}
			className={`border-b border-border ${selected ? 'bg-accent' : ''} ${belowFold ? 'below-fold' : ''} ${pulsing ? 'motion-safe:animate-pulse-ok' : ''}`}
		>
			{moment ? (
				// The flag runs up in the status button, so the row keeps its layout.
				<FlagRaised play onDone={onMomentDone}>
					{row}
				</FlagRaised>
			) : (
				row(false)
			)}
		</li>
	);
});

function JobRow({
	job,
	shown,
	statuses,
	selected,
	tone,
	flag,
	pending,
	saving,
	onSelect,
	onChoose,
}: {
	job: JobListItem;
	/** The job as its status button shows it. */
	shown: JobListItem;
	statuses: StatusRow[];
	selected: boolean;
	tone?: string;
	/** The offer moment's flag, shown in the status button while it plays. */
	flag?: ReactNode;
	/** A status move is in flight. */
	pending: boolean;
	/** A move shown early is saving. */
	saving: boolean;
	onSelect: (id: number) => void;
	onChoose: (job: JobListItem, status: StatusRow) => void;
}) {
	const place = [job.location, job.workMode].filter(Boolean).join(' · ');
	return (
		<div className="flex flex-wrap items-center gap-g8 px-g13 py-g8 md:flex-nowrap">
			<button
				type="button"
				aria-pressed={selected}
				onClick={() => onSelect(job.id)}
				className="flex min-h-11 min-w-0 basis-full items-center gap-g13 text-left md:basis-auto md:flex-1"
			>
				<CompanyLogo name={job.company.name} logoUrl={job.company.logoUrl} />
				<span className="min-w-0 flex-1">
					<b className="block truncate font-semibold">{job.title}</b>
					<span className="block truncate text-body text-muted-foreground">
						{job.company.name}
						{place && ` · ${place}`}
					</span>
					{job.nextStep && <span className="block truncate text-small">{job.nextStep}</span>}
				</span>
			</button>
			<span className="ml-10 md:ml-0">
				<QuietBadge job={job} />
			</span>
			<span className="ml-auto md:ml-0">
				<StatusMenu
					job={shown}
					statuses={statuses}
					className={tone}
					icon={flag}
					size="row"
					pending={pending}
					saving={saving}
					onChoose={(s) => onChoose(job, s)}
				/>
			</span>
		</div>
	);
}

export function Pipeline() {
	const { jobs, statuses, timeZone, closedQuiet, error, loaded, refresh, retry } = useJobs();
	const quietSettings = useMemo(() => ({ closedQuiet, timeZone }), [closedQuiet, timeZone]);
	// Moves shown before the server has answered: the job sits in its new group meanwhile.
	const [placed, setPlaced] = useState<ReadonlyMap<number, StatusRow>>(new Map());
	const place = (id: number, status: StatusRow | null) =>
		setPlaced((p) => {
			const next = new Map(p);
			if (status) next.set(id, status);
			else next.delete(id);
			return next;
		});
	const shownJobs = useMemo(
		() =>
			placed.size === 0
				? jobs
				: jobs.map((j) => {
						const to = placed.get(j.id);
						return to ? { ...j, statusId: to.id, status: to } : j;
					}),
		[jobs, placed],
	);
	// Jobs whose status move is in flight: their status button waits.
	const [moving, setMoving] = useState<ReadonlySet<number>>(new Set());
	const busy = (id: number, on: boolean) =>
		setMoving((m) => {
			const next = new Set(m);
			if (on) next.add(id);
			else next.delete(id);
			return next;
		});
	// A saved move's place goes once the list itself shows the job there.
	useEffect(() => {
		const caught = [...placed].filter(
			([id, to]) => !moving.has(id) && jobs.find((j) => j.id === id)?.statusId === to.id,
		);
		if (caught.length === 0) return;
		setPlaced((p) => {
			const next = new Map(p);
			for (const [id] of caught) next.delete(id);
			return next;
		});
	}, [jobs, placed, moving]);
	const [open, setOpen] = useState<Record<number, boolean>>({});
	// The group last opened or closed on its own: only it grows or shrinks.
	// Remembered with the filter it was tapped under: a filter change later just shows groups.
	const [grown, setGrown] = useState<{ id: number; filterKey: string } | null>(null);
	// While a filter is on, groups open and close here instead, so the open state for the
	// unfiltered list is left as it was. Not saved: a new filter starts with every group open.
	const [filterOpen, setFilterOpen] = useState<{ key: string; open: Record<number, boolean> }>({
		key: '',
		open: {},
	});
	const [remembered] = useState(loadPipelineFilter);
	const [chips, setChips] = useState<Chip[]>(remembered.chips);
	const [scope, setScope] = useState<Scope>(remembered.scope);
	const [text, setText] = useState('');
	const pruned = useRef(false);
	// Links (the paste flow, duplicate notices) may name a job: /pipeline?job=7, or ask to add: ?add=1.
	const [params, setParams] = useSearchParams();
	const selectedJobId = Number(params.get('job')) || null;
	const navigate = useNavigate();
	const location = useLocation();
	// A job opens as a page of its own: opening it from the list adds a history entry, so the
	// browser's Back returns to the list, scrolled where it was.
	const listScroll = useRef<number | null>(null);
	const openJob = (id: number) => {
		listScroll.current = window.scrollY;
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				next.set('job', String(id));
				return next;
			},
			{ state: { fromList: true } },
		);
	};
	// ← Pipeline: back to the list entry it was opened from; a job opened from a link elsewhere
	// (Today, the paste box) swaps itself for the list instead.
	const closeJob = () => {
		if ((location.state as { fromList?: boolean } | null)?.fromList) {
			navigate(-1);
			return;
		}
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				next.delete('job');
				return next;
			},
			{ replace: true },
		);
	};
	const [adding, setAdding] = useState(false);
	const [applying, setApplying] = useState<JobListItem | null>(null);
	const [rejecting, setRejecting] = useState<{ job: JobListItem; status: StatusRow } | null>(null);
	const [actionError, setActionError] = useState('');
	const [moment, setMoment] = useState<OfferMoment | null>(null);
	const [followUp, setFollowUp] = useState<JobListItem | null>(null);
	const toast = useRef<HTMLDivElement>(null);
	// The pop-up takes focus when it appears, so keyboard and screen-reader users meet it.
	useEffect(() => {
		if (followUp) toast.current?.querySelector('button')?.focus();
	}, [followUp]);
	/** Closes the pop-up and puts focus back on the job's status button, where the move was made. */
	function closeFollowUp(job: JobListItem) {
		setFollowUp(null);
		document.querySelector<HTMLElement>(`li[data-job-id="${job.id}"] [aria-haspopup]`)?.focus();
	}
	const [landed, setLanded] = useState<JobListItem | null>(null);
	// Jobs whose move or adding was just saved: each row (or its group's header) flashes once,
	// for PULSE_MS of its own, so one job's pulse never cuts another's short.
	const [pulses, setPulses] = useState<ReadonlyMap<number, number>>(new Map());
	const pulseCount = useRef(0);
	const pulseTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
	useEffect(() => {
		const timers = pulseTimers.current;
		return () => {
			for (const t of timers) clearTimeout(t);
		};
	}, []);
	const unpulse = (jobId: number, only?: number) =>
		setPulses((p) => {
			if (!p.has(jobId) || (only !== undefined && p.get(jobId) !== only)) return p;
			const next = new Map(p);
			next.delete(jobId);
			return next;
		});
	const pulseJob = (jobId: number) => {
		const n = ++pulseCount.current;
		setPulses((p) => new Map(p).set(jobId, n));
		const t = setTimeout(() => {
			pulseTimers.current.delete(t);
			unpulse(jobId, n);
		}, PULSE_MS);
		pulseTimers.current.add(t);
	};
	const announce = useAnnounce();
	const still = useReducedMotion();

	async function setStatus(job: JobListItem, status: StatusRow) {
		setActionError('');
		busy(job.id, true);
		// Most moves show at once. Applied may need its dialog, and Offer and Accepted play their
		// moments from the status the job left, so those wait for the server.
		const early = !WAITS.has(status.role ?? '');
		if (early) {
			place(job.id, status);
			// A pulse still fading from this job's last move must not seem to confirm this one.
			unpulse(job.id);
		}
		let moved: JobDetail | null = null;
		try {
			moved = await api.send<JobDetail>('POST', `/api/jobs/${job.id}/status`, {
				statusId: status.id,
			});
		} catch {
			if (early) {
				// Back where it was, as it was: not "Moving…" while the list reloads.
				place(job.id, null);
				busy(job.id, false);
			}
			setActionError(`Couldn't move ${job.title}. Try again.`);
		}
		// A saved move keeps its place until a list showing it arrives (an effect below): this
		// refresh may be dropped for a newer one that hasn't answered yet.
		await refresh();
		busy(job.id, false);
		// Offer and Accepted confirm themselves with their moments.
		if (moved && status.role !== 'offer' && status.role !== 'accepted') saved(job, status);
		if (moved && status.role === 'offer') offerMoment(job, moved);
		// Landfall (spec §4.4): it speaks and plays once per job itself.
		if (moved && status.role === 'accepted') setLanded(job);
	}

	/** A move the server confirmed: said aloud, and its row flashes. */
	function saved(job: JobListItem, status: StatusRow) {
		announce(`${job.title} moved to ${status.label}`);
		pulseJob(job.id);
	}

	/** Flag raised (spec §4.1), once per move to Offer on this device. */
	function offerMoment(job: JobListItem, moved: JobDetail) {
		// The move's status event names it; without one, the time of the move still does.
		const event = moved.history?.at(-1)?.id ?? Date.now();
		const once = `offer:${job.id}:${event}`;
		if (seenOnce(once)) return;
		markOnce(once);
		announce(`Offer: ${job.title} at ${job.company.name}`);
		setFollowUp(null);
		setMoment({ jobId: job.id, from: job.status });
	}

	/** A job whose application DOL already records moves straight back; otherwise ask. */
	async function toApplied(job: JobListItem, status: StatusRow) {
		setActionError('');
		busy(job.id, true);
		let moved = false;
		try {
			await api.send('POST', `/api/jobs/${job.id}/status`, { statusId: status.id });
			moved = true;
		} catch (err) {
			if (err instanceof ApiError && err.code === 'use_applied_flow') {
				busy(job.id, false);
				return setApplying(job);
			}
			setActionError(`Couldn't move ${job.title}. Try again.`);
		}
		await refresh();
		busy(job.id, false);
		if (moved) saved(job, status);
	}

	function choose(job: JobListItem, status: StatusRow) {
		if (status.role === 'applied') void toApplied(job, status);
		else if (status.role === 'rejected') setRejecting({ job, status });
		else void setStatus(job, status);
	}

	// A job saved while already on this page isn't in the list yet: fetch once for it.
	const selectedJob = shownJobs.find((j) => j.id === selectedJobId);
	const missing = loaded && selectedJobId !== null && !selectedJob;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a different missing job must refetch too
	useEffect(() => {
		if (missing) void refresh();
	}, [missing, selectedJobId, refresh]);

	// The job panel keeps its tab (?tab=) and tailoring review (?tailor=1, also the paste flow's
	// "Tailor resume") in the URL while open; once it closes, they go too.
	const leftover = selectedJobId === null && (params.has('tab') || params.has('tailor'));
	useEffect(() => {
		if (!leftover) return;
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				next.delete('tab');
				next.delete('tailor');
				return next;
			},
			{ replace: true },
		);
	}, [leftover, setParams]);

	// Back on the list (Back or ← Pipeline): where it was scrolled when the job opened.
	useEffect(() => {
		if (selectedJobId !== null || listScroll.current === null) return;
		const y = listScroll.current;
		listScroll.current = null;
		window.scrollTo?.(0, y);
	}, [selectedJobId]);

	const wantsAdd = params.get('add') === '1';
	useEffect(() => {
		if (!wantsAdd) return;
		setAdding(true);
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				next.delete('add');
				return next;
			},
			{ replace: true },
		);
	}, [wantsAdd, setParams]);

	// Once, when jobs and statuses first arrive: forget chips whose value is gone. A failed load
	// leaves an empty list, so it would drop every chip; wait for one that worked.
	useEffect(() => {
		if (pruned.current || !loaded || error) return;
		pruned.current = true;
		const available = new Set<string>();
		// Jobs in hidden statuses never render, so a chip only they match is gone too.
		for (const j of jobs.filter((j) => !j.status.hidden))
			for (const def of KINDS)
				for (const v of def.values(j)) available.add(chipKey({ kind: def.kind, value: v.value }));
		const kept = pruneChips(chips, available);
		if (kept.length !== chips.length) {
			setChips(kept);
			saveFilter(FILTER_KEY, { chips: kept, scope });
		}
	}, [loaded, error, jobs, chips, scope]);

	function changeChips(next: Chip[]) {
		setChips(next);
		saveFilter(FILTER_KEY, { chips: next, scope });
	}
	function changeScope(next: Scope) {
		setScope(next);
		saveFilter(FILTER_KEY, { chips, scope: next });
	}

	const suggestions = useMemo(() => suggest(jobs, KINDS, chips, text), [jobs, chips, text]);
	// The list follows the typed text a beat behind, so a keystroke never waits on filtering.
	const query = useDeferredValue(text);
	const filtering = chips.length > 0 || query.trim() !== '';
	const filterKey = JSON.stringify([chips.map(chipKey), query.trim(), scope]);
	const openWhileFiltering = filterOpen.key === filterKey ? filterOpen.open : {};
	const refreshJobs = useCallback(() => void refresh(), [refresh]);
	const visible = statuses.filter((s) => !s.hidden).sort((a, b) => a.position - b.position);
	const startsCollapsed = (s: StatusRow) => s.role === 'saved' || s.isEnd;
	const isOpen = (s: StatusRow) =>
		filtering ? (openWhileFiltering[s.id] ?? true) : (open[s.id] ?? !startsCollapsed(s));
	const toggle = (s: StatusRow) => {
		setGrown({ id: s.id, filterKey });
		if (filtering)
			setFilterOpen({ key: filterKey, open: { ...openWhileFiltering, [s.id]: !isOpen(s) } });
		else setOpen({ ...open, [s.id]: !isOpen(s) });
	};
	const named = useMemo(
		() => new Set(chips.filter((c) => c.kind === 'status').map((c) => c.value)),
		[chips],
	);
	// The matching jobs by status, in one pass over the list.
	const matching = useMemo(() => {
		const byStatus = new Map<number, JobListItem[]>();
		for (const j of shownJobs) {
			if (scope !== 'all' && j.status.isEnd && !named.has(String(j.statusId))) continue;
			if (!rowMatches(j, KINDS, chips)) continue;
			const fields = [
				j.title,
				j.company.name,
				j.location,
				j.status.label,
				...j.people.map((p) => p.name),
				j.notes,
			];
			if (!textMatches(fields, query)) continue;
			const group = byStatus.get(j.statusId);
			if (group) group.push(j);
			else byStatus.set(j.statusId, [j]);
		}
		return byStatus;
	}, [shownJobs, chips, query, scope, named]);
	const groups = visible
		.map((s) => ({ s, group: matching.get(s.id) ?? [] }))
		.filter(({ s, group }) =>
			filtering ? group.length > 0 : scope === 'all' || !s.isEnd || named.has(String(s.id)),
		);
	const shown = groups.reduce((n, g) => n + g.group.length, 0);
	// How many rows sit above each group's first one, counting only open groups.
	const rowsAbove = new Map<number, number>();
	let rows = 0;
	for (const { s, group } of groups) {
		rowsAbove.set(s.id, rows);
		if (isOpen(s)) rows += group.length;
	}
	// Jobs in end statuses (Rejected, Withdrawn, Accepted…) that show only with Show closed on.
	const closed = shownJobs.filter((j) => j.status.isEnd && !j.status.hidden).length;
	// Expand all / Collapse all act on the groups on screen, not end groups hidden under Active.
	const onScreen = groups.map((g) => g.s);
	const anyOpen = onScreen.some(isOpen);
	const setAll = (expanded: boolean) => {
		setGrown(null);
		const next = Object.fromEntries(onScreen.map((s) => [s.id, expanded]));
		if (filtering) setFilterOpen({ key: filterKey, open: next });
		else setOpen({ ...open, ...next });
	};
	/** The row's steps are over: the follow-up shows as a toast. */
	function finishMoment() {
		if (!moment) return;
		setFollowUp(jobs.find((j) => j.id === moment.jobId) ?? null);
		setMoment(null);
	}
	// A row that isn't on screen (its group collapsed, or filtered out) can't play: go straight to
	// the follow-up.
	// The open job plays it in its Status card instead.
	const momentShown =
		moment !== null &&
		(selectedJobId !== null
			? selectedJobId === moment.jobId
			: groups.some(({ s, group }) => isOpen(s) && group.some((j) => j.id === moment.jobId)));
	/** The open job's status button, playing the offer moment like a row would. */
	const jobStatus = (job: JobListItem) => {
		const menu = (shown: JobListItem, tone?: string, flag?: ReactNode) => (
			<StatusMenu
				job={shown}
				statuses={statuses}
				className={tone}
				icon={flag}
				pending={moving.has(job.id) && !placed.has(job.id)}
				saving={moving.has(job.id) && placed.has(job.id)}
				onChoose={(s) => choose(job, s)}
			/>
		);
		if (moment?.jobId !== job.id) return menu(job);
		const from = { ...job, statusId: moment.from.id, status: moment.from };
		return (
			<FlagRaised play onDone={finishMoment}>
				{(offer, flag) => (offer ? menu(job, 'border-ok text-ok', flag) : menu(from, '', flag))}
			</FlagRaised>
		);
	};
	// The rows get callbacks that never change, which call this render's handlers, so memo holds.
	const handlers = useRef({ openJob, choose, finishMoment });
	useLayoutEffect(() => {
		handlers.current = { openJob, choose, finishMoment };
	});
	const onSelectRow = useCallback((id: number) => handlers.current.openJob(id), []);
	const onChooseRow = useCallback(
		(job: JobListItem, status: StatusRow) => handlers.current.choose(job, status),
		[],
	);
	const onRowMomentDone = useCallback(() => handlers.current.finishMoment(), []);
	// Where each pulse shows: the job's row when it is on screen, else its group's header when
	// that is, else nowhere (the move was still announced).
	const pulseRows = new Set<number>();
	const pulseHeaders = new Set<number>();
	for (const id of pulses.keys()) {
		const where = groups.find(({ group }) => group.some((j) => j.id === id));
		if (!where) continue;
		if (isOpen(where.s)) pulseRows.add(id);
		else pulseHeaders.add(where.s.id);
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the row goes missing, not per render
	useEffect(() => {
		if (moment && !momentShown) finishMoment();
	}, [moment, momentShown]);

	return (
		<QuietSettings.Provider value={quietSettings}>
			<section className={selectedJobId === null ? 'mx-auto max-w-5xl' : 'mx-auto max-w-6xl'}>
				{selectedJobId !== null ? (
					<JobPanel
						jobId={selectedJobId}
						timeZone={timeZone}
						statuses={statuses}
						status={selectedJob && jobStatus(selectedJob)}
						onClose={closeJob}
						onChanged={refreshJobs}
					/>
				) : (
					<>
						<div className="flex items-center justify-between gap-g13">
							<h1 className="text-heading font-semibold">Pipeline</h1>
							<Button className="h-11 md:h-9" onClick={() => setAdding(true)}>
								<PlusIcon aria-hidden /> Add job
							</Button>
						</div>
						{error && (
							<div className="mt-g13">
								<LoadError what="your jobs" onRetry={() => void retry()} />
							</div>
						)}
						{actionError && (
							<p role="alert" className="mt-g13 text-body text-destructive">
								{actionError}
							</p>
						)}
						<ChipSearch
							className="mt-g13"
							label="Search jobs"
							chips={chips}
							text={text}
							suggestions={suggestions}
							onChipsChange={changeChips}
							onTextChange={setText}
							count={filtering ? { shown, total: jobs.length, noun: 'jobs' } : undefined}
						/>
						{/* One line right above the groups: what shows, and opening or closing them all. */}
						<div className="mt-g5 flex flex-wrap items-center justify-between gap-g8">
							<label className="inline-flex min-h-11 items-center gap-g8 text-body text-muted-foreground md:min-h-8">
								<input
									type="checkbox"
									role="switch"
									aria-checked={scope === 'all'}
									checked={scope === 'all'}
									onChange={(e) => changeScope(e.target.checked ? 'all' : 'active')}
									className="size-4 accent-primary"
								/>
								Show closed ({closed})
							</label>
							<Button
								variant="ghost"
								className="h-11 text-muted-foreground md:h-8"
								disabled={onScreen.length === 0}
								onClick={() => setAll(!anyOpen)}
							>
								<BlurSwap swapKey={anyOpen ? 'collapse' : 'expand'}>
									{anyOpen ? (
										<ChevronsDownUpIcon aria-hidden />
									) : (
										<ChevronsUpDownIcon aria-hidden />
									)}
								</BlurSwap>
								{anyOpen ? 'Collapse all' : 'Expand all'}
							</Button>
						</div>
						{!loaded ? (
							<div className="mt-g13">
								<Loading />
							</div>
						) : (
							<div className="mt-g5 overflow-hidden rounded-xl border border-border bg-card">
								{!filtering && !error && jobs.length === 0 && (
									<p className="px-g13 py-g21 text-muted-foreground">
										No jobs yet. Add one or paste a posting.
									</p>
								)}
								{!filtering && scope === 'active' && closed > 0 && shown === 0 && (
									<p className="flex flex-wrap items-center gap-x-g8 px-g13 py-g8 text-muted-foreground">
										No open jobs.
										<Button
											variant="link"
											className="h-11 px-0 md:h-8"
											onClick={() => changeScope('all')}
										>
											Show closed ({closed})
										</Button>
									</p>
								)}
								{filtering && shown === 0 && (
									// The box's own Clear sits right above: no second one here.
									<p className="px-g13 py-g21 text-muted-foreground">Nothing matches.</p>
								)}
								{groups.map(({ s, group }) => {
									const expanded = isOpen(s);
									return (
										<div key={s.id}>
											<h2 className="border-b border-border bg-muted text-body font-semibold">
												<button
													type="button"
													aria-expanded={expanded}
													onClick={() => toggle(s)}
													data-pulse={pulseHeaders.has(s.id) ? 'ok' : undefined}
													className={`flex min-h-11 w-full items-center gap-g8 px-g13 text-left ${pulseHeaders.has(s.id) ? 'motion-safe:animate-pulse-ok' : ''}`}
												>
													<ChevronRightIcon
														className={`size-4 transition-transform duration-200 ease-out motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`}
														aria-hidden
													/>
													{s.label}
													<span className="font-normal text-muted-foreground">{group.length}</span>
												</button>
											</h2>
											<GroupBody
												open={expanded}
												animate={grown?.id === s.id && grown.filterKey === filterKey}
											>
												{() => (
													<ul>
														{group.map((j, i) => (
															<JobRowItem
																key={j.id}
																job={j}
																statuses={statuses}
																selected={j.id === selectedJobId}
																onSelect={onSelectRow}
																onChoose={onChooseRow}
																moment={moment?.jobId === j.id ? moment : undefined}
																onMomentDone={onRowMomentDone}
																pending={moving.has(j.id) && !placed.has(j.id)}
																saving={moving.has(j.id) && placed.has(j.id)}
																pulsing={pulseRows.has(j.id)}
																belowFold={(rowsAbove.get(s.id) ?? 0) + i >= FOLD_ROWS}
															/>
														))}
													</ul>
												)}
											</GroupBody>
										</div>
									);
								})}
							</div>
						)}
					</>
				)}

				{followUp && (
					// Above the phone tab bar, like the matches Undo bar.
					<m.div
						key={followUp.id}
						ref={toast}
						role="region"
						aria-label="Offer next step"
						initial={still ? false : { opacity: 0, y: 8 }}
						animate={{ opacity: 1, y: 0 }}
						transition={{ duration: 0.25, ease: 'easeOut' }}
						className="fixed inset-x-3 bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4.5rem)] z-50 rounded-xl border bg-card px-g21 py-g13 shadow-lg md:inset-x-auto md:right-6 md:bottom-6 md:max-w-sm"
					>
						<OfferFollowUp
							job={{ id: followUp.id, title: followUp.title, company: followUp.company.name }}
							onClose={() => closeFollowUp(followUp)}
							onSaved={() => {
								closeFollowUp(followUp);
								void refresh();
							}}
						/>
					</m.div>
				)}

				{landed && (
					<Landfall
						key={landed.id}
						job={{ id: landed.id, title: landed.title, company: landed.company.name }}
						onClose={() => setLanded(null)}
					/>
				)}

				<Sheet open={adding} onOpenChange={setAdding}>
					{/* A stray tap outside must not throw away what was typed; X and Escape still close. */}
					<SheetContent onInteractOutside={(e) => e.preventDefault()}>
						<SheetHeader>
							<SheetTitle>Add job</SheetTitle>
							<SheetDescription>Save a job to track it in your pipeline.</SheetDescription>
						</SheetHeader>
						<JobForm
							onSaved={(id) => {
								setAdding(false);
								void refresh().then(() => pulseJob(id));
							}}
						/>
					</SheetContent>
				</Sheet>

				{applying && (
					<AppliedDialog
						job={applying}
						timeZone={timeZone}
						onClose={() => setApplying(null)}
						onDone={() => void refresh()}
					/>
				)}

				<Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>Mark as rejected?</DialogTitle>
							<DialogDescription>
								{rejecting?.job.title} at {rejecting?.job.company.name}
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button variant="outline" className="h-11 md:h-9" onClick={() => setRejecting(null)}>
								Cancel
							</Button>
							<Button
								className="h-11 md:h-9"
								onClick={() => {
									const r = rejecting;
									setRejecting(null);
									if (r) void setStatus(r.job, r.status);
								}}
							>
								Mark rejected
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</section>
		</QuietSettings.Provider>
	);
}
