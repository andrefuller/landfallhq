import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Segmented } from '@/components/segmented';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import type { JobInput, JobRow, PasteJobResponse, PipelineDuplicate } from '../../../shared/api';
import type { MatchSaveResponse } from '../../../shared/matches';
import { classifyPaste, isHttpUrl } from '../../../shared/paste';
import { ThreadFlow } from '../threads/ThreadFlow';
import { JobDraftForm } from './JobDraftForm';

type Phase =
	| { kind: 'reading' }
	| { kind: 'text'; sourceUrl: string | null; failed: boolean }
	| { kind: 'draft'; draft: JobInput; duplicates: PipelineDuplicate[] }
	| { kind: 'no_key'; text: string; badKey: boolean }
	| { kind: 'error'; sourceUrl: string | null }
	| { kind: 'thread'; text: string };

const phaseOf = (r: PasteJobResponse): Phase =>
	r.needText
		? { kind: 'text', sourceUrl: r.sourceUrl, failed: true }
		: { kind: 'draft', draft: r.draft, duplicates: r.duplicates };

function Flow({
	initial,
	fromMatch,
	onSaved,
	onThread,
	close,
}: {
	initial: string;
	fromMatch?: MatchSaveResponse;
	onSaved?: (jobId: number) => void;
	/** They chose to read it as a thread. */
	onThread: () => void;
	close: () => void;
}) {
	const navigate = useNavigate();
	const first = initial.trim();
	// A link is read straight away; pasted text waits for them to pick Job or Thread.
	const readFirst = !fromMatch && isHttpUrl(first);
	const [phase, setPhase] = useState<Phase>(
		fromMatch
			? phaseOf(fromMatch)
			: readFirst
				? { kind: 'reading' }
				: { kind: 'text', sourceUrl: null, failed: false },
	);
	const [text, setText] = useState(readFirst ? '' : initial);
	const [mode, setMode] = useState(() => classifyPaste(initial));
	const [modeTouched, setModeTouched] = useState(false);
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState('');
	/** The job saved, but the match it came from couldn't be marked saved. */
	const [unlinked, setUnlinked] = useState<{
		id: number;
		why: 'link' | 'failed';
		then?: 'tailor';
	} | null>(null);
	const started = useRef(false);

	async function read(body: { url?: string; text?: string }) {
		setPhase({ kind: 'reading' });
		try {
			const r = await api.send<PasteJobResponse>('POST', '/api/paste/job', body);
			setPhase(phaseOf(r));
		} catch (err) {
			const apiErr = err instanceof ApiError ? err : null;
			const keyMsg = apiErr ? aiErrorMessage(apiErr) : null;
			setPhase(
				keyMsg
					? { kind: 'no_key', text: keyMsg.text, badKey: apiErr?.code === 'ai_bad_key' }
					: { kind: 'error', sourceUrl: body.url ?? null },
			);
		}
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once per opening; `started` guards StrictMode's second pass
	useEffect(() => {
		if (!readFirst || started.current) return;
		started.current = true;
		void read({ url: first });
	}, []);

	async function save(job: JobInput, then?: 'tailor') {
		setSaving(true);
		setSaveError('');
		let saved: JobRow;
		try {
			saved = await api.send<JobRow>('POST', '/api/jobs', job);
		} catch (err) {
			setSaveError(
				err instanceof ApiError && err.status === 400
					? "Couldn't save that job. Check the links are full URLs."
					: "Couldn't save the job. Try again.",
			);
			setSaving(false);
			return;
		}
		// The match it came from leaves the Matches list; the job is saved either way. If the
		// match can't be marked (they changed the link, so the job isn't from its posting), say so
		// before leaving: the match stays on Matches.
		if (fromMatch) {
			const linked = await api
				.send('POST', `/api/matches/${fromMatch.matchId}/saved`, { jobId: saved.id })
				.then(
					() => true as const,
					(err: unknown) => (err instanceof ApiError && err.status === 400 ? 'link' : 'failed'),
				);
			if (linked !== true) {
				setSaving(false);
				setUnlinked({ id: saved.id, why: linked, then });
				return;
			}
		}
		onSaved?.(saved.id);
		await open(saved.id, then);
	}

	async function open(jobId: number, then?: 'tailor') {
		// Scoring is a bonus: the job is saved either way, and the panel can score it later.
		await api.send('POST', `/api/jobs/${jobId}/fit`).catch(() => {});
		close();
		navigate(`/pipeline?job=${jobId}${then === 'tailor' ? '&tailor=1' : ''}`);
	}

	if (unlinked)
		return (
			<div className="grid gap-g13">
				<p role="alert" className="text-body">
					{unlinked.why === 'link'
						? 'Saved the job. Its link no longer matches the match’s, so the match stays on Matches: dismiss it there.'
						: "Saved the job, but couldn't mark the match saved. It stays on Matches: dismiss it there."}
				</p>
				<Button
					type="button"
					className="h-11 w-fit md:h-9"
					onClick={() => void open(unlinked.id, unlinked.then)}
				>
					Open the job
				</Button>
			</div>
		);

	if (phase.kind === 'thread')
		return <ThreadFlow initialText={phase.text} onClose={close} onDone={close} />;
	if (phase.kind === 'reading')
		return (
			<p role="status" className="text-body text-muted-foreground">
				Reading the page…
			</p>
		);
	if (phase.kind === 'no_key')
		return (
			<div className="grid gap-g13">
				<p className="text-body">
					<Link to="/settings/ai" onClick={close} className="underline">
						{phase.text}
					</Link>
					{phase.badKey ? '.' : ' to read jobs for you.'}
				</p>
				<Button
					type="button"
					variant="outline"
					className="h-11 w-fit md:h-9"
					onClick={() => {
						close();
						navigate('/pipeline?add=1');
					}}
				>
					Add it by hand
				</Button>
			</div>
		);
	// A link they pasted goes on as a link; text (including text typed after a link failed) as text.
	const source = text.trim()
		? { text: text.trim() }
		: isHttpUrl(first)
			? { url: first }
			: { text: first };
	if (phase.kind === 'draft')
		return (
			<div className="grid gap-g21">
				{phase.duplicates.map((d) => (
					<PipelineWarning key={d.id} dup={d} source={source} onOpen={close} />
				))}
				<JobDraftForm draft={phase.draft} saving={saving} error={saveError} onSave={save} />
			</div>
		);

	const sourceUrl = phase.sourceUrl;
	const thread = !sourceUrl && mode === 'thread';
	return (
		<form
			className="grid gap-g13"
			onSubmit={(e) => {
				e.preventDefault();
				if (!text.trim()) return;
				if (thread) {
					onThread();
					setPhase({ kind: 'thread', text });
				} else void read({ ...(sourceUrl ? { url: sourceUrl } : {}), text: text.trim() });
			}}
		>
			{/* A link that failed is a job; otherwise they can switch before anything runs. */}
			{!sourceUrl && (
				<Segmented
					label="What you pasted"
					value={mode}
					options={[
						{ value: 'job', label: 'Job' },
						{ value: 'thread', label: 'Thread' },
					]}
					onChange={(m) => {
						setMode(m);
						setModeTouched(true);
					}}
					className="w-full *:flex-1 sm:w-fit sm:*:flex-none"
				/>
			)}
			<p className="text-body">
				{phase.kind === 'error'
					? "Couldn't read that job. Try again, or paste the job text instead"
					: phase.failed
						? "Couldn't read that page. Paste the job text instead"
						: thread
							? 'Paste an email thread, a LinkedIn message or call notes'
							: 'Paste the job text'}
			</p>
			<Textarea
				aria-label={thread ? 'Thread text' : 'Job text'}
				rows={8}
				maxLength={thread ? 30_000 : 60_000}
				value={text}
				onChange={(e) => {
					setText(e.target.value);
					if (!modeTouched) setMode(classifyPaste(e.target.value));
				}}
			/>
			<Button type="submit" className="h-11 w-fit md:h-9" disabled={!text.trim()}>
				Read
			</Button>
		</form>
	);
}

/** "Already in your pipeline: {status} {date}", with a link to that job. */
function PipelineWarning({
	dup,
	source,
	onOpen,
}: {
	dup: PipelineDuplicate;
	/** What they pasted, handed to that job's update dialog. */
	source: { text?: string; url?: string };
	onOpen: () => void;
}) {
	return (
		<div className="grid gap-g5 rounded-md border border-warn/30 bg-warn/10 p-g13 text-body">
			<p>
				<b className="font-semibold text-warn">
					Already in your pipeline: {dup.status} {dup.date}
				</b>{' '}
				·{' '}
				<Link to={`/pipeline?job=${dup.id}`} onClick={onOpen} className="underline">
					Open existing
				</Link>{' '}
				·{' '}
				<Link
					to={`/pipeline?job=${dup.id}&update=1`}
					state={{ update: source }}
					onClick={onOpen}
					className="underline"
				>
					Update this job
				</Link>
			</p>
			<p className="text-muted-foreground text-small">
				{dup.title} at {dup.company}
			</p>
		</div>
	);
}

/** Paste-a-job dialog: read a link or text, review the draft, save, then score fit. */
export function PasteDialog({
	open,
	initial,
	fromMatch,
	onSaved,
	onOpenChange,
}: {
	open: boolean;
	initial: string;
	/** Save on a match: the draft (or the need for text) its posting was read into. */
	fromMatch?: MatchSaveResponse;
	/** Called with the new job's id once the job is saved (from a match too). */
	onSaved?: (jobId: number) => void;
	onOpenChange: (open: boolean) => void;
}) {
	const [thread, setThread] = useState(false);
	useEffect(() => {
		if (!open) setThread(false);
	}, [open]);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>
						{fromMatch ? 'Save a match' : thread ? 'Paste a thread' : 'Add a job'}
					</DialogTitle>
					<DialogDescription>
						{fromMatch
							? 'Check the job, then save it to your pipeline.'
							: thread
								? 'Nothing is saved until you confirm.'
								: 'Paste a job link or its text, or a message thread.'}
					</DialogDescription>
				</DialogHeader>
				{open && (
					<Flow
						initial={initial}
						fromMatch={fromMatch}
						onSaved={onSaved}
						onThread={() => setThread(true)}
						close={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
