import { XIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { WorkingBanner } from '@/components/working-banner';
import { WorkingLabel } from '@/components/working-label';
import { ApiError, api } from '@/lib/api';
import type { JobListItem } from '../../../shared/api';
import { HEX } from '../../../shared/color';
import type { TailorResponse, VersionView } from '../../../shared/resume';
import { AnswersTab } from './AnswersTab';
import { ApplyTab } from './ApplyTab';
import { blockingOf, buildContent, ChangesTab, type Draft, startDraft } from './ChangesTab';
import { CoverTab } from './CoverTab';
import { DocBar, SaveBar } from './DocBar';
import { PreviewTab } from './PreviewTab';
import { RedraftDialog } from './RedraftDialog';
import { btn, LastError, POLL_MS, SCROLL, useShowNext, withVersion } from './shared';
import { VersionsList, versionLabel } from './VersionsList';

const NO_BASE = 'Import your resume to tailor it';

/**
 * The tailoring review (spec M3 §6, layout B): every change to the resume marked in place, their
 * edits kept locally until they save or approve, and every version a tap away.
 */
const LOAD_FAILED = "Couldn't load the tailored resume.";
/** A document's tab: its own scrolling body, then its save bar along the bottom. */
const TAB = 'flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden';

export function TailorSheet({
	jobId,
	open,
	onClose,
	job,
	timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
	onApplied,
}: {
	jobId: number;
	open: boolean;
	onClose: () => void;
	/** Needed for the Apply tab; without it that tab is disabled. */
	job?: JobListItem;
	timeZone?: string;
	onApplied?: () => void;
}) {
	// Which tabs hold unsaved edits: closing (X, Escape, or the panel behind) asks first.
	const dirty = useRef<Record<string, boolean>>({});
	const mark = useCallback((part: string, d: boolean) => {
		dirty.current[part] = d;
	}, []);
	return (
		<Sheet
			open={open}
			onOpenChange={(o) => {
				if (o) return;
				if (Object.values(dirty.current).some(Boolean) && !window.confirm('Discard unsaved edits?'))
					return;
				dirty.current = {};
				onClose();
			}}
		>
			<SheetContent
				showCloseButton={false}
				className="inset-0 h-dvh w-full gap-0 sm:left-auto sm:max-w-[600px]"
			>
				{open && (
					<Review
						key={jobId}
						jobId={jobId}
						job={job}
						timeZone={timeZone}
						onApplied={onApplied}
						onDirty={mark}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
}

type Panel = 'changes' | 'versions' | VersionView;

function Review({
	jobId,
	job: listed,
	timeZone,
	onApplied,
	onDirty,
}: {
	jobId: number;
	job?: JobListItem;
	timeZone: string;
	onApplied?: () => void;
	onDirty: (part: 'resume' | 'cover' | 'answers', dirty: boolean) => void;
}) {
	const url = `/api/jobs/${jobId}/resume`;
	const [job, setJob] = useState<{ title: string; company: string } | null>(null);
	const [data, setData] = useState<TailorResponse | null>(null);
	const [view, setView] = useState<VersionView | null>(null);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [panel, setPanel] = useState<Panel>('changes');
	const [redraft, setRedraft] = useState(false);
	const [tab, setTab] = useState<'changes' | 'cover' | 'answers' | 'apply'>('changes');
	const shown = useShowNext();
	// "Show next" from the versions list goes back to the changes first, then scrolls.
	const [seek, setSeek] = useState(0);
	const showNext = shown.next;
	useEffect(() => {
		if (seek === 0) return;
		// The Changes rows mount a tick after the panel switches back.
		const id = setTimeout(showNext, 0);
		return () => clearTimeout(id);
	}, [seek, showNext]);
	const [coverSeen, setCoverSeen] = useState(false);
	const [answersSeen, setAnswersSeen] = useState(false);
	const [busy, setBusy] = useState<'save' | 'approve' | 'restore' | 'tailor' | null>(null);
	const [notice, setNotice] = useState('');
	const [problem, setProblem] = useState('');
	const [startedAt, setStartedAt] = useState(() => Date.now());
	const viewId = useRef<number | null>(null);
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);

	const show = useCallback((v: VersionView) => {
		viewId.current = v.id;
		setView(v);
		setDraft(startDraft(v));
	}, []);

	/** Reads the job's resume; a newer latest version (or `force`) replaces what is shown. */
	const load = useCallback(
		async (force = false) => {
			try {
				const r = await api.get<TailorResponse>(url);
				if (!alive.current) return;
				setData(r);
				// A read that works clears an earlier failed one, and only that message.
				setProblem((p) => (p === LOAD_FAILED ? '' : p));
				if (r.latest && (force || r.latest.id !== viewId.current)) {
					// A new version (a finished "Draft again") replaces an older one left open.
					if (viewId.current !== null && r.latest.id !== viewId.current) {
						setPanel('changes');
						setNotice(`v${r.latest.n} is ready`);
					}
					show(r.latest);
				} else if (r.latest?.id === viewId.current) {
					// The same version, freshly read (its stale state may have changed): their edits stay.
					setView(r.latest);
				}
			} catch {
				if (alive.current) setProblem(LOAD_FAILED);
			}
		},
		[url, show],
	);

	useEffect(() => {
		void load();
		api
			.get<{ title: string; company: { name: string } }>(`/api/jobs/${jobId}`)
			.then((j) => alive.current && setJob({ title: j.title, company: j.company.name }))
			.catch(() => {});
	}, [load, jobId]);

	// Tailoring runs on the server: poll until the new version lands, here or after coming back.
	const generating = !!data?.generating;
	useEffect(() => {
		if (!generating) return;
		const id = setInterval(() => void load(), POLL_MS);
		return () => clearInterval(id);
	}, [generating, load]);

	const content = useMemo(
		() => (draft && view ? buildContent(draft, view.review) : null),
		[draft, view],
	);
	const dirty = !!content && !!view && JSON.stringify(content) !== JSON.stringify(view.content);
	useEffect(() => onDirty('resume', dirty), [onDirty, dirty]);
	const blocking = draft && view ? blockingOf(draft, view) : 0;
	const working = generating || busy === 'tailor';

	function landed(v: VersionView, message: string) {
		show(v);
		setData((d) => d && { ...d, latest: v, versions: withVersion(d.versions, v) });
		setNotice(message);
		setPanel('changes');
	}

	async function tailor(instructions = '') {
		if (dirty && !window.confirm('Draft again? Your unsaved edits will be replaced.')) return;
		setBusy('tailor');
		setProblem('');
		setNotice('');
		setStartedAt(Date.now());
		try {
			await api.send('POST', `${url}/tailor`, instructions ? { instructions } : {});
			setData((d) => d && { ...d, generating: true, error: null });
		} catch (err) {
			const code = err instanceof ApiError ? err.code : null;
			if (code === 'conflict') setData((d) => d && { ...d, generating: true });
			else if (code === 'no_base') setData((d) => d && { ...d, noBase: true });
			else setProblem("Couldn't start the draft. Try again.");
		}
		setBusy(null);
	}

	/** Saves their edits as a new version; that version, or null when it failed. */
	async function save(): Promise<VersionView | null> {
		if (!view || !content) return null;
		setBusy('save');
		setProblem('');
		let saved: VersionView | null = null;
		try {
			saved = await api.send<VersionView>('POST', `/api/versions/${view.id}/save`, {
				content,
			});
			landed(saved, `Saved as v${saved.n}`);
		} catch {
			setProblem("Couldn't save your changes. Try again.");
		}
		setBusy(null);
		return saved;
	}

	async function approve() {
		if (!view || !content) return;
		setBusy('approve');
		setProblem('');
		setNotice('');
		try {
			const v = await api.send<VersionView>(
				'POST',
				`/api/versions/${view.id}/approve`,
				dirty ? { content } : {},
			);
			landed(v, `Approved v${v.n}`);
		} catch (err) {
			if (err instanceof ApiError && err.code === 'blocked') {
				// The server checked again: show its review (an edit it saved first is now the latest).
				await load(true);
				setProblem('Not approved. Resolve the issues marked blocked.');
			} else setProblem("Couldn't approve. Try again.");
		}
		setBusy(null);
	}

	/** A PDF was made or uploaded: the shown version gains it; their unsaved edits stay. */
	function pdfLanded(v: VersionView) {
		if (v.id === viewId.current) setView(v);
		setData((d) => d && { ...d, versions: withVersion(d.versions, v) });
	}

	async function openVersion(id: number) {
		setProblem('');
		// The version being edited isn't opened read-only: Edit goes back to it.
		if (id === view?.id) return setPanel('changes');
		try {
			setPanel(await api.get<VersionView>(`/api/versions/${id}`));
		} catch {
			setProblem("Couldn't open that version.");
		}
	}

	async function restore(id: number) {
		setBusy('restore');
		setProblem('');
		try {
			const v = await api.send<VersionView>('POST', `/api/versions/${id}/restore`, {});
			landed(v, `Restored as v${v.n}`);
		} catch {
			setProblem("Couldn't restore that version. Try again.");
		}
		setBusy(null);
	}

	const [colorBusy, setColorBusy] = useState(false);
	/** Tailor's "Use {company}'s color" switch: saved on the job, then the resume is read again. */
	async function switchColor(on: boolean) {
		setColorBusy(true);
		setProblem('');
		try {
			await api.send('PATCH', `/api/jobs/${jobId}`, { useCompanyColor: on });
			await load();
		} catch {
			setProblem("Couldn't change the color. Try again.");
		}
		setColorBusy(false);
	}
	const color = data?.docColor;
	const hasColor = !!color?.color && HEX.test(color.color);

	const versions = data?.versions ?? [];
	const opened = typeof panel === 'object' ? panel : null;
	const ABOUT = {
		changes: 'Your resume, fitted to this job',
		cover: 'Your cover letter for this job',
		answers: 'Your answers for this job',
		apply: 'Everything to send for this job',
	} as const;

	return (
		<>
			{redraft && (
				<RedraftDialog
					title="Draft the resume again"
					action="Draft again"
					placeholder="Put the Kafka migration first, and drop the oldest role's third bullet."
					onClose={() => setRedraft(false)}
					onStart={(instructions) => void tailor(instructions)}
				/>
			)}
			<SheetHeader className="gap-g8 border-border border-b p-g21 pb-g13">
				<div className="flex items-center gap-g5">
					<SheetClose asChild>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close"
							className="-ml-3 size-11 sm:order-last sm:-mr-2 sm:ml-auto md:size-8"
						>
							<XIcon aria-hidden />
						</Button>
					</SheetClose>
					<SheetTitle className="min-w-0 flex-1 truncate">
						{job ? `Tailor · ${job.company}, ${job.title}` : 'Tailor resume'}
					</SheetTitle>
				</div>
				<SheetDescription>{ABOUT[tab]}</SheetDescription>
				{color && tab !== 'answers' && tab !== 'apply' && (
					<div className="flex items-center gap-g8">
						<div className="min-w-0 flex-1 text-body">
							<label htmlFor="tailor-color" className="font-medium">
								Use {color.company}'s color
							</label>
							<p className="text-muted-foreground text-small">
								{hasColor
									? 'Accents the section rules, your title and the contact icons.'
									: `Set a document color on ${color.company}'s card first`}
							</p>
						</div>
						{/* The label is the 44px tap target on phones. */}
						<label className="-m-2 inline-flex min-h-11 min-w-11 items-center justify-center md:m-0 md:min-h-0 md:min-w-0">
							<input
								id="tailor-color"
								type="checkbox"
								role="switch"
								aria-checked={color.on}
								checked={color.on}
								disabled={!hasColor || colorBusy}
								onChange={(e) => void switchColor(e.target.checked)}
								className="size-6 accent-primary"
							/>
						</label>
					</div>
				)}
			</SheetHeader>

			<Tabs
				value={tab}
				onValueChange={(t) => {
					if (t === 'changes' || t === 'cover' || t === 'answers' || t === 'apply') setTab(t);
					if (t === 'cover') setCoverSeen(true);
					if (t === 'answers') setAnswersSeen(true);
				}}
				className="min-h-0 flex-1 gap-0"
			>
				<TabsList aria-label="Tailored documents" className="shrink-0 px-g21">
					<TabsTrigger value="changes">Resume</TabsTrigger>
					<TabsTrigger value="cover">Cover letter</TabsTrigger>
					<TabsTrigger value="answers">Answers</TabsTrigger>
					<TabsTrigger value="apply" disabled={!listed}>
						Apply
					</TabsTrigger>
				</TabsList>
				<TabsContent value="changes" className={TAB}>
					<div ref={shown.ref} className={SCROLL}>
						{working && (
							<WorkingBanner
								title="Drafting your resume…"
								label="Drafting the resume"
								startedAt={startedAt}
								detail="The AI is fitting your resume to this job, which usually takes 30 to 60 seconds. You can close this; the draft is saved when it's ready."
							/>
						)}
						{notice && (
							<p role="status" className="text-ok text-body">
								{notice}
							</p>
						)}
						{problem && (
							<p role="alert" className="text-destructive text-body">
								{problem}
							</p>
						)}
						{!working && <LastError error={data?.error ?? null} />}
						{data?.noBase && (
							<Link to="/profile" className="block text-body underline">
								{NO_BASE}
							</Link>
						)}
						{!data && !problem && <p className="text-muted-foreground text-body">Loading…</p>}
						{data && !data.latest && !data.noBase && (
							<div className="grid justify-items-start gap-g8">
								<p className="text-muted-foreground text-body">
									No tailored resume yet. The AI reorders, rewords and swaps bullets from your
									profile; you review every change.
								</p>
								<Button
									type="button"
									className={btn}
									disabled={working}
									onClick={() => void tailor()}
								>
									{working ? <WorkingLabel>Drafting resume…</WorkingLabel> : 'Draft resume'}
								</Button>
							</div>
						)}

						{view && draft && (
							<DocBar
								view={view}
								opened={opened}
								what="resume"
								blocking={blocking}
								dirty={dirty}
								busy={busy !== null}
								working={working}
								versions={versions.length}
								versionsOpen={panel !== 'changes'}
								onNext={() => {
									if (panel === 'changes') shown.next();
									else {
										setPanel('changes');
										setSeek((n) => n + 1);
									}
								}}
								onRedraft={() => setRedraft(true)}
								onVersions={() => setPanel((p) => (p === 'changes' ? 'versions' : 'changes'))}
								onApprove={() => void approve()}
							/>
						)}

						{panel === 'versions' && (
							<VersionsList
								versions={versions}
								currentId={view?.id ?? null}
								timeZone={timeZone}
								onOpen={(id) => void openVersion(id)}
							/>
						)}
						{opened && (
							<>
								<div className="flex flex-wrap items-center gap-g8">
									<p className="min-w-0 flex-1 font-medium text-body">
										{`${versionLabel(opened)} · read-only`}
									</p>
									<Button
										type="button"
										variant="outline"
										className={btn}
										onClick={() => setPanel('versions')}
									>
										Back
									</Button>
									<Button
										type="button"
										className={btn}
										disabled={busy !== null}
										onClick={() => void restore(opened.id)}
									>
										Restore
									</Button>
								</div>
								<ChangesTab key={opened.id} view={opened} draft={startDraft(opened)} readOnly />
							</>
						)}
						{panel === 'changes' && view && draft && (
							<>
								<ChangesTab
									key={view.id}
									view={view}
									draft={draft}
									onChange={(fn) => setDraft((d) => (d ? fn(d) : d))}
								/>
								{/* Every version: before approval, its print page and how to make the PDF. */}
								<SectionCard title="PDF">
									<div className="space-y-g13 p-g21">
										<PreviewTab
											key={view.id}
											view={view}
											onChange={pdfLanded}
											saveFirst={dirty ? save : undefined}
										/>
									</div>
								</SectionCard>
							</>
						)}
					</div>
					{panel === 'changes' && view && dirty && (
						<SaveBar busy={busy !== null} onDiscard={() => show(view)} onSave={() => void save()} />
					)}
				</TabsContent>
				{/* Mounted on first visit and kept, so their unsaved edits survive a tab change. */}
				<TabsContent value="cover" forceMount={coverSeen ? true : undefined} className={TAB}>
					{coverSeen && (
						<CoverTab
							jobId={jobId}
							timeZone={timeZone}
							colorOn={data?.docColor.on}
							onDirty={(d) => onDirty('cover', d)}
						/>
					)}
				</TabsContent>
				<TabsContent value="answers" forceMount={answersSeen ? true : undefined} className={TAB}>
					{answersSeen && (
						<AnswersTab jobId={jobId} timeZone={timeZone} onDirty={(d) => onDirty('answers', d)} />
					)}
				</TabsContent>
				{/* Mounted only while open, so it reads the approved versions fresh each visit. */}
				<TabsContent value="apply" className="min-h-0 flex-1 overflow-y-auto p-g21">
					{listed && <ApplyTab job={listed} timeZone={timeZone} onApplied={onApplied} />}
				</TabsContent>
			</Tabs>
		</>
	);
}
