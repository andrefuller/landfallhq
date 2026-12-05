import { cn } from 'cn';
import { ExternalLinkIcon } from 'lucide-react';
import { m as motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { selectCls } from '@/components/form';
import { Loading } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, api } from '@/lib/api';
import { foldMotion, pulseClass, useFold, usePulses } from '@/lib/fold';
import { getSettings, knownTimeZone } from '@/lib/settings';
import type { JobListItem } from '../../../shared/api';
import type { OutreachItem, OutreachResponse } from '../../../shared/mail';
import { LOOKBACK_DAYS } from '../../../shared/mail-values';
import { MailProgressLine, useMailProgress } from './MailProgress';
import { mailDay } from './MailSource';

const btn = 'h-11 md:h-9';
const retryBtn = 'h-auto min-h-11 px-g8 py-0 md:min-h-0 md:px-0';

/** "Kim Example · Senior Recruiter, Example Staffing · LinkedIn · 2 messages · Nov 9". */
function byline(m: OutreachItem, timeZone: string): string {
	const who = m.fromName || m.fromEmail;
	const role = [m.recruiterTitle, m.agency].filter(Boolean).join(', ');
	const via = m.via === 'linkedin' ? 'LinkedIn' : m.fromEmail;
	const count = m.count > 1 ? `${m.count} messages` : '';
	return [who, role, via, count, mailDay(m.lastDate, timeZone)].filter(Boolean).join(' · ');
}

/**
 * One the AI turned down, with Move to outreach (Ruling 44). It folds away at once, and comes back
 * with a note if it can't be moved; `onMoved` takes it out of the list.
 */
export function RejectedRow({
	m,
	timeZone,
	onMoved,
}: {
	m: OutreachItem;
	/** The DOL time zone for its date. */
	timeZone: string;
	onMoved: (m: OutreachItem) => void;
}) {
	const still = useReducedMotion() ?? false;
	const [out, setOut] = useState(false);
	const [error, setError] = useState('');
	const busy = out;
	async function move() {
		setOut(true);
		setError('');
		try {
			await api.send('POST', `/api/mail/outreach/${m.id}/restore`);
			onMoved(m);
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) return onMoved(m);
			setOut(false);
			setError("Couldn't move it. Try again.");
		}
	}
	return (
		<motion.li
			{...foldMotion(out, still)}
			className="grid gap-g8 overflow-hidden px-g21 py-g13 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"
		>
			<div className="min-w-0">
				<div className="truncate text-body">{m.subject || '(no subject)'}</div>
				<div className="truncate text-muted-foreground text-small">{byline(m, timeZone)}</div>
				{m.summary && <div className="text-muted-foreground text-small">{m.summary}</div>}
			</div>
			<Button
				type="button"
				variant="outline"
				className={btn}
				disabled={busy}
				onClick={() => void move()}
			>
				Move to outreach
			</Button>
			{error && (
				<p role="alert" className="text-destructive text-body md:col-span-2">
					{error}
				</p>
			)}
		</motion.li>
	);
}

/** Look back further for recruiter messages (Ruling 43): runs the mail check with that many days. */
function LookBack({
	lookback,
	timeZone,
	running,
	onStarted,
}: {
	lookback: OutreachResponse['lookback'];
	timeZone: string;
	running: boolean;
	onStarted: () => void;
}) {
	const pickerId = useId();
	const [days, setDays] = useState<number>(lookback.days);
	const [error, setError] = useState('');
	async function start() {
		setError('');
		try {
			await api.send('POST', '/api/mail/outreach/lookback', { days });
			onStarted();
		} catch {
			setError("Couldn't start it. The mail check may be running; try again when it finishes.");
		}
	}
	const last = lookback.at
		? `Last looked back ${lookback.days} days on ${mailDay(lookback.at, timeZone)}.`
		: 'Not looked back yet.';
	return (
		<div className="grid gap-g8 px-g21 py-g13 text-body">
			<div className="flex flex-wrap items-center gap-g8">
				<label htmlFor={pickerId} className="text-muted-foreground">
					Look back for recruiter messages
				</label>
				<select
					id={pickerId}
					className={`${selectCls} w-auto`}
					value={days}
					disabled={running}
					onChange={(e) => setDays(Number(e.target.value))}
				>
					{LOOKBACK_DAYS.map((d) => (
						<option key={d} value={d}>
							{d} days
						</option>
					))}
				</select>
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={running}
					onClick={() => void start()}
				>
					{running ? 'Looking…' : 'Look back'}
				</Button>
			</div>
			<p className="text-muted-foreground text-small">
				{`${last} Reads LinkedIn InMails and inbox mail with recruiting words from that far back; messages already seen are skipped.`}
			</p>
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
		</div>
	);
}

/** An outreach card that was just added as a job; kept here because the reload drops its row. */
type Added = { id: number; jobId: number; title: string; company: string };

function OutreachRow({
	m,
	timeZone,
	jobs,
	out,
	still,
	pulse,
	onFold,
	onUnfold,
	onGone,
	onAdded,
}: {
	m: OutreachItem;
	timeZone: string;
	jobs: JobListItem[];
	/** Folding away: added, attached or dismissed, the server not yet heard from. */
	out: boolean;
	still: boolean;
	/** Just moved here from Not outreach: flashes once. */
	pulse: boolean;
	onFold: (id: number) => void;
	onUnfold: (id: number) => void;
	onGone: (id: number, jobsChanged?: boolean) => void;
	onAdded: (done: Added) => void;
}) {
	const ids = { company: useId(), role: useId() };
	const [company, setCompany] = useState(m.company);
	const [title, setTitle] = useState(m.role);
	const [jobId, setJobId] = useState('');
	const [error, setError] = useState('');
	const busy = out;

	// Add, Attach and Dismiss fold the card away at once; a failure brings it back with a note.
	async function act(path: string, body: unknown, failed: string, after: (r: unknown) => void) {
		setError('');
		onFold(m.id);
		try {
			after(await api.send('POST', path, body));
		} catch (e) {
			// Already added, attached or dismissed elsewhere: nothing left to do here.
			if (e instanceof ApiError && e.status === 409) return onGone(m.id);
			onUnfold(m.id);
			setError(failed);
		}
	}

	const canAdd = company.trim() !== '' && title.trim() !== '';
	return (
		<motion.li
			{...foldMotion(out, still)}
			data-pulse={pulse ? 'ok' : undefined}
			className={cn('grid gap-g13 overflow-hidden px-g21 py-g13', pulse && pulseClass)}
		>
			<div className="min-w-0">
				<div className="font-medium text-body">{m.subject || '(no subject)'}</div>
				<div className="text-muted-foreground text-body [overflow-wrap:anywhere]">
					{byline(m, timeZone)}
				</div>
				{m.summary && <div className="mt-g5 text-body">{m.summary}</div>}
				{m.link && (
					<a
						href={m.link}
						target="_blank"
						rel="noreferrer"
						className="mt-g5 inline-flex items-center gap-g5 text-body underline underline-offset-2"
					>
						Open in LinkedIn
						<ExternalLinkIcon className="size-3.5" aria-hidden />
					</a>
				)}
			</div>
			<div className="grid gap-g8 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
				<div className="grid gap-g5">
					<label htmlFor={ids.company} className="text-muted-foreground text-small">
						Company
					</label>
					<Input
						id={ids.company}
						className={btn}
						value={company}
						placeholder={m.agency ? `Not named (recruiter at ${m.agency})` : 'Not named'}
						disabled={busy}
						onChange={(e) => setCompany(e.target.value)}
					/>
				</div>
				<div className="grid gap-g5">
					<label htmlFor={ids.role} className="text-muted-foreground text-small">
						Role
					</label>
					<Input
						id={ids.role}
						className={btn}
						value={title}
						placeholder="Not named"
						disabled={busy}
						onChange={(e) => setTitle(e.target.value)}
					/>
				</div>
				<Button
					type="button"
					className={`${btn} self-end`}
					disabled={busy || !canAdd}
					onClick={() =>
						void act(
							`/api/mail/outreach/${m.id}/add`,
							{ company: company.trim(), title: title.trim() },
							"Couldn't add it. Try again.",
							(r) =>
								onAdded({
									id: m.id,
									jobId: (r as { jobId: number }).jobId,
									title: title.trim(),
									company: company.trim(),
								}),
						)
					}
				>
					Add job
				</Button>
			</div>
			<div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-g8">
				<select
					aria-label="Attach to job"
					className={`${selectCls} min-w-0 md:max-w-64`}
					value={jobId}
					disabled={busy}
					onChange={(e) => setJobId(e.target.value)}
				>
					<option value="">Or attach to a job you have…</option>
					{jobs.map((j) => (
						<option key={j.id} value={j.id}>
							{j.company.name} · {j.title}
						</option>
					))}
				</select>
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={busy || !jobId}
					onClick={() =>
						void act(
							`/api/mail/${m.id}/assign`,
							{ jobId: Number(jobId) },
							"Couldn't attach it. Try again.",
							() => onGone(m.id, true),
						)
					}
				>
					Attach
				</Button>
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={busy}
					onClick={() =>
						void act(`/api/mail/outreach/${m.id}/dismiss`, undefined, "Couldn't dismiss it.", () =>
							onGone(m.id),
						)
					}
				>
					Dismiss
				</Button>
			</div>
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
		</motion.li>
	);
}

/**
 * Recruiters writing first, by LinkedIn InMail or email (Rulings 37–45): one card per recruiter per
 * thread. Add makes a job and the recruiter's contact; nothing is made until they choose. Below:
 * Look back, and what the AI turned down.
 */
export function OutreachList() {
	const [data, setData] = useState<OutreachResponse | null>(null);
	const [jobs, setJobs] = useState<JobListItem[]>([]);
	const [added, setAdded] = useState<Added[]>([]);
	const [failed, setFailed] = useState(false);
	// Dates go in the DOL time zone, like the rest of the app; the browser's until it first loads.
	const [timeZone, setTimeZone] = useState(knownTimeZone);
	// Cards leave at once and come back if the server says no; what lands here flashes once.
	const { leaving, fold, unfold, gone: foldGone, still } = useFold<number>();
	const { pulsing, pulse } = usePulses<number>();

	const load = useCallback(() => {
		api.get<OutreachResponse>('/api/mail/outreach').then(
			(r) => {
				setData(r);
				setFailed(false);
			},
			() => setFailed(true),
		);
	}, []);
	const loadJobs = useCallback(() => {
		api.get<{ jobs: JobListItem[] }>('/api/jobs').then(
			(r) => setJobs(r.jobs.filter((j) => !j.status.isEnd)),
			() => {},
		);
	}, []);
	const { progress, refresh } = useMailProgress(load);

	useEffect(() => {
		load();
		loadJobs();
		getSettings().then(
			(s) => setTimeZone(s.dol.timeZone),
			() => {},
		);
	}, [load, loadJobs]);

	if (!data)
		return failed ? (
			// Quiet, like the wrap-up list: most days there is nothing waiting here.
			<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-body">
				Couldn't load recruiter messages.
				<Button type="button" variant="link" className={retryBtn} onClick={load}>
					Try again
				</Button>
			</p>
		) : (
			<Loading />
		);
	const { messages, rejected, lookback, waiting } = data;
	const running = lookback.running || (progress?.running === true && progress.kind === 'check');
	// Once its fold has played the card goes and the list is read again; the jobs only after an Add
	// or Attach, which change one (Add makes a job that is then pickable). Dismiss and a 409 leave
	// the jobs alone.
	const gone = (id: number, jobsChanged = false, then?: () => void) =>
		foldGone(id, () => {
			setData((d) => (d ? { ...d, messages: d.messages.filter((x) => x.id !== id) } : d));
			then?.();
			load();
			if (jobsChanged) loadJobs();
		});
	// The "Added … Open job" line takes the card's place and flashes.
	const wasAdded = (done: Added) =>
		gone(done.id, true, () => {
			setAdded((a) => [...a, done]);
			pulse(done.id);
		});
	// Moved back from Not outreach: it shows with the outreach at once, flashing, then the list is read again.
	const moved = (m: OutreachItem) =>
		foldGone(m.id, () => {
			setData((d) =>
				d
					? {
							...d,
							rejected: d.rejected.filter((x) => x.id !== m.id),
							messages: d.messages.some((x) => x.id === m.id) ? d.messages : [...d.messages, m],
						}
					: d,
			);
			pulse(m.id);
			load();
		});
	// The count drops as a card folds away, not when the server answers.
	const n = messages.filter((m) => !leaving.has(m.id)).length;
	return (
		<SectionCard
			title="New outreach"
			info="Recruiters who wrote to you first, on LinkedIn or by email. Add one as a job, attach it to a job you already have, or dismiss it. Nothing is created until you choose."
			meta={n === 0 ? 'none to decide' : `${n} ${n === 1 ? 'conversation' : 'conversations'}`}
		>
			<MailProgressLine progress={progress} />
			{waiting > 0 && (
				<p
					role="status"
					className="border-border border-b px-g21 py-g13 text-muted-foreground text-body"
				>
					{`${waiting} more recruiter ${waiting === 1 ? 'message waits' : 'messages wait'} for the AI to read ${waiting === 1 ? 'it' : 'them'} (Needs Ollama when it is down). They show here once read.`}
				</p>
			)}
			{messages.length > 0 || added.length > 0 ? (
				<ul className="divide-y divide-border">
					{added.map((a) => (
						<li
							key={a.id}
							data-pulse={pulsing(a.id) ? 'ok' : undefined}
							className={cn('px-g21 py-g13 text-body', pulsing(a.id) && pulseClass)}
						>
							{`Added ${a.title} at ${a.company} to your pipeline. `}
							<Link
								className="font-medium underline underline-offset-2"
								to={`/pipeline?job=${a.jobId}`}
							>
								Open job
							</Link>
						</li>
					))}
					{messages.map((m) => (
						<OutreachRow
							key={m.id}
							m={m}
							timeZone={timeZone}
							jobs={jobs}
							out={leaving.has(m.id)}
							still={still}
							pulse={pulsing(m.id)}
							onFold={fold}
							onUnfold={unfold}
							onGone={gone}
							onAdded={wasAdded}
						/>
					))}
				</ul>
			) : (
				<p className="px-g21 py-g13 text-muted-foreground text-body">
					No recruiter messages waiting. New ones show here after each mail check.
				</p>
			)}
			<div className="border-border border-t">
				<LookBack
					lookback={lookback}
					timeZone={timeZone}
					running={running}
					onStarted={() => void refresh()}
				/>
			</div>
			{rejected.length > 0 && (
				<details className="border-border border-t">
					<summary className="cursor-pointer px-g21 py-g13 text-muted-foreground text-body">
						{`Not outreach (${rejected.length}): messages the AI turned down`}
					</summary>
					<ul className="divide-y divide-border">
						{rejected.map((m) => (
							<RejectedRow key={m.id} m={m} timeZone={timeZone} onMoved={moved} />
						))}
					</ul>
				</details>
			)}
		</SectionCard>
	);
}
