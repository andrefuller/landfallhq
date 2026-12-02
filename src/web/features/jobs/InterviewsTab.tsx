// A job's Interviews tab: its rounds, their outcomes, calendar state and thank-yous.
import { cn } from 'cn';
import {
	CalendarIcon,
	ExternalLinkIcon,
	LinkIcon,
	NotebookPenIcon,
	PencilIcon,
	Trash2Icon,
} from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router';
import { capitalize, selectCls } from '@/components/form';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { WorkingLabel } from '@/components/working-label';
import { ApiError, api } from '@/lib/api';
import type { InterviewRow } from '../../../shared/api';
import { MAX_CALENDAR_PUSH_FAILS } from '../../../shared/api-values';
import { dateIn } from '../../../shared/dates';
import type { CanAttachResume, DraftContact } from '../../../shared/drafts';
import { markOpened, RecipientPicker, shortDay } from '../drafts/DraftsCard';
import { DeleteRoundDialog } from '../interviews/DeleteRoundDialog';
import { RejectJobAsk, saveOutcome } from '../interviews/EarlierRound';
import { InterviewForm, kindLabel } from '../interviews/InterviewForm';
import { nextRoundId, roundWhen } from '../interviews/round-when';

// Loaded the first time they open one: most visits to a job never open a prep brief.
const PrepBriefSheet = lazy(() =>
	import('../interviews/PrepBrief').then((m) => ({ default: m.PrepBriefSheet })),
);

const OUTCOMES: InterviewRow['outcome'][] = ['pending', 'passed', 'rejected', 'cancelled'];
/** The outcome menu's colour: passed green, rejected red, cancelled grey, pending plain. */
const OUTCOME_TINT: Record<InterviewRow['outcome'], string> = {
	pending: '',
	passed: 'border-ok/40 bg-ok/10 text-ok',
	rejected: 'border-destructive/40 bg-destructive/10 text-destructive',
	cancelled: 'text-muted-foreground',
};
const btn = 'h-11 md:h-9';

/**
 * Where the round stands in Google Calendar (spec §10): its own event, a linked invite, or none.
 * Without a connection, a round with no event shows nothing: it can't be added.
 */
function CalendarBadge({ r, googleConnected }: { r: InterviewRow; googleConnected: boolean }) {
	if (r.calendarEventId && r.calendarOwned)
		return (
			<Badge variant="outline" className="border-ok/40 bg-ok/10 text-ok">
				<CalendarIcon aria-hidden /> Added
			</Badge>
		);
	if (r.calendarEventId)
		return (
			<Badge variant="outline" className="border-primary/40 bg-primary/10 text-primary">
				<LinkIcon aria-hidden /> Linked
			</Badge>
		);
	if (!googleConnected) return null;
	if ((r.calendarFailCount ?? 0) >= MAX_CALENDAR_PUSH_FAILS)
		return (
			<Badge variant="outline" className="border-warn/40 bg-warn/10 text-warn">
				<CalendarIcon aria-hidden /> Couldn't add to calendar
			</Badge>
		);
	return (
		<Badge variant="secondary">
			<CalendarIcon aria-hidden /> {r.calendarDirty ? 'Adding to calendar…' : 'Not in calendar'}
		</Badge>
	);
}

/**
 * A round's thank-you: Draft thank-you (with "Attach my resume") once it has started, then where
 * the draft is. One with nobody to send to asks who, right here; a blocked one is fixed on Today.
 */
function RoundThankYou({
	r,
	contacts,
	canAttachResume,
	onChange,
}: {
	r: InterviewRow;
	contacts: DraftContact[];
	canAttachResume: CanAttachResume;
	onChange: () => Promise<void>;
}) {
	const [busy, setBusy] = useState(false);
	const [attach, setAttach] = useState(false);
	const [error, setError] = useState('');
	const t = r.thankYou?.state === 'dismissed' ? null : r.thankYou;

	async function draft() {
		if (busy) return;
		setBusy(true);
		setError('');
		try {
			await api.send('POST', `/api/interviews/${r.id}/thank-you`, {
				attachResume: attach && canAttachResume.ok,
			});
			await onChange();
		} catch (err) {
			const code = err instanceof ApiError ? err.code : null;
			// Drafted meanwhile (the mail job, or another tap): show where that one is.
			if (err instanceof ApiError && err.code === 'already_drafted') await onChange();
			else
				setError(
					code === 'google_reconnect' || code === 'google_not_connected'
						? 'Google is not connected. Reconnect Google in Settings, then try again.'
						: "Couldn't draft the thank-you. Try again.",
				);
		} finally {
			setBusy(false);
		}
	}

	if (t?.confirmOwn)
		return (
			<p className="text-body">
				Did your email on {shortDay(t.confirmOwn)} thank them? Answer in{' '}
				<Link to="/" className="inline-flex min-h-11 items-center underline md:min-h-0">
					Drafts to send
				</Link>
			</p>
		);
	if (t?.state === 'in_gmail' && t.gone)
		return (
			<p className="text-body">
				Thank-you not in Gmail anymore. Sent or deleted? Answer on{' '}
				<Link to="/" className="inline-flex min-h-11 items-center underline md:min-h-0">
					Today
				</Link>
			</p>
		);
	if (t?.state === 'in_gmail')
		return (
			<p className="text-body">
				Thank-you in Gmail ·{' '}
				{t.gmailUrl && (
					<a
						href={t.gmailUrl}
						target="_blank"
						rel="noopener noreferrer"
						onClick={() => markOpened(t.draftId)}
						className="inline-flex min-h-11 items-center gap-g5 underline md:min-h-0"
					>
						Open <ExternalLinkIcon aria-hidden className="size-3.5" />
					</a>
				)}
			</p>
		);
	if (t?.state === 'sent') return <p className="text-body text-muted-foreground">Thank-you sent</p>;
	if (t?.state === 'blocked')
		return (
			<p className="text-body">
				Thank-you blocked: fix it on{' '}
				<Link to="/" className="inline-flex min-h-11 items-center underline md:min-h-0">
					Today
				</Link>
			</p>
		);
	if (t?.state === 'needs_contact')
		return (
			<div className="grid gap-g8">
				<p className="text-body">Thank-you needs someone to send to</p>
				<RecipientPicker
					draftId={t.draftId}
					kind="thank_you"
					contacts={contacts}
					onDone={() => void onChange()}
				/>
			</div>
		);
	if (r.outcome === 'cancelled' || Date.parse(r.startsAt) > Date.now()) return null;
	return (
		<div className="grid gap-g5">
			<div className="flex flex-wrap items-center gap-x-g13 gap-y-g5">
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={busy}
					onClick={() => void draft()}
				>
					{busy ? <WorkingLabel>Drafting…</WorkingLabel> : 'Draft thank-you'}
				</Button>
				<Label className="flex min-h-11 items-center gap-g8 font-normal md:min-h-9">
					<input
						type="checkbox"
						className="size-4 accent-primary"
						checked={attach && canAttachResume.ok}
						disabled={!canAttachResume.ok || busy}
						onChange={(e) => setAttach(e.target.checked)}
					/>
					Attach my resume
				</Label>
			</div>
			{!canAttachResume.ok && (
				<p className="text-small text-muted-foreground">{canAttachResume.reason}</p>
			)}
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

export function Interviews({
	jobId,
	linkedIds,
	company,
	rounds,
	contacts,
	canAttachResume,
	timeZone,
	googleConnected,
	onChange,
}: {
	jobId: number;
	linkedIds: number[];
	company: string;
	rounds: InterviewRow[];
	/** The job's contacts with an email, for a thank-you with nobody to send to. */
	contacts: DraftContact[];
	canAttachResume: CanAttachResume;
	/** The settings' zone, for each round's time and the day it was removed from Calendar. */
	timeZone: string;
	googleConnected: boolean;
	onChange: () => Promise<void>;
}) {
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<number | null>(null);
	const [error, setError] = useState('');
	const [briefFor, setBriefFor] = useState<number | null>(null);
	const [deleting, setDeleting] = useState<InterviewRow | null>(null);
	const now = Date.now();
	const next = nextRoundId(rounds, now);

	// The Rejected status to offer once the job's last pending round was rejected.
	const [askReject, setAskReject] = useState<number | null>(null);

	async function setOutcome(id: number, outcome: InterviewRow['outcome']) {
		setError('');
		setAskReject(null);
		try {
			setAskReject(await saveOutcome(id, outcome));
			await onChange();
		} catch {
			setError("Couldn't update that round.");
		}
	}

	return (
		<div className="grid gap-g21 pt-g8">
			{rounds.length === 0 && !adding && (
				<p className="text-body text-muted-foreground">No rounds yet.</p>
			)}
			{askReject !== null && (
				<RejectJobAsk
					jobId={jobId}
					statusId={askReject}
					onDone={async () => {
						setAskReject(null);
						await onChange();
					}}
				/>
			)}
			<ul className="grid gap-g8">
				{rounds.map((r) =>
					editing === r.id ? (
						<li key={r.id}>
							<InterviewForm
								jobId={jobId}
								round={r}
								linkedIds={linkedIds}
								company={company}
								timeZone={timeZone}
								onCancel={() => setEditing(null)}
								onSaved={() => {
									setEditing(null);
									void onChange();
								}}
							/>
						</li>
					) : (
						<li
							key={r.id}
							aria-label={`Round ${r.round} · ${kindLabel(r.kind)}`}
							className={cn(
								'grid gap-g13 rounded-lg border p-g13',
								r.id === next && 'border-primary/60 shadow-sm',
							)}
						>
							<div className="flex items-start gap-g13">
								<div className="grid min-w-0 flex-1 gap-g5">
									<span className="flex flex-wrap items-center gap-g8">
										<b
											className={cn(
												'font-semibold',
												r.outcome === 'cancelled' && 'text-muted-foreground line-through',
											)}
										>
											Round {r.round} · {kindLabel(r.kind)}
										</b>
										{r.id === next && <Badge>Next</Badge>}
									</span>
									<span className="text-body">
										{roundWhen(r.startsAt, r.durationMin, now, { timeZone })}
									</span>
									{r.people && <span className="text-body text-muted-foreground">{r.people}</span>}
									{r.askedFor && (
										<span className="text-body text-muted-foreground [overflow-wrap:anywhere]">
											They asked for: {r.askedFor}
										</span>
									)}
								</div>
								<select
									aria-label={`Outcome of round ${r.round}`}
									className={cn(selectCls, 'shrink-0', OUTCOME_TINT[r.outcome])}
									value={r.outcome}
									onChange={(e) => void setOutcome(r.id, e.target.value as InterviewRow['outcome'])}
								>
									{OUTCOMES.map((o) => (
										<option key={o} value={o}>
											{capitalize(o)}
										</option>
									))}
								</select>
							</div>
							<div className="grid gap-g5 justify-items-start">
								<CalendarBadge r={r} googleConnected={googleConnected} />
								{r.calendarEventId && !r.calendarOwned && (
									<span className="text-small text-muted-foreground">
										Linked to the recruiter's invite in your calendar. It follows that event and
										never edits it.
									</span>
								)}
								{r.calendarRemovedAt != null && (
									<span className="text-small text-muted-foreground">
										Removed from Google Calendar on{' '}
										{dateIn(new Date(r.calendarRemovedAt).toISOString(), timeZone)}
									</span>
								)}
							</div>
							<RoundThankYou
								r={r}
								contacts={contacts}
								canAttachResume={canAttachResume}
								onChange={onChange}
							/>
							<div className="flex flex-wrap items-center gap-g5 border-t pt-g13">
								<Button
									type="button"
									variant="outline"
									className={btn}
									onClick={() => setBriefFor(r.id)}
								>
									<NotebookPenIcon aria-hidden /> Prep brief
								</Button>
								<span className="flex-1" />
								<Button
									type="button"
									variant="ghost"
									className={cn(btn, 'text-muted-foreground')}
									aria-label={`Edit round ${r.round}`}
									onClick={() => {
										// One form at a time: the fields share their ids.
										setAdding(false);
										setEditing(r.id);
									}}
								>
									<PencilIcon aria-hidden /> Edit
								</Button>
								<Button
									type="button"
									variant="ghost"
									className={cn(btn, 'text-muted-foreground')}
									aria-label={`Delete round ${r.round}`}
									onClick={() => setDeleting(r)}
								>
									<Trash2Icon aria-hidden /> Delete
								</Button>
							</div>
						</li>
					),
				)}
			</ul>
			{deleting && (
				<DeleteRoundDialog
					open
					round={deleting}
					onOpenChange={(o) => !o && setDeleting(null)}
					onDeleted={() => {
						setDeleting(null);
						void onChange();
					}}
				/>
			)}
			{briefFor !== null && (
				<Suspense fallback={null}>
					<PrepBriefSheet
						interviewId={briefFor}
						onClose={() => setBriefFor(null)}
						onBioSaved={() => void onChange()}
					/>
				</Suspense>
			)}
			{editing !== null ? null : adding ? (
				<InterviewForm
					jobId={jobId}
					linkedIds={linkedIds}
					company={company}
					timeZone={timeZone}
					onCancel={() => setAdding(false)}
					onSaved={() => {
						setAdding(false);
						void onChange();
					}}
				/>
			) : (
				<Button variant="outline" className={`${btn} w-fit`} onClick={() => setAdding(true)}>
					Add round
				</Button>
			)}
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}
