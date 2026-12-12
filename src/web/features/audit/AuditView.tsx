import { cn } from 'cn';
import {
	AlertTriangleIcon,
	CalendarIcon,
	CheckIcon,
	ChevronRightIcon,
	LoaderCircleIcon,
	MailIcon,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { monthDay } from '@/components/form';
import { LoadError } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import type { AuditCandidate, AuditKind, AuditScanStatus, AuditWeek } from '../../../shared/audit';
import { AUDIT_KIND_LABELS, SAME_EMPLOYER_WARNING } from '../../../shared/audit-values';
import { MethodSelect } from '../dol/MethodSelect';

export const POLL_MS = 2_000;
const btn = 'h-11 md:h-9';

/** "Oct 12 – 18", or "Aug 31 – Sep 6" across a month. */
function range(start: string, end: string): string {
	return start.slice(0, 7) === end.slice(0, 7)
		? `${monthDay(start)} – ${Number(end.slice(8))}`
		: `${monthDay(start)} – ${monthDay(end)}`;
}

const KIND_ICON: Record<AuditKind, typeof MailIcon> = {
	sent: MailIcon,
	confirmation: CheckIcon,
	interview: CalendarIcon,
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (iso: string) => DAY_NAMES[new Date(`${iso}T12:00:00Z`).getUTCDay()] ?? '';
/** "Monday–Sunday": the weeks follow the DOL setting for the first day of the week. */
const weekSpan = (w: AuditWeek | undefined) =>
	w ? `${dayName(w.start)}–${dayName(w.end)}` : 'Monday–Sunday';

function Candidate({
	c,
	onGone,
	onError,
}: {
	c: AuditCandidate;
	onGone: (id: number) => void;
	onError: (msg: string) => void;
}) {
	const id = useId();
	const [busy, setBusy] = useState(false);
	const [form, setForm] = useState({
		employer: c.employer,
		position: c.position,
		method: c.method,
		contactInfo: c.contactInfo,
		createJob: true,
		date: c.date,
	});
	const Icon = KIND_ICON[c.kind];
	const role = c.kind === 'interview' ? 'Interviewing' : 'Applied';

	async function act(path: string, body: unknown, failed: string) {
		setBusy(true);
		onError('');
		try {
			await api.send('POST', path, body);
			onGone(c.id);
		} catch {
			setBusy(false);
			onError(failed);
		}
	}

	const add = () =>
		act(
			`/api/audit/candidates/${c.id}/add`,
			c.knownCompany
				? { date: form.date }
				: {
						date: form.date,
						employer: form.employer.trim(),
						position: form.position.trim(),
						method: form.method,
						contactInfo: form.contactInfo.trim(),
						createJob: form.createJob,
					},
			"Couldn't add it to the log. Try again.",
		);
	const field = (
		name: 'employer' | 'position' | 'contactInfo' | 'date',
		label: string,
		type = 'text',
		max?: string,
	) => (
		<div className="grid gap-g5">
			<Label htmlFor={`${id}-${name}`}>{label}</Label>
			<Input
				id={`${id}-${name}`}
				type={type}
				max={max}
				className={btn}
				value={form[name]}
				disabled={busy}
				onChange={(e) => setForm({ ...form, [name]: e.target.value })}
			/>
		</div>
	);
	const canAdd =
		/^\d{4}-\d{2}-\d{2}$/.test(form.date) &&
		(c.knownCompany ||
			(form.employer.trim() !== '' &&
				form.method !== '' &&
				(!form.createJob || form.position.trim() !== '')));

	return (
		<article
			aria-label={`${c.employer || 'Unknown employer'}, ${monthDay(c.date)}`}
			className="grid gap-g8 rounded-xl border border-border bg-card p-g13"
		>
			<div className="flex flex-wrap items-center gap-g8">
				<Badge variant="secondary">
					<Icon aria-hidden />
					{AUDIT_KIND_LABELS[c.kind]}
				</Badge>
				<span className="text-muted-foreground text-small">{monthDay(c.date)}</span>
				{!c.knownCompany && <Badge variant="outline">New employer</Badge>}
			</div>
			<div className="min-w-0">
				<span className="font-semibold">{c.employer || 'Unknown employer'}</span>
				{c.position && <span className="text-muted-foreground text-body"> · {c.position}</span>}
			</div>
			<div className="flex min-w-0 items-center gap-g5 text-muted-foreground text-body">
				<MailIcon className="size-4 shrink-0" aria-hidden />
				<span className="truncate">{`"${c.subject || '(no subject)'}"`}</span>
			</div>
			{c.sameEmployerThisWeek && (
				<div className="flex items-center gap-g8 rounded-lg border border-warn/50 bg-warn/5 p-g8 text-body">
					<AlertTriangleIcon className="size-4 shrink-0 text-warn" aria-hidden />
					<b>{SAME_EMPLOYER_WARNING}</b>
				</div>
			)}
			{/* The date to log: they check it, the AI's interview date included. */}
			<div className="md:max-w-48">{field('date', 'Date', 'date', c.maxDate)}</div>
			{!c.knownCompany && (
				<>
					<p className="rounded-lg border border-border bg-background p-g8 text-body">
						{c.employer
							? `${c.employer} isn't in LandfallHQ yet. Check what the email says, then add it.`
							: "The email doesn't name the employer. Check it, then add it."}
					</p>
					<div className="grid gap-g8 md:grid-cols-2">
						{field('employer', 'Company')}
						{field('position', 'Position')}
						<div className="grid gap-g5">
							<Label htmlFor={`${id}-method`}>Method</Label>
							<MethodSelect
								id={`${id}-method`}
								value={form.method}
								disabled={busy}
								onChange={(method) => setForm({ ...form, method })}
							/>
						</div>
						{field('contactInfo', 'Contact info')}
						<label className="flex min-h-11 items-center gap-g8 text-body md:col-span-2 md:min-h-8">
							<input
								type="checkbox"
								className="size-4 accent-primary"
								checked={form.createJob}
								disabled={busy}
								onChange={(e) => setForm({ ...form, createJob: e.target.checked })}
							/>
							{`Create company and job (status ${role})`}
						</label>
					</div>
				</>
			)}
			<div className="grid grid-cols-2 gap-g8 md:flex">
				<Button type="button" className={btn} disabled={busy || !canAdd} onClick={() => void add()}>
					Add to log
				</Button>
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={busy}
					onClick={() =>
						void act(`/api/audit/candidates/${c.id}/dismiss`, undefined, "Couldn't dismiss it.")
					}
				>
					Not an activity
				</Button>
			</div>
		</article>
	);
}

function WeekRow({
	w,
	first,
	open,
	onToggle,
	onChanged,
	onError,
}: {
	w: AuditWeek;
	first: boolean;
	open: boolean;
	onToggle: () => void;
	onChanged: () => void;
	onError: (msg: string) => void;
}) {
	const bodyId = useId();
	const [gone, setGone] = useState<Set<number>>(new Set());
	const [busy, setBusy] = useState(false);
	const candidates = w.candidates.filter((c) => !gone.has(c.id));
	// Add all logs known companies only; a new employer needs its own form (spec §9).
	const addable = candidates.filter((c) => c.addable).length;
	const review = candidates.filter((c) => !c.knownCompany).length;
	const { met } = w;

	async function addAll() {
		setBusy(true);
		onError('');
		try {
			await api.send('POST', `/api/audit/weeks/${w.start}/add-all`);
		} catch {
			onError("Couldn't add this week's candidates. Try again.");
		}
		setBusy(false);
		onChanged();
	}

	return (
		<div>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				data-short={w.short}
				onClick={onToggle}
				className={cn(
					'flex min-h-13 w-full items-center gap-g13 px-g21 py-g5 text-left md:min-h-11',
					w.short && 'bg-warn/7',
				)}
			>
				<span className="min-w-0 flex-1 text-body">
					{open ? <b>{range(w.start, w.end)}</b> : range(w.start, w.end)}{' '}
					{w.current ? (
						<span className="text-muted-foreground text-small">· this week</span>
					) : (
						first && <span className="text-muted-foreground text-small">· audit start</span>
					)}
				</span>
				{candidates.length > 0 && <Badge variant="secondary">+{candidates.length} found</Badge>}
				<span
					className={cn(
						'min-w-9 text-right font-bold tabular-nums',
						w.short ? 'text-warn' : met && 'text-ok',
					)}
				>
					{w.count}/{w.required}
				</span>
				{w.sameDay && <span className="text-warn text-small">all on one day</span>}
				<ChevronRightIcon
					className={cn('size-4 text-muted-foreground', open && 'rotate-90')}
					aria-hidden
				/>
			</button>
			{open && (
				<div id={bodyId} className="grid gap-g13 bg-warn/4 px-g21 pt-g5 pb-g21">
					<div className="flex flex-wrap items-center justify-between gap-g8">
						<p className="mt-g8 font-semibold text-muted-foreground text-small uppercase tracking-wide">
							Logged · {w.logged.length}
						</p>
						{addable > 0 && (
							<Button
								type="button"
								variant="outline"
								className={btn}
								disabled={busy}
								onClick={() => void addAll()}
							>
								{`Add all ${addable} to this week`}
							</Button>
						)}
					</div>
					{w.logged.map((r) => (
						<div
							key={r.id}
							className="flex flex-wrap items-center gap-g8 rounded-lg border border-border bg-card px-g8 py-g8 text-body"
						>
							<CheckIcon className="size-4 text-ok" aria-hidden />
							<b>{monthDay(r.date)}</b>
							<span>{[r.employer, r.position].filter(Boolean).join(' · ') || r.activity}</span>
							{r.method && <Badge variant="outline">{r.method}</Badge>}
						</div>
					))}
					{candidates.length > 0 && (
						<>
							<p className="mt-g8 font-semibold text-muted-foreground text-small uppercase tracking-wide">
								Found in Gmail · {candidates.length}
							</p>
							{review > 0 && (
								<p className="text-muted-foreground text-body">
									{review === 1
										? '1 needs a closer look: its employer is new, so add it from its card.'
										: `${review} need a closer look: their employers are new, so add them from their cards.`}
								</p>
							)}
							{candidates.map((c) => (
								<Candidate
									key={c.id}
									c={c}
									onError={onError}
									onGone={(id) => {
										setGone((g) => new Set(g).add(id));
										onChanged();
									}}
								/>
							))}
						</>
					)}
				</div>
			)}
		</div>
	);
}

/** The DOL page's Audit view (spec §9): weeks since the audit start, with Gmail candidates. */
export function AuditView() {
	const [weeks, setWeeks] = useState<AuditWeek[] | null>(null);
	const [scan, setScan] = useState<AuditScanStatus | null>(null);
	const [openWeek, setOpenWeek] = useState<string | null>(null);
	const [error, setError] = useState('');
	const [loadError, setLoadError] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const alive = useRef(true);
	const found = useRef<number | null>(null);

	const loadWeeks = useCallback(async () => {
		try {
			const w = await api.get<AuditWeek[]>('/api/audit/weeks');
			if (!alive.current) return;
			setWeeks(w);
			setLoadError(false);
			// The first week with candidates opens, until they pick one.
			setOpenWeek((o) => o ?? w.find((x) => x.candidates.length > 0)?.start ?? null);
		} catch {
			if (alive.current) setLoadError(true);
		}
	}, []);

	const poll = useCallback(async () => {
		clearTimeout(timer.current);
		let s: AuditScanStatus;
		try {
			s = await api.get<AuditScanStatus>('/api/audit/scan');
		} catch {
			// One failed read mid-scan doesn't end the polling.
			if (alive.current && found.current !== null)
				timer.current = setTimeout(() => void poll(), POLL_MS);
			return;
		}
		if (!alive.current) return;
		setScan(s);
		// Weeks fill in as candidates are found.
		if (found.current !== null && s.found !== found.current) void loadWeeks();
		const wasRunning = found.current !== null;
		found.current = s.running ? s.found : null;
		if (s.running) timer.current = setTimeout(() => void poll(), POLL_MS);
		else if (wasRunning) void loadWeeks();
	}, [loadWeeks]);

	useEffect(() => {
		alive.current = true;
		void loadWeeks();
		void poll();
		return () => {
			alive.current = false;
			clearTimeout(timer.current);
		};
	}, [loadWeeks, poll]);

	async function rescan() {
		setError('');
		try {
			await api.send('POST', '/api/audit/scan', {});
		} catch {
			setError("Couldn't start the scan. Try again.");
		}
		void poll();
	}

	const running = scan?.running === true;
	const short = weeks?.filter((w) => w.short).length ?? 0;
	const required = weeks?.[0]?.required ?? 3;
	const started = scan !== null && (scan.running || scan.scanned > 0);

	return (
		<div className="grid gap-g21">
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
			<SectionCard
				title="Gmail scan"
				meta={scan?.start ? `since ${monthDay(scan.start)}` : undefined}
				actions={
					<Button
						type="button"
						variant="outline"
						className={btn}
						disabled={running}
						onClick={() => void rescan()}
					>
						{started ? 'Rescan' : 'Scan Gmail'}
					</Button>
				}
			>
				<div className="grid gap-g8 px-g21 py-g13 text-body">
					{running && scan ? (
						<>
							<div
								role="progressbar"
								aria-label="Gmail scan"
								aria-valuenow={scan.scanned}
								aria-valuemin={0}
								aria-valuemax={Math.max(scan.total, scan.scanned)}
								className="h-2 overflow-hidden rounded-full bg-border"
							>
								<span
									className="block h-full rounded-full bg-primary"
									style={{
										width: `${scan.total ? Math.min(100, (scan.scanned / scan.total) * 100) : 0}%`,
									}}
								/>
							</div>
							<div className="flex items-center gap-g8">
								<LoaderCircleIcon
									className="size-4 shrink-0 animate-spin text-primary"
									aria-hidden
								/>
								<span>
									{`Scanned ${scan.scanned} of ${scan.total} · ${scan.skipped} skipped · ${scan.read} read by AI · ${scan.found} found`}
								</span>
							</div>
							<p className="text-muted-foreground text-small">
								{scan.current ? `Reading: ${scan.current}. ` : ''}Weeks fill in as candidates are
								found.
							</p>
						</>
					) : started && scan ? (
						<p className="text-muted-foreground">
							{`Scanned ${scan.scanned} of ${scan.total} · ${scan.skipped} skipped · ${scan.read} read by AI · ${scan.found} found`}
						</p>
					) : (
						<p className="text-muted-foreground">
							Reads your sent mail and hiring-system mail since the start of your search, to find
							activities you haven't logged. Nothing is logged until you add it.
						</p>
					)}
				</div>
			</SectionCard>

			{loadError && <LoadError what="the audit" onRetry={() => void loadWeeks()} />}
			{weeks && (
				<SectionCard
					title="Weeks"
					info={`${weekSpan(weeks[0])} weeks from the start of your search. A week is short when it has fewer logged activities than required. The current week isn't short until it ends.`}
					meta={`${required} required a week · ${short} short`}
				>
					{weeks.map((w, i) => (
						<WeekRow
							key={w.start}
							w={w}
							first={i === 0}
							open={openWeek === w.start}
							onToggle={() => setOpenWeek((o) => (o === w.start ? '' : w.start))}
							onChanged={() => void loadWeeks()}
							onError={setError}
						/>
					))}
				</SectionCard>
			)}
		</div>
	);
}
