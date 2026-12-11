import { cn } from 'cn';
import { ClipboardPasteIcon, FileTextIcon, Trash2Icon, WandSparklesIcon } from 'lucide-react';
import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { CompanyLogo } from '@/components/CompanyLogo';
import { Field, selectCls } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { SaveNote, type SaveState } from '@/components/save-note';
import { SectionCard } from '@/components/section-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { getGoogleStatus } from '@/lib/shared-read';
import { useSplit } from '@/lib/use-split';
import type {
	CompanyDetail,
	InterviewRow,
	JobDetail,
	JobInterviews,
	JobPatch,
	StatusRow,
} from '../../../shared/api';
import type { CanAttachResume } from '../../../shared/drafts';
import { NO_RESUME_REASON } from '../../../shared/drafts-values';
import type { ProposalItem } from '../../../shared/mail';
import { CompanyCard } from '../companies/CompanyCard';
import { InteractionForm } from '../contacts/InteractionForm';
import { TaskList } from '../contacts/TaskList';
import { FromEmailCard } from '../mail/FromEmailCard';
import { AddOfferDialog } from '../offers/AddOfferDialog';
import { PasteThreadDialog } from '../threads/ThreadFlow';
import { Activity } from './ActivityTab';
import { ApplicationCard } from './ApplicationCard';
import { DeleteJobDialog } from './DeleteJobDialog';
import { FitSummary } from './FitSummary';
import { requirementRows } from './fit';
import { Interviews } from './InterviewsTab';
import { People } from './PeopleTab';
import { takePrefetchedCompany, takePrefetchedJob } from './prefetch';
import { Requirements } from './Requirements';
import { UpdateJobDialog } from './UpdateJobDialog';
import { JOB_MORPH } from './useJobMorph';

// Loaded the first time they open it: most visits to a job never tailor it.
const TailorSheet = lazy(() =>
	import('../tailor/TailorSheet').then((m) => ({ default: m.TailorSheet })),
);

const btn = 'h-11 md:h-9';
const NO_RESUME: CanAttachResume = { ok: false, reason: NO_RESUME_REASON };
// 'overview' is the Job tab (the name older links use). Summary is the stacked page's own: split,
// what it holds is the right-hand column.
const TABS = ['summary', 'overview', 'people', 'activity', 'interviews', 'tasks'] as const;
type Tab = (typeof TABS)[number];

/**
 * One job as a page in place of the Pipeline list: its Job, People, Activity, Interviews and
 * Tasks tabs, beside what to do next (status, fit, notes, tailoring). Stacked, what to do next is
 * a Summary tab of its own, first, and each tab's sections open and close. `onClose` goes back to
 * the list; `onChanged` lets the list refresh.
 */
export function JobPanel({
	jobId,
	timeZone,
	statuses = [],
	status,
	onClose,
	onChanged,
	onReady,
}: {
	jobId: number;
	timeZone: string;
	statuses?: StatusRow[];
	/** The job's status control. The page makes it: a move can open its dialogs and moments. */
	status?: ReactNode;
	onClose: () => void;
	onChanged: () => void;
	/** The job has loaded and drawn (or failed to load): what opened it can show it now. */
	onReady?: (jobId: number) => void;
}) {
	const titleId = useId();
	const [job, setJob] = useState<JobDetail | null>(null);
	// The job's company, read with the job so its card is in place when the page first draws.
	const [company, setCompany] = useState<CompanyDetail | null>(null);
	// The job whose company has been read: later reloads leave the card to keep its own.
	const companyFor = useRef<number | null>(null);
	const [interviews, setInterviews] = useState<InterviewRow[]>([]);
	const [canAttachResume, setCanAttachResume] = useState<CanAttachResume>(NO_RESUME);
	// An email card is playing the offer moment, whose follow-up has its own Add offer details.
	const [offerPlaying, setOfferPlaying] = useState(false);
	// Bumped on every reload, so the email cards are read again with the job.
	const [mailRead, setMailRead] = useState(0);
	// What the app did for this job's emails (applied on its own or confirmed), for Activity.
	const [recent, setRecent] = useState<ProposalItem[]>([]);
	const [error, setError] = useState(false);
	const [pasting, setPasting] = useState(false);
	const [updating, setUpdating] = useState(false);
	// Bumped once an update from text or PDF is saved and the job reloaded: the Overview form's
	// fields start from the job only when they mount, so a new key shows the saved values.
	const [updated, setUpdated] = useState(0);
	// What the paste box handed over for this opening of the update dialog.
	const [updateInitial, setUpdateInitial] = useState<{ text?: string; url?: string }>();
	const [deleting, setDeleting] = useState(false);
	// The open tab and the tailoring review live in the URL (?tab=, ?tailor=1), so a reload of the
	// home-screen app comes back to them. The page clears both when the panel closes.
	const [params, setParams] = useSearchParams();
	const location = useLocation();
	// Keeps the entry's state (Pipeline marks a job it opened from the list), so ← Pipeline still
	// steps back to the list after a tab change.
	const setParam = (key: string, value: string | null) =>
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				if (value === null) next.delete(key);
				else next.set(key, value);
				return next;
			},
			{ replace: true, state: location.state },
		);
	// The paste box links here with ?update=1 and its input in router state; take it once, then drop
	// both so a reload or Back doesn't read it again. ?update=1 alone does nothing.
	const navigate = useNavigate();
	useEffect(() => {
		if (params.get('update') !== '1') return;
		const handed = (location.state as { update?: { text?: string; url?: string } } | null)?.update;
		if (handed && (handed.text || handed.url)) {
			setUpdateInitial(handed);
			setUpdating(true);
		}
		const next = new URLSearchParams(params);
		next.delete('update');
		navigate(
			{ pathname: location.pathname, search: next.toString() },
			{ replace: true, state: null },
		);
	}, [params, location.pathname, location.state, navigate]);
	const tailoring = params.get('tailor') === '1';
	const setTailoring = (open: boolean) => setParam('tailor', open ? '1' : null);
	// Mounted from its first open on, so closing it still animates out.
	const [tailorSeen, setTailorSeen] = useState(tailoring);
	if (tailoring && !tailorSeen) setTailorSeen(true);
	const split = useSplit();
	// Opens on Summary when stacked, on the job when split (where Summary is the right-hand column).
	const home: Tab = split ? 'overview' : 'summary';
	const asked = TABS.find((t) => t === params.get('tab'));
	const tab = asked === 'summary' && split ? 'overview' : (asked ?? home);
	// Tabs stay mounted once seen, so typing in one survives a switch to another.
	const [seen, setSeen] = useState(() => new Set([tab]));
	if (!seen.has(tab)) setSeen(new Set(seen).add(tab));
	const pick = (t: Tab) => {
		setSeen((s) => new Set(s).add(t));
		setParam('tab', t === home ? null : t);
	};
	// (Hidden, not just out of sight: screen readers skip them too.)
	const keep = (t: Tab) => ({
		forceMount: seen.has(t) ? (true as const) : undefined,
		hidden: t !== tab,
		className: 'data-[state=inactive]:hidden',
	});
	// Once per panel: the round badges say nothing about Calendar until Google is connected.
	const [googleConnected, setGoogleConnected] = useState(false);
	useEffect(() => {
		getGoogleStatus().then(
			(s) => setGoogleConnected(s.connected === true && !s.needsReconnect),
			() => {},
		);
	}, []);

	// The job replaces the list, so it starts at the top of the page, like any page.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per job opened
	useEffect(() => {
		window.scrollTo?.(0, 0);
	}, [jobId]);

	// A save that finishes after the panel moved to another job must not load the old one over it.
	const current = useRef(jobId);
	current.current = jobId;

	const load = useCallback(async () => {
		// All asked for at once; the job draws as soon as it's here, and its rounds and email items
		// fill in after. The job may already be on its way from the row's pointerdown.
		const reading = takePrefetchedJob(jobId) ?? api.get<JobDetail>(`/api/jobs/${jobId}`);
		// Its company, if the row's press started reading it: claimed now, while still fresh.
		const earlyCompany = takePrefetchedCompany(jobId);
		earlyCompany?.catch(() => {});
		const extras = Promise.all([
			api.get<JobInterviews>(`/api/jobs/${jobId}/interviews`),
			// Mail items are extra: the job still opens if they can't be read.
			Promise.all(
				(['applied', 'confirmed'] as const).map((state) =>
					api
						.get<{ proposals: ProposalItem[] }>(`/api/proposals?state=${state}&jobId=${jobId}`)
						.then((r) => r.proposals ?? [])
						.catch(() => []),
				),
			).then((lists) => lists.flat()),
		]);
		// Awaited only after the job: a failure before then is still caught below.
		extras.catch(() => {});
		try {
			const detail = await reading;
			if (current.current !== jobId) return;
			// The first draw waits for the company too, so its card is complete when the page first
			// draws. If it can't be read, the job still opens and the card reads it (and reports any
			// failure) itself.
			if (companyFor.current !== jobId) {
				const early = await earlyCompany?.catch(() => null);
				const co =
					early?.id === detail.companyId
						? early
						: await api.get<CompanyDetail>(`/api/companies/${detail.companyId}`).catch(() => null);
				if (current.current !== jobId) return;
				companyFor.current = jobId;
				setCompany(co);
			}
			setJob(detail);
			setError(false);
			const [rounds, doneMail] = await extras;
			if (current.current !== jobId) return;
			setInterviews(rounds.interviews);
			setCanAttachResume(rounds.canAttachResume ?? NO_RESUME);
			setRecent(doneMail);
			setMailRead((n) => n + 1);
			setError(false);
		} catch {
			setError(true);
		}
	}, [jobId]);

	useEffect(() => {
		void load();
	}, [load]);

	// Runs after the loaded job (or the error) is in the page, so a morph captures the real page.
	const loaded = error || job?.id === jobId;
	const readyRef = useRef(onReady);
	readyRef.current = onReady;
	useEffect(() => {
		if (loaded) readyRef.current?.(jobId);
	}, [loaded, jobId]);

	// Check on open: what you sent from Gmail lately, then the job again if that changed anything.
	useEffect(() => {
		api.send<{ changed?: number }>('POST', '/api/mail/sync-sent').then(
			(r) => {
				if (r?.changed) void load();
			},
			() => {},
		);
	}, [load]);

	const changed = useCallback(async () => {
		await load();
		onChanged();
	}, [load, onChanged]);

	const place = job ? [job.company.name, job.location, job.workMode].filter(Boolean) : [];
	// Stacked, each section opens and closes from its heading; split, they stay as they are.
	const fold = (defaultOpen: boolean, hint?: string) => (split ? undefined : { defaultOpen, hint });
	const statusControl =
		status ??
		(job && (
			<Badge variant="outline" className="w-fit">
				{job.status.label}
			</Badge>
		));

	const reqs = job
		? requirementRows({ mustHaves: job.mustHaves, niceToHaves: job.niceToHaves }, job.fitBreakdown)
		: [];
	const count = (r: 'missing' | 'partial' | 'met') =>
		reqs.filter((x) => x.scored?.result === r).length;
	const reqHint = job?.fitBreakdown
		? `${count('missing')} missing · ${count('partial')} partly · ${count('met')} met`
		: undefined;
	// You and this application: the right-hand column when split, the Summary tab when stacked.
	const yours = job && (
		<>
			<FitSummary
				key={job.id}
				job={job}
				onScored={changed}
				fold={fold(true)}
				onShowAll={
					split
						? undefined
						: () => {
								pick('overview');
								requestAnimationFrame(() =>
									document.getElementById(`jp-reqs-${job.id}`)?.scrollIntoView?.(),
								);
							}
				}
			/>
			{job.application && <ApplicationCard application={job.application} />}
			{/* The offer moment's follow-up has its own Add offer details meanwhile. */}
			{!offerPlaying && <OfferLine job={job} onSaved={changed} />}
			<SectionCard title="Notes & prep" fold={fold(true)}>
				<NotesForm key={job.id} job={job} onSaved={changed} />
			</SectionCard>
			<SectionCard
				title="Tailor"
				fold={fold(false, 'Resume, cover letter and screening answers for this job')}
			>
				<div className="grid gap-g13 px-g21 py-g13">
					<p className="text-muted-foreground">
						A resume, cover letter and screening answers for this job, each checked against your
						profile.
					</p>
					<Button
						type="button"
						variant="outline"
						className={`${btn} w-fit`}
						onClick={() => setTailoring(true)}
					>
						<WandSparklesIcon aria-hidden /> Tailor
					</Button>
				</div>
			</SectionCard>
			{/* Both take what a recruiter sent: one updates the job, the other logs the conversation.
			    Logging a call by hand is the Activity tab's own form. Stacked, Delete joins them. */}
			<SectionCard
				title={split ? 'From a message' : 'More'}
				fold={fold(false, 'Update from text or PDF, paste a thread, delete')}
			>
				<div className="flex flex-wrap gap-g8 px-g21 py-g13">
					<Button type="button" variant="outline" className={btn} onClick={() => setUpdating(true)}>
						<FileTextIcon aria-hidden /> Update from text or PDF
					</Button>
					<Button type="button" variant="outline" className={btn} onClick={() => setPasting(true)}>
						<ClipboardPasteIcon aria-hidden /> Paste a thread
					</Button>
					{!split && <DeleteButton onClick={() => setDeleting(true)} />}
				</div>
			</SectionCard>
			{split && <DeleteButton onClick={() => setDeleting(true)} />}
		</>
	);

	return (
		// Shares its name with the job's Pipeline row, which grows into it (useJobMorph).
		<article
			aria-labelledby={titleId}
			style={{ viewTransitionName: JOB_MORPH }}
			className="grid grid-cols-[minmax(0,1fr)] gap-g34"
		>
			<header className="grid gap-g8">
				<button
					type="button"
					onClick={onClose}
					className="flex min-h-11 w-fit items-center text-small text-primary hover:underline md:min-h-0"
				>
					← Pipeline
				</button>
				{job && (
					<p className="flex items-center gap-g13 text-muted-foreground">
						<CompanyLogo name={job.company.name} logoUrl={job.company.logoUrl} />
						{place.join(' · ')}
					</p>
				)}
				{/* Takes focus when the job opens from its row. */}
				<h1
					id={titleId}
					tabIndex={-1}
					className="text-heading font-semibold [overflow-wrap:anywhere] focus:outline-none"
				>
					{job?.title ?? 'Job'}
				</h1>
				{/* Stacked, the status, pay and where to apply stay above the tabs, on every tab. */}
				{job && !split && (
					<div className="flex flex-wrap items-center gap-x-g13 gap-y-g5 text-body">
						<section aria-label="Status" className="flex flex-wrap items-center gap-g13">
							{statusControl}
						</section>
						<JobFacts job={job} />
					</div>
				)}
			</header>
			{job && (
				<DeleteJobDialog
					open={deleting}
					jobId={jobId}
					name={`${job.title} at ${job.company.name}`}
					onOpenChange={setDeleting}
					onDeleted={() => {
						setDeleting(false);
						onChanged();
						onClose();
					}}
				/>
			)}
			{tailorSeen && (
				<Suspense fallback={null}>
					<TailorSheet
						jobId={jobId}
						open={tailoring}
						onClose={() => setTailoring(false)}
						job={job ?? undefined}
						timeZone={timeZone}
						onApplied={() => void changed()}
					/>
				</Suspense>
			)}
			{job && (
				<UpdateJobDialog
					job={{ id: job.id, title: job.title }}
					open={updating}
					onOpenChange={(o) => {
						setUpdating(o);
						if (!o) setUpdateInitial(undefined);
					}}
					initial={updateInitial}
					onSaved={() => void changed().then(() => setUpdated((n) => n + 1))}
				/>
			)}
			<PasteThreadDialog
				open={pasting}
				jobId={jobId}
				onOpenChange={setPasting}
				onDone={() => void changed()}
			/>
			{error ? <LoadError what="this job" onRetry={() => void load()} /> : !job && <Loading />}
			{job && (
				// The golden split from 1280px: the job on the 61.8% side; you and your application on
				// the 38.2% side (fit, status, notes, what to do next). Narrower, the two stack.
				<div className="grid grid-cols-[minmax(0,1fr)] items-start gap-g34 xl:grid-cols-[minmax(0,1.618fr)_minmax(0,1fr)]">
					{/* Company replies can carry several proposals each: they go above the tabs, wide. */}
					<div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-g21">
						<FromEmailCard
							key={jobId}
							jobId={jobId}
							timeZone={timeZone}
							refresh={mailRead}
							onChanged={() => void changed()}
							onSettling={(playing) => {
								setOfferPlaying(playing);
								void changed();
							}}
						/>
						<Tabs value={tab} onValueChange={(t) => pick(t as Tab)} className="min-w-0">
							<TabsList>
								{!split && <TabsTrigger value="summary">Summary</TabsTrigger>}
								<TabsTrigger value="overview">Job</TabsTrigger>
								<TabsTrigger value="people">People</TabsTrigger>
								<TabsTrigger value="activity">Activity</TabsTrigger>
								<TabsTrigger value="interviews">Interviews</TabsTrigger>
								<TabsTrigger value="tasks">Tasks</TabsTrigger>
							</TabsList>
							{!split && (
								<TabsContent value="summary" {...keep('summary')}>
									<div className="grid grid-cols-[minmax(0,1fr)] gap-g21 pt-g13">{yours}</div>
								</TabsContent>
							)}
							<TabsContent value="overview" {...keep('overview')}>
								{/* The job itself: its details, what it asks for, and the company. */}
								{split ? (
									<div className="grid gap-g34 pt-g13">
										<JobDetails key={job.id} job={job} revision={updated} onSaved={changed} />
										<Requirements key={`req-${job.id}`} job={job} onSaved={changed} />
										<CompanyCard
											key={job.company.id}
											companyId={job.company.id}
											initial={company?.id === job.company.id ? company : undefined}
											onChanged={() => void changed()}
										/>
									</div>
								) : (
									<div className="grid grid-cols-[minmax(0,1fr)] gap-g21 pt-g13">
										<SectionCard title="About the role" fold={fold(true)}>
											<div className="px-g21 py-g13">
												<JobDetails
													key={job.id}
													job={job}
													revision={updated}
													onSaved={changed}
													facts={false}
												/>
											</div>
										</SectionCard>
										<SectionCard
											id={`jp-reqs-${job.id}`}
											title={`Requirements · ${reqs.length}`}
											fold={fold(true, reqHint)}
										>
											<div className="px-g21 py-g13">
												<Requirements key={`req-${job.id}`} job={job} onSaved={changed} bare />
											</div>
										</SectionCard>
										<SectionCard
											title={job.company.name}
											fold={fold(false, 'Website, size, industry and document color')}
										>
											<div className="px-g21 py-g13">
												<CompanyCard
													key={job.company.id}
													companyId={job.company.id}
													initial={company?.id === job.company.id ? company : undefined}
													onChanged={() => void changed()}
													bare
												/>
											</div>
										</SectionCard>
									</div>
								)}
							</TabsContent>
							<TabsContent value="people" {...keep('people')}>
								<People job={job} onChange={changed} />
							</TabsContent>
							<TabsContent
								value="activity"
								{...keep('activity')}
								className="grid gap-g21 data-[state=inactive]:hidden"
							>
								<InteractionForm
									jobId={job.id}
									pick={{
										field: 'contactId',
										label: 'With',
										none: 'No one recorded',
										options: job.contacts.map((c) => ({ id: c.id, name: c.name })),
									}}
									timeZone={timeZone}
									onLogged={changed}
								/>
								<Activity
									job={job}
									statuses={statuses}
									timeZone={timeZone}
									recent={recent}
									interviews={interviews}
									onUndone={() => void changed()}
									onDeleted={() => void changed()}
								/>
							</TabsContent>
							<TabsContent value="interviews" {...keep('interviews')}>
								<Interviews
									jobId={job.id}
									linkedIds={job.contacts.map((c) => c.id)}
									company={job.company.name}
									rounds={interviews}
									contacts={job.contacts.flatMap((c) =>
										c.email ? [{ id: c.id, name: c.name, email: c.email, role: c.role }] : [],
									)}
									canAttachResume={canAttachResume}
									timeZone={timeZone}
									googleConnected={googleConnected}
									onChange={changed}
								/>
							</TabsContent>
							<TabsContent value="tasks" {...keep('tasks')}>
								<TaskList tasks={job.tasks} jobId={job.id} onChange={changed} />
							</TabsContent>
						</Tabs>
					</div>
					{split && (
						<aside aria-label="Actions" className="grid grid-cols-[minmax(0,1fr)] gap-g21">
							<SectionCard title="Status">
								<div className="flex flex-wrap items-center gap-g13 px-g21 py-g13">
									{statusControl}
								</div>
							</SectionCard>
							{yours}
						</aside>
					)}
				</div>
			)}
		</article>
	);
}

/** Links to the job's offer, or (in the Offer status, with none yet) starts one. */
function DeleteButton({ onClick }: { onClick: () => void }) {
	return (
		<Button
			type="button"
			variant="ghost"
			className={`${btn} w-fit text-destructive`}
			onClick={onClick}
		>
			<Trash2Icon aria-hidden /> Delete job
		</Button>
	);
}

function OfferLine({ job, onSaved }: { job: JobDetail; onSaved: () => Promise<void> }) {
	const [adding, setAdding] = useState(false);
	if (job.offerId !== null)
		return (
			<Link
				to={job.status.isEnd ? '/offers?past=1' : '/offers'}
				className="w-fit text-body underline underline-offset-4"
			>
				Offer details
			</Link>
		);
	if (job.status.role !== 'offer') return null;
	return (
		<>
			<Button
				type="button"
				variant="outline"
				className="h-11 w-fit md:h-9"
				onClick={() => setAdding(true)}
			>
				Add offer details
			</Button>
			{adding && (
				<AddOfferDialog
					job={{ id: job.id, label: `${job.title} at ${job.company.name}` }}
					onClose={() => setAdding(false)}
					onSaved={() => {
						setAdding(false);
						void onSaved();
					}}
				/>
			)}
		</>
	);
}

/** Free-form job notes: saved with the button, or when the field loses focus. */
function NotesForm({ job, onSaved }: { job: JobDetail; onSaved: () => Promise<void> }) {
	const [state, setState] = useState<SaveState>('idle');

	const field = useRef<HTMLTextAreaElement>(null);
	// What the server has. Blur and submit both save, and typing can continue during a save,
	// so the loop below re-reads the field until it matches this.
	const lastSaved = useRef(job.notes ?? '');
	const saving = useRef(false);

	// Follow the server's notes, but never over unsaved typing.
	useEffect(() => {
		const serverNotes = job.notes ?? '';
		const el = field.current;
		if (el && el.value.trim() === lastSaved.current && el.value.trim() !== serverNotes)
			el.value = serverNotes;
		lastSaved.current = serverNotes;
	}, [job.notes]);

	async function save() {
		if (saving.current) return;
		saving.current = true;
		let sent = false;
		try {
			for (;;) {
				// The field is gone when the panel moved to another job: nothing left to send.
				if (!field.current) break;
				const notes = field.current.value.trim();
				if (notes === lastSaved.current) break;
				setState('saving');
				await api.send('PATCH', `/api/jobs/${job.id}`, { notes });
				lastSaved.current = notes;
				sent = true;
			}
			if (sent) {
				await onSaved();
				// Typed during the reload: not saved yet (the next blur sends it), so don't say saved.
				const now = field.current?.value.trim();
				setState(now === undefined || now === lastSaved.current ? 'saved' : 'idle');
			}
		} catch {
			setState('error');
		} finally {
			saving.current = false;
		}
	}

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void save();
			}}
			onChange={() => setState('idle')}
			className="grid gap-g8 px-g21 py-g13"
		>
			{/* The card's heading says Notes; the label names the field for screen readers. */}
			<Label htmlFor="jp-notes" className="sr-only">
				Notes
			</Label>
			<Textarea
				id="jp-notes"
				name="notes"
				rows={5}
				maxLength={10000}
				defaultValue={job.notes ?? ''}
				ref={field}
				onBlur={() => void save()}
			/>
			<div className="flex items-center justify-end gap-g13">
				<SaveNote state={state} saved="Notes saved" failed="Couldn't save the notes." />
				<Button type="submit" variant="outline" className={btn}>
					{state === 'saving' ? 'Saving…' : 'Save notes'}
				</Button>
			</div>
		</form>
	);
}

const WORK_MODE = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' } as const;
const money = (n: number) => `$${n.toLocaleString('en-US')}`;
/** "$215,200–$245,600", "From $150" or null. */
function pay({ salaryMin: min, salaryMax: max }: JobDetail): string | null {
	if (min !== null && max !== null) return min === max ? money(min) : `${money(min)}–${money(max)}`;
	if (min !== null) return `From ${money(min)}`;
	if (max !== null) return `Up to ${money(max)}`;
	return null;
}
const isUrl = (s: string) => /^https?:\/\//i.test(s);
const linkCls = 'inline-flex min-h-11 items-center text-primary underline md:min-h-0';

/** Pay, work mode, where to apply and the post, as items for a row the caller lays out. */
function JobFacts({ job }: { job: JobDetail }) {
	const facts = [pay(job), job.workMode && WORK_MODE[job.workMode]].filter(Boolean) as string[];
	const apply = job.applyTarget?.trim();
	return (
		<>
			{facts.map((f) => (
				<span key={f}>{f}</span>
			))}
			{apply &&
				(isUrl(apply) ? (
					<a href={apply} target="_blank" rel="noopener noreferrer" className={linkCls}>
						Apply ↗
					</a>
				) : apply.includes('@') ? (
					<a href={`mailto:${apply}`} className={linkCls}>
						{`Apply: ${apply}`}
					</a>
				) : (
					<span>{`Apply: ${apply}`}</span>
				))}
			{job.sourceUrl && (
				<a href={job.sourceUrl} target="_blank" rel="noopener noreferrer" className={linkCls}>
					Job post ↗
				</a>
			)}
		</>
	);
}

/**
 * The job at a glance: pay, work mode, where to apply and the post, then the description. The
 * header already says the title, company and place. Edit details opens the form in its place.
 */
function JobDetails({
	job,
	revision,
	onSaved,
	facts = true,
}: {
	job: JobDetail;
	/** False when the page's header shows pay and where to apply already. */
	facts?: boolean;
	/** Changes when the job was updated from elsewhere, so an open form shows the saved values. */
	revision: number;
	onSaved: () => Promise<void>;
}) {
	const [editing, setEditing] = useState(false);
	const [saved, setSaved] = useState(false);
	const [more, setMore] = useState(false);
	const description = job.description?.trim() ?? '';
	// Measured while clamped to 5 lines (and again when the column's width changes): is any of the
	// description hidden? Show more is offered only then.
	const textRef = useRef<HTMLParagraphElement>(null);
	const [clipped, setClipped] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: description and editing change what is measured.
	useLayoutEffect(() => {
		const el = textRef.current;
		if (!el || more) return;
		const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
		measure();
		if (typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, [description, more, editing]);
	if (editing)
		return (
			<OverviewForm
				key={revision}
				job={job}
				onSaved={onSaved}
				onClose={(didSave) => {
					setEditing(false);
					setSaved(didSave);
				}}
			/>
		);
	const edit = (
		<div className="ml-auto flex items-center gap-g8">
			<SaveNote state={saved ? 'saved' : 'idle'} />
			<Button
				type="button"
				variant="outline"
				className={btn}
				onClick={() => {
					setSaved(false);
					setEditing(true);
				}}
			>
				Edit details
			</Button>
		</div>
	);
	const toggle = (clipped || more) && (
		<button
			type="button"
			aria-expanded={more}
			className="min-h-11 w-fit text-body text-primary underline md:min-h-0"
			onClick={() => setMore((m) => !m)}
		>
			{more ? 'Show less' : 'Show more'}
		</button>
	);
	return (
		<section aria-label="Job details" className="grid gap-g13">
			{facts && (
				<div className="flex flex-wrap items-center gap-x-g13 gap-y-g5 text-body">
					<JobFacts job={job} />
					{edit}
				</div>
			)}
			{description ? (
				<div className="grid gap-g5">
					<p
						ref={textRef}
						className={cn(
							'text-body whitespace-pre-line [overflow-wrap:anywhere]',
							!more && 'line-clamp-5',
						)}
					>
						{description}
					</p>
					{/* Without the facts row above, Edit details shares the line under the text with Show more. */}
					{facts ? (
						toggle
					) : (
						<div className="flex flex-wrap items-center gap-x-g13 gap-y-g5">
							{toggle}
							{edit}
						</div>
					)}
				</div>
			) : (
				<>
					<p className="text-body text-muted-foreground">No description yet.</p>
					{!facts && <div className="flex">{edit}</div>}
				</>
			)}
		</section>
	);
}

function OverviewForm({
	job,
	onSaved,
	onClose,
}: {
	job: JobDetail;
	onSaved: () => Promise<void>;
	/** Back to the summary: true once a change was saved. */
	onClose: (saved: boolean) => void;
}) {
	const [state, setState] = useState<SaveState>('idle');

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = new FormData(e.currentTarget);
		const text = (k: string) => String(f.get(k) ?? '').trim();
		const patch: Record<string, unknown> = {};
		const put = (key: keyof JobPatch, value: unknown, before: unknown) => {
			if (value !== before) patch[key] = value;
		};
		put('title', text('title'), job.title);
		put('company', text('company'), job.company.name);
		put('location', text('location'), job.location ?? '');
		put('applyTarget', text('applyTarget'), job.applyTarget ?? '');
		put('description', text('description'), job.description ?? '');
		// The API can't clear these to null; an emptied field is left as it was.
		if (text('workMode')) put('workMode', text('workMode'), job.workMode);
		if (text('applyMethod')) put('applyMethod', text('applyMethod'), job.applyMethod);
		if (text('sourceUrl')) put('sourceUrl', text('sourceUrl'), job.sourceUrl);
		for (const k of ['salaryMin', 'salaryMax'] as const)
			if (text(k)) put(k, Number(text(k)), job[k]);
		if (Object.keys(patch).length === 0) return onClose(false);
		setState('saving');
		try {
			await api.send('PATCH', `/api/jobs/${job.id}`, patch);
			await onSaved();
			onClose(true);
		} catch {
			setState('error');
		}
	}

	return (
		<form
			key={job.id}
			onSubmit={submit}
			onChange={() => setState('idle')}
			className="grid gap-g13 pt-g8"
		>
			<Field label="Title" id="jp-title" name="title" defaultValue={job.title} required />
			<Field
				label="Company"
				id="jp-company"
				name="company"
				defaultValue={job.company.name}
				required
			/>
			<Field
				label="Location"
				id="jp-location"
				name="location"
				defaultValue={job.location ?? ''}
				maxLength={500}
			/>
			<div className="grid grid-cols-2 gap-g13">
				<div className="grid gap-g8">
					<Label htmlFor="jp-workMode">Work mode</Label>
					<select
						id="jp-workMode"
						name="workMode"
						className={selectCls}
						defaultValue={job.workMode ?? ''}
					>
						<option value="">Not set</option>
						<option value="remote">Remote</option>
						<option value="hybrid">Hybrid</option>
						<option value="onsite">On-site</option>
					</select>
				</div>
				<div className="grid gap-g8">
					<Label htmlFor="jp-applyMethod">How to apply</Label>
					<select
						id="jp-applyMethod"
						name="applyMethod"
						className={selectCls}
						defaultValue={job.applyMethod ?? ''}
					>
						<option value="">Not set</option>
						<option value="web">Web</option>
						<option value="email">Email</option>
						<option value="other">Other</option>
					</select>
				</div>
			</div>
			<div className="grid grid-cols-2 gap-g13">
				<Field
					label="Salary from"
					id="jp-salaryMin"
					name="salaryMin"
					type="number"
					min={0}
					defaultValue={job.salaryMin ?? ''}
				/>
				<Field
					label="Salary to"
					id="jp-salaryMax"
					name="salaryMax"
					type="number"
					min={0}
					defaultValue={job.salaryMax ?? ''}
				/>
			</div>
			<Field
				label="Apply link or email"
				id="jp-applyTarget"
				name="applyTarget"
				defaultValue={job.applyTarget ?? ''}
				maxLength={500}
			/>
			<Field
				label="Job post link"
				id="jp-sourceUrl"
				name="sourceUrl"
				type="url"
				defaultValue={job.sourceUrl ?? ''}
			/>
			<div className="grid gap-g8">
				<Label htmlFor="jp-description">Description</Label>
				<Textarea
					id="jp-description"
					name="description"
					rows={6}
					maxLength={50000}
					defaultValue={job.description ?? ''}
				/>
			</div>
			<div className="flex items-center justify-end gap-g13">
				<SaveNote state={state} failed="Couldn't save. Check links are full URLs." />
				<Button
					type="button"
					variant="ghost"
					className={btn}
					disabled={state === 'saving'}
					onClick={() => onClose(false)}
				>
					Cancel
				</Button>
				<Button type="submit" className={btn} disabled={state === 'saving'}>
					{state === 'saving' ? 'Saving…' : 'Save'}
				</Button>
			</div>
		</form>
	);
}
