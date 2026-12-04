import { ArrowRightLeftIcon, NotebookPenIcon } from 'lucide-react';
import { m, useReducedMotion } from 'motion/react';
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ActionMenu } from '@/components/action-menu';
import { BlurSwap } from '@/components/blur-swap';
import { CompanyLogo } from '@/components/CompanyLogo';
import { weekday } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { GROW_MS, PULSE_MS } from '@/lib/motion-timing';
import { useSplit } from '@/lib/use-split';
import type { TodayResponse } from '../../shared/api';
import { dateIn } from '../../shared/dates';
import { CalendarAsksCard } from '../features/calendar/CalendarAsksCard';
import { MoveTaskDialog } from '../features/contacts/MoveTaskDialog';
import { Deadline, Ring } from '../features/dol/DolProgress';
import { DraftsCard, shortDay } from '../features/drafts/DraftsCard';
import { EarlierRound } from '../features/interviews/EarlierRound';
import { kindLabel } from '../features/interviews/InterviewForm';
import { FromEmailCard } from '../features/mail/FromEmailCard';
import { MatchesCard } from '../features/matches/MatchesCard';
import { useAnnounce } from '../features/moments/announce';
import { useRingMoment } from '../features/moments/useRingMoment';
import { WrapUpCards } from '../features/wrapup/WrapUpCard';

// Loaded the first time a prep brief opens.
const PrepBriefSheet = lazy(() =>
	import('../features/interviews/PrepBrief').then((m) => ({ default: m.PrepBriefSheet })),
);

/** Opens the job's panel on the Pipeline page. */
const jobLink = (id: number) => `/pipeline?job=${id}`;
/** Opens the person's panel on the Contacts page. */
const contactLink = (id: number) => `/contacts?contact=${id}`;
/** How long the Undo bar stays after ticking a task. */
const UNDO_MS = 5000;
/** Quiet this long, a job waiting on a reply offers Withdraw. */
const WITHDRAW_AFTER_DAYS = 21;

type DueTask = TodayResponse['tasks'][number];
/** A task ticked off the agenda, and where it sat, so Undo puts it back. */
type Ticked = { task: DueTask; index: number };
/** A row's text block as a link; the row keeps its own buttons beside it. */
// overflow-wrap:anywhere: a meeting link or other text with no spaces wraps inside the row
// instead of running past the card.
const rowLink =
	'group min-w-0 flex-1 rounded-sm text-body [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "2026-11-05" → "Thursday, November 5". */
const longDate = (date: string) =>
	new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
		weekday: 'long',
		month: 'long',
		day: 'numeric',
		timeZone: 'UTC',
	});

function greeting(timeZone: string) {
	const hour = Number(
		new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(
			new Date(),
		),
	);
	return hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';
}

// A row leaving (ticked, withdrawn) shrinks shut with a wipe; one coming back grows open.
const SHUT = { height: 0, clipPath: 'inset(0 0 100% 0)' };
const OPEN = { height: 'auto', clipPath: 'inset(0 0 0% 0)' };

function Tile({
	title,
	id,
	pulse = false,
	children,
}: {
	title: string;
	id: string;
	/** Its count just changed because of something you did: it flashes once. */
	pulse?: boolean;
	children: ReactNode;
}) {
	return (
		<section
			aria-labelledby={id}
			data-pulse={pulse ? 'ok' : undefined}
			className={`flex min-w-0 flex-col rounded-xl border border-border bg-card p-g13 ${pulse ? 'motion-safe:animate-pulse-ok' : ''}`}
		>
			<h2 id={id} className="truncate text-small font-medium text-muted-foreground">
				{title}
			</h2>
			{children}
		</section>
	);
}

/**
 * The DOL tile: this week's ring and deadline. The ring closes the first time it shows the week
 * met (spec §4.3), steps 1–3 only: the strip and the run stay on the DOL page.
 */
function DolTile({ dol, today }: { dol: NonNullable<TodayResponse['dol']>; today: string }) {
	const { met } = dol;
	const ring = useRingMoment({
		weekStart: dol.weekStart,
		current: true,
		met,
		inARow: dol.run.inARow,
	});
	const shownMet = met && ring.at('met');
	return (
		<Tile title="DOL work search" id="t-dol">
			{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a tap skips the ring moment; Escape does the same from the keyboard */}
			<div className="flex items-center gap-g13" onClick={() => ring.playing && ring.skip()}>
				<Ring
					count={dol.count}
					required={dol.required}
					met={met}
					celebrate={ring.playing ? { counted: ring.at('count') } : undefined}
				/>
				<div className="grid text-body">
					<span>
						{met
							? 'Done for this week'
							: dol.sameDay
								? `All on one day: 1 more on another day by ${weekday(dol.weekEnd)}`
								: `${dol.required - dol.count} more by ${weekday(dol.weekEnd)}`}
					</span>
					<m.span
						key={String(shownMet)}
						initial={ring.playing ? { opacity: 0 } : false}
						animate={{ opacity: 1 }}
						transition={{ duration: 0.25, ease: 'easeOut' }}
					>
						<Deadline
							deadline={dol.deadline}
							today={today}
							weekEnd={dol.weekEnd}
							met={shownMet}
							pending={met && !shownMet}
						/>
					</m.span>
				</div>
			</div>
			{dol.earlier.count > 0 && dol.earlier.latest && (
				<Link
					to={`/dol?date=${dol.earlier.latest}`}
					data-tone="warn"
					className="text-body text-warn underline"
				>
					{dol.earlier.count} unconfirmed from earlier weeks
				</Link>
			)}
			<Link to="/dol" className="mt-auto text-body underline">
				Open DOL log
			</Link>
		</Tile>
	);
}

function Card({ title, id, children }: { title: string; id: string; children: ReactNode }) {
	return (
		// A column: when it shares a row with a taller card, its footer link stays at the bottom.
		<section aria-labelledby={id} className="flex flex-col rounded-xl border border-border bg-card">
			<h2 id={id} className="border-b border-border px-g21 py-g13 font-semibold">
				{title}
			</h2>
			{children}
		</section>
	);
}

/** One tap: the long-quiet job moves to Withdrawn, as moving it by hand would. */
function WithdrawButton({
	job,
	busy,
	failed,
	onWithdraw,
}: {
	job: TodayResponse['quiet'][number];
	busy: boolean;
	failed: boolean;
	onWithdraw: () => void;
}) {
	return (
		<span className="flex shrink-0 flex-col items-end gap-g5 pr-g21">
			<Button
				type="button"
				variant="outline"
				className="h-11"
				aria-label={`Withdraw from ${job.company.name} · ${job.title}`}
				disabled={busy}
				onClick={onWithdraw}
			>
				Withdraw
			</Button>
			{failed && (
				<span role="alert" className="text-small text-destructive">
					Couldn't withdraw. Try again.
				</span>
			)}
		</span>
	);
}

/** A tile's count: it blur-crossfades as it changes, and a zero steps back. */
const Big = ({ n }: { n: number }) => (
	<b
		className={`font-heading text-heading font-semibold tabular-nums ${n === 0 ? 'text-muted-foreground' : ''}`}
	>
		<BlurSwap swapKey={String(n)}>{n}</BlurSwap>
	</b>
);

export function Today() {
	const [data, setData] = useState<TodayResponse | null>(null);
	const split = useSplit();
	const [error, setError] = useState(false);
	const [briefFor, setBriefFor] = useState<number | null>(null);
	const [ticked, setTicked] = useState<Ticked | null>(null);
	const [tickError, setTickError] = useState('');
	const [moving, setMoving] = useState<DueTask | null>(null);
	const announce = useAnnounce();
	const still = useReducedMotion() ?? false;
	// Ticked tasks shrinking away, and the timers that then drop them from the list.
	const [leaving, setLeaving] = useState<ReadonlySet<number>>(new Set());
	const dropTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
	// Quiet jobs being withdrawn (shrunk away while the save runs), and ones whose save failed.
	const [withdrawing, setWithdrawing] = useState<ReadonlySet<number>>(new Set());
	const [withdrawFailed, setWithdrawFailed] = useState<ReadonlySet<number>>(new Set());
	// What just changed because of you: a tile ('t-tasks', 't-quiet') or a task row ('task:3')
	// flashes once, each for PULSE_MS of its own.
	const [pulses, setPulses] = useState<ReadonlySet<string>>(new Set());
	const pulseTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
	useEffect(() => {
		const drops = dropTimers.current;
		const pulseT = pulseTimers.current;
		return () => {
			for (const t of drops.values()) clearTimeout(t);
			for (const t of pulseT) clearTimeout(t);
		};
	}, []);
	const pulse = (key: string) => {
		setPulses((p) => new Set(p).add(key));
		const t = setTimeout(() => {
			pulseTimers.current.delete(t);
			setPulses((p) => {
				const next = new Set(p);
				next.delete(key);
				return next;
			});
		}, PULSE_MS);
		pulseTimers.current.add(t);
	};
	const toggleIn = (set: ReadonlySet<number>, id: number, on: boolean) => {
		const next = new Set(set);
		if (on) next.add(id);
		else next.delete(id);
		return next;
	};
	// The clock for "Earlier today": a round moves down once it's over, without a reload.
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 60_000);
		return () => clearInterval(timer);
	}, []);

	const load = useCallback(
		() =>
			api.get<TodayResponse>('/api/today').then(
				(d) => {
					setData(d);
					setError(false);
				},
				() => setError(true),
			),
		[],
	);
	useEffect(() => {
		void load();
	}, [load]);

	// Check on open: what you sent from Gmail lately. When that changed anything (a draft sent,
	// a task ticked), Today and Drafts to send are read again.
	const [synced, setSynced] = useState(0);
	const syncSent = useCallback(
		() =>
			api.send<{ changed?: number }>('POST', '/api/mail/sync-sent').then(
				(r) => {
					if (!r?.changed) return;
					void load();
					setSynced((n) => n + 1);
				},
				() => {},
			),
		[load],
	);
	useEffect(() => {
		void syncSent();
	}, [syncSent]);

	// Back after a while (e.g. the app left open overnight): reload, so the dashboard shows today.
	useEffect(() => {
		const onVisible = () => {
			if (document.hidden) return;
			void load();
			void syncSent();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => document.removeEventListener('visibilitychange', onVisible);
	}, [load, syncSent]);

	// The Undo bar (or its error) lasts 5 s; a newer tick restarts it.
	useEffect(() => {
		if (!ticked && !tickError) return;
		const timer = setTimeout(() => {
			setTicked(null);
			setTickError('');
		}, UNDO_MS);
		return () => clearTimeout(timer);
	}, [ticked, tickError]);

	const setTasks = (f: (tasks: DueTask[]) => DueTask[]) =>
		setData((d) => (d ? { ...d, tasks: f(d.tasks) } : d));

	async function tick(t: DueTask, index: number) {
		setTickError('');
		setTicked(null);
		// The row shrinks away at once and leaves the list when it has; the count drops now.
		setLeaving((l) => toggleIn(l, t.id, true));
		dropTimers.current.set(
			t.id,
			setTimeout(
				() => {
					dropTimers.current.delete(t.id);
					setTasks((list) => list.filter((x) => x.id !== t.id));
					setLeaving((l) => toggleIn(l, t.id, false));
				},
				still ? 0 : GROW_MS,
			),
		);
		try {
			await api.send('PATCH', `/api/tasks/${t.id}`, { done: true });
			setTicked({ task: t, index });
			pulse('t-tasks');
		} catch {
			const drop = dropTimers.current.get(t.id);
			if (drop) {
				// Still shrinking: it grows back where it was.
				clearTimeout(drop);
				dropTimers.current.delete(t.id);
			} else setTasks((list) => [...list.slice(0, index), t, ...list.slice(index)]);
			setLeaving((l) => toggleIn(l, t.id, false));
			setTickError("Couldn't mark that task done. Try again.");
		}
	}

	async function undoTick() {
		if (!ticked) return;
		const { task: t, index } = ticked;
		setTicked(null);
		try {
			await api.send('PATCH', `/api/tasks/${t.id}`, { done: false });
			const drop = dropTimers.current.get(t.id);
			if (drop) {
				// Undone before it finished folding away: it is still in the list, and stays.
				clearTimeout(drop);
				dropTimers.current.delete(t.id);
				setLeaving((l) => toggleIn(l, t.id, false));
			} else setTasks((list) => [...list.slice(0, index), t, ...list.slice(index)]);
			pulse(`task:${t.id}`);
		} catch {
			setTickError("Couldn't undo. Open the task's job or person to untick it.");
		}
	}

	/** The quiet job leaves at once; it comes back with a note if the save fails. */
	async function withdraw(job: TodayResponse['quiet'][number], statusId: number) {
		setWithdrawFailed((f) => toggleIn(f, job.id, false));
		setWithdrawing((w) => toggleIn(w, job.id, true));
		try {
			await api.send('POST', `/api/jobs/${job.id}/status`, { statusId });
		} catch {
			setWithdrawing((w) => toggleIn(w, job.id, false));
			setWithdrawFailed((f) => toggleIn(f, job.id, true));
			return;
		}
		await load();
		setWithdrawing((w) => toggleIn(w, job.id, false));
		pulse('t-quiet');
		announce(`Withdrew from ${job.company.name} · ${job.title}`);
	}

	// Only a first load that fails replaces the page; a failed reload keeps what is shown.
	if (!data)
		return (
			<div className="mx-auto max-w-6xl">
				{error ? <LoadError what="today's dashboard" onRetry={() => void load()} /> : <Loading />}
			</div>
		);

	const { dol, interviews, tomorrow, tasks, quiet, timeZone, pastRounds } = data;
	// The counts leave out what is already on its way out.
	const dueTasks = tasks.filter((t) => !leaving.has(t.id));
	const quietCount = quiet.filter((j) => !withdrawing.has(j.id)).length;
	const overdue = dueTasks.filter((t) => t.overdue).length;
	const rowMotion = (out: boolean, back: boolean) => ({
		initial: back && !still ? SHUT : false,
		animate: out ? SHUT : OPEN,
		transition: { duration: still ? 0 : GROW_MS / 1000, ease: 'easeOut' as const },
	});
	// Over: ended, or its outcome already set. Those go under "Earlier today", below what's ahead.
	const over = (i: (typeof interviews)[number]) =>
		i.outcome === 'passed' ||
		i.outcome === 'rejected' ||
		Date.parse(i.startsAt) + i.durationMin * 60_000 <= now;
	const ahead = interviews.filter((i) => !over(i));
	const earlier = interviews.filter(over);
	const time = (iso: string) =>
		new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });

	const interviewRow = (i: TodayResponse['interviews'][number]) => (
		<li
			key={`i${i.id}`}
			className="flex flex-wrap gap-g13 border-b border-border px-g21 py-g13 last:border-b-0 md:flex-nowrap"
		>
			<CompanyLogo name={i.job.company} logoUrl={i.job.logoUrl} />
			<Link to={jobLink(i.jobId)} className={rowLink}>
				<b className="block font-semibold group-hover:underline">
					{time(i.startsAt)} · Round {i.round} · {kindLabel(i.kind)}
				</b>
				<span className="block text-muted-foreground">
					{i.job.company} · {i.job.title}
				</span>
				{(i.people || i.location) && (
					<span className="block text-muted-foreground">
						{[i.people && `with ${i.people}`, i.location].filter(Boolean).join(' · ')}
					</span>
				)}
			</Link>
			<Button
				type="button"
				variant="outline"
				className="h-11 shrink-0 basis-full self-center md:h-9 md:basis-auto"
				onClick={() => setBriefFor(i.id)}
			>
				<NotebookPenIcon aria-hidden /> Prep brief
			</Button>
		</li>
	);

	return (
		<section className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-g34">
			{!data.hasJobs && (
				<p className="text-body">
					No jobs yet. Add your first one in{' '}
					<Link to="/pipeline" className="underline">
						Pipeline
					</Link>
					.
				</p>
			)}
			{/* The golden split from 1280px: content on the 61.8% side, actions on the 38.2% side.
			    Narrower, the two stack, content first. */}
			<div className="grid grid-cols-[minmax(0,1fr)] items-end gap-g21 xl:grid-cols-[minmax(0,1.618fr)_minmax(0,1fr)] xl:gap-g34">
				<div className="min-w-0">
					<p className="text-small text-muted-foreground">{longDate(data.today)}</p>
					<h1 className="text-heading font-semibold">
						{greeting(timeZone)}, {data.greetingName}.
					</h1>
					<p className="text-body text-muted-foreground">
						{interviews.length > 0
							? `${plural(interviews.length, 'interview')} today.`
							: 'No interviews today.'}
					</p>
				</div>
				{/* Three counts across. */}
				<div className="grid grid-cols-3 gap-g8">
					<Tile title="Today" id="t-today">
						<Big n={interviews.length} />
						<span className="text-small text-muted-foreground">
							{plural(interviews.length, 'interview')}
						</span>
					</Tile>
					<Tile title="Tasks due" id="t-tasks" pulse={pulses.has('t-tasks')}>
						<Big n={dueTasks.length} />
						<span
							data-tone={overdue > 0 ? 'warn' : undefined}
							className={`text-small ${overdue > 0 ? 'text-warn' : 'text-muted-foreground'}`}
						>
							{overdue > 0 ? `${overdue} overdue` : 'None overdue'}
						</span>
					</Tile>
					<Tile title="Quiet > 7 days" id="t-quiet" pulse={pulses.has('t-quiet')}>
						<Big n={quietCount} />
						<span className="text-small text-muted-foreground">waiting on a reply</span>
					</Tile>
				</div>
				{/* Stacked, the Actions column ends the page: the DOL tile stays near the top. */}
				{dol && !split && <DolTile dol={dol} today={data.today} />}
			</div>

			<div className="grid grid-cols-[minmax(0,1fr)] items-start gap-g34 xl:grid-cols-[minmax(0,1.618fr)_minmax(0,1fr)]">
				<div className="grid grid-cols-[minmax(0,1fr)] gap-g21">
					{/* After accepting an offer: the to-do list until it's done or dismissed. */}
					<WrapUpCards />
					<Card title="Today's agenda" id="c-agenda">
						{interviews.length + tasks.length === 0 ? (
							<p className="px-g21 py-g21 text-body text-muted-foreground">
								Nothing scheduled today.
							</p>
						) : (
							<>
								<ul className="empty:hidden">
									{ahead.map(interviewRow)}
									{tasks.map((t, index) => {
										const where = [t.job?.title, t.contact?.name].filter(Boolean).join(' · ');
										const to =
											t.jobId !== null
												? jobLink(t.jobId)
												: t.contactId !== null
													? contactLink(t.contactId)
													: null;
										const text = (
											<>
												<b className={`block font-semibold ${to ? 'group-hover:underline' : ''}`}>
													{t.title}
												</b>
												{where && <span className="block text-muted-foreground">{where}</span>}
											</>
										);
										const out = leaving.has(t.id);
										const back = pulses.has(`task:${t.id}`);
										return (
											<m.li
												key={`t${t.id}`}
												{...rowMotion(out, back)}
												aria-hidden={out || undefined}
												inert={out || undefined}
												data-pulse={back ? 'ok' : undefined}
												className={`flex items-center gap-g13 overflow-hidden border-b border-border px-g21 py-g5 last:border-b-0 ${back ? 'motion-safe:animate-pulse-ok' : ''}`}
											>
												<label className="-ml-2 flex size-11 shrink-0 cursor-pointer items-center justify-center">
													<input
														type="checkbox"
														className="size-4 accent-primary"
														aria-label={`Done: ${t.title}`}
														checked={false}
														onChange={() => void tick(t, index)}
													/>
												</label>
												{to ? (
													<Link to={to} className={`${rowLink} py-g8`}>
														{text}
													</Link>
												) : (
													<div className="min-w-0 flex-1 py-g8 text-body [overflow-wrap:anywhere]">
														{text}
													</div>
												)}
												{/* A task with nowhere to go can be given a place here; linked ones move from their panel. */}
												{!to && (
													<ActionMenu
														label={`Actions for ${t.title}`}
														title={t.title}
														groups={[
															{
																items: [
																	{
																		label: 'Move to…',
																		icon: ArrowRightLeftIcon,
																		onSelect: () => setMoving(t),
																	},
																],
															},
														]}
													/>
												)}
												{t.overdue ? (
													<span data-tone="warn" className="text-small font-semibold text-warn">
														Overdue
													</span>
												) : (
													<span className="text-small text-muted-foreground">Due today</span>
												)}
											</m.li>
										);
									})}
								</ul>
								{earlier.length > 0 && (
									<>
										<h3
											id="c-earlier"
											className="border-b border-border px-g21 pt-g13 pb-g5 text-small font-semibold uppercase tracking-wide text-muted-foreground"
										>
											Earlier today
										</h3>
										<ul aria-labelledby="c-earlier">
											{earlier.map((i) => (
												<EarlierRound
													key={`e${i.id}`}
													i={i}
													when={time(i.startsAt)}
													href={jobLink(i.jobId)}
													onChanged={load}
												/>
											))}
										</ul>
									</>
								)}
							</>
						)}
						{tomorrow.length > 0 && (
							<>
								<h3 className="border-y border-border bg-muted/40 px-g21 py-g8 text-body font-medium text-muted-foreground">
									Tomorrow
								</h3>
								<ul>{tomorrow.map(interviewRow)}</ul>
							</>
						)}
					</Card>
					{/* Company replies can carry several proposals each: they need the wide column. */}
					<FromEmailCard timeZone={timeZone} />
					<MatchesCard />
				</div>
				<aside aria-label="Actions" className="grid grid-cols-[minmax(0,1fr)] gap-g21">
					{dol && split && <DolTile dol={dol} today={data.today} />}
					<DraftsCard timeZone={timeZone} reload={synced} />
					<CalendarAsksCard timeZone={timeZone} />
					{/* Rounds from earlier days still without an outcome. */}
					{pastRounds.length > 0 && (
						<Card title="How did it go?" id="c-past-rounds">
							<ul aria-labelledby="c-past-rounds">
								{pastRounds.map((i) => {
									const day = dateIn(i.startsAt, timeZone);
									return (
										<EarlierRound
											key={`p${i.id}`}
											i={i}
											when={`${weekday(day)}, ${shortDay(day)} · ${time(i.startsAt)}`}
											href={jobLink(i.jobId)}
											onChanged={load}
											leaveOnAnswer
										/>
									);
								})}
							</ul>
						</Card>
					)}
					<Card title="Waiting on a reply" id="c-quiet">
						{quiet.length === 0 ? (
							<p className="px-g21 py-g21 text-body text-muted-foreground">
								No applications waiting on a reply.
							</p>
						) : (
							<ul>
								{quiet.map((j) => (
									<m.li
										key={j.id}
										{...rowMotion(withdrawing.has(j.id), false)}
										aria-hidden={withdrawing.has(j.id) || undefined}
										inert={withdrawing.has(j.id) || undefined}
										className="flex items-center overflow-hidden border-b border-border last:border-b-0"
									>
										<Link
											to={jobLink(j.id)}
											className="group flex min-w-0 flex-1 items-center gap-g13 px-g21 py-g13 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
										>
											<CompanyLogo name={j.company.name} logoUrl={j.company.logoUrl} />
											<div className="min-w-0 flex-1 text-body">
												<b className="block truncate font-semibold group-hover:underline">
													{j.title}
												</b>
												<span className="block text-muted-foreground">
													{j.company.name} · {j.daysQuiet} days quiet
												</span>
											</div>
											<span className="text-small text-muted-foreground">{j.status.label}</span>
										</Link>
										{j.daysQuiet >= WITHDRAW_AFTER_DAYS && data.withdrawStatusId !== null && (
											<WithdrawButton
												job={j}
												busy={withdrawing.has(j.id)}
												failed={withdrawFailed.has(j.id)}
												onWithdraw={() => {
													if (data.withdrawStatusId !== null)
														void withdraw(j, data.withdrawStatusId);
												}}
											/>
										)}
									</m.li>
								))}
							</ul>
						)}
						<Link
							to="/pipeline"
							className="mt-auto block border-t border-border px-g21 py-g13 text-body underline"
						>
							Open pipeline
						</Link>
					</Card>
				</aside>
			</div>
			{briefFor !== null && (
				<Suspense fallback={null}>
					<PrepBriefSheet interviewId={briefFor} onClose={() => setBriefFor(null)} />
				</Suspense>
			)}
			<MoveTaskDialog
				task={moving}
				onOpenChange={(o) => !o && setMoving(null)}
				onMoved={() => {
					setMoving(null);
					void load();
				}}
			/>
			{(ticked || tickError) && (
				<div
					role="status"
					className="fixed inset-x-3 bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4.5rem)] z-50 flex items-center justify-between gap-g13 rounded-xl border bg-card px-g21 py-g8 text-body shadow-lg md:inset-x-auto md:right-6 md:bottom-6"
				>
					<span>{ticked ? `Done: ${ticked.task.title}` : tickError}</span>
					{ticked && (
						<Button type="button" variant="ghost" className="h-11 px-g13 md:h-9" onClick={undoTick}>
							Undo
						</Button>
					)}
				</div>
			)}
		</section>
	);
}
