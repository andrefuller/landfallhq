import { cn } from 'cn';
import { CheckIcon, ExternalLinkIcon } from 'lucide-react';
import { m, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { BlurSwap } from '@/components/blur-swap';
import { selectCls } from '@/components/form';
import { SectionCard } from '@/components/section-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, api } from '@/lib/api';
import { emailTypo } from '@/lib/email-typo';
import { GROW_MS, PULSE_MS } from '@/lib/motion-timing';
import type { AiError } from '../../../shared/ai';
import type { JobContactRole } from '../../../shared/api';
import { daysBetween, todayIn } from '../../../shared/dates';
import type { DraftContact, DraftItem, DraftKind, DraftPatch } from '../../../shared/drafts';
import { BODY_MAX, GUIDANCE_MAX, SUBJECT_MAX } from '../../../shared/drafts-values';
import { kindLabel } from '../interviews/InterviewForm';
import { ROLE_LABELS } from '../jobs/role-labels';
import {
	btn,
	IssueFix,
	issueTerms,
	LastError,
	Marked,
	POLL_MS,
	splitKept,
	toggleKept,
} from '../tailor/shared';

// A draft leaving (dismissed, answered) shrinks shut with a wipe; the notes box wipes open.
const SHUT = { height: 0, clipPath: 'inset(0 0 100% 0)' };
const OPEN = { height: 'auto', clipPath: 'inset(0 0 0% 0)' };

/** How a draft's row moves: shrinking away while it leaves, and flashing once when it changed. */
type RowLife = {
	leaving: boolean;
	pulsing: boolean;
	/** Starts the row folding away, before the server answers. */
	onFold: (id: number) => void;
	/** The answer failed: the row grows back. */
	onUnfold: (id: number) => void;
};

function rowProps({ leaving, pulsing }: RowLife, still: boolean) {
	return {
		initial: false as const,
		animate: leaving ? SHUT : OPEN,
		transition: { duration: still ? 0 : GROW_MS / 1000, ease: 'easeOut' as const },
		'aria-hidden': leaving || undefined,
		inert: leaving || undefined,
		'data-pulse': pulsing ? 'ok' : undefined,
		className: cn(
			'grid gap-g8 overflow-hidden px-g21 py-g13',
			pulsing && 'motion-safe:animate-pulse-ok',
		),
	};
}

/** What the notes box knows about edits made in Gmail. */
type GmailCheck = 'idle' | 'checking' | 'same' | 'changed' | 'failed' | 'synced';

/** A redraft that failed on Google rather than the AI. */
const GOOGLE_ERRORS: Record<string, string> = {
	google_not_connected: "Google isn't connected. Connect it in Settings, then redraft.",
	google_reconnect: 'Reconnect Google in Settings, then redraft.',
	gmail_failed: "Gmail didn't take the new draft. Try again.",
};

const roleLabel = (r: string | null) =>
	r && r in ROLE_LABELS ? ROLE_LABELS[r as keyof typeof ROLE_LABELS] : null;

/** "Kestrel Ads · Round 2, Technical" or "Brightline Health · applied 10 days ago". */
function context(d: DraftItem, timeZone: string): string {
	if (d.kind === 'thank_you' && d.interview) {
		const round = d.interview.round ? `Round ${d.interview.round}, ` : '';
		return `${d.job.company} · ${round}${kindLabel(d.interview.kind)}`;
	}
	if (!d.appliedOn) return d.job.company;
	const n = daysBetween(d.appliedOn, todayIn(timeZone));
	const ago = n <= 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`;
	return `${d.job.company} · applied ${ago}`;
}

/** They tapped Open: the app counts a reworded email in its thread as this draft from now on. */
/**
 * Tells the app you opened the draft (rule 1b of sent matching). `keepalive`, so the request still
 * finishes when Open hands the iPhone app over to Gmail; a failure is ignored.
 */
export const markOpened = (draftId: number) => {
	fetch(`/api/drafts/${draftId}/opened`, {
		method: 'POST',
		credentials: 'same-origin',
		keepalive: true,
	}).catch(() => {});
};

/** "2026-11-16" → "Nov 16". */
export const shortDay = (date: string) =>
	new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	});

/** Not one to send: sent with its Gmail draft left over, or gone from Gmail unexplained. */
const isQuestion = (d: DraftItem) => d.leftover !== null || d.gone;

function failure(err: unknown): string {
	const code = err instanceof ApiError ? err.code : null;
	if (code === 'google_reconnect' || code === 'google_not_connected')
		return 'Google is not connected. Reconnect Google in Settings, then try again.';
	return "Couldn't update the draft. Try again.";
}

/**
 * "Who should get the thank-you?": one of the job's contacts with an email, or someone new
 * (made a contact, linked to the job with the role, and addressed). Used on Today and on the round.
 */
export function RecipientPicker({
	draftId,
	kind,
	contacts,
	disabled = false,
	onDone,
}: {
	draftId: number;
	kind: DraftKind;
	contacts: DraftContact[];
	disabled?: boolean;
	onDone: (d: DraftItem) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [adding, setAdding] = useState(false);
	const [name, setName] = useState('');
	const [email, setEmail] = useState('');
	const [role, setRole] = useState<JobContactRole>('recruiter');
	const id = useId();
	const typo = emailTypo(email);
	const off = disabled || busy;

	async function address(p: Pick<DraftPatch, 'contactId' | 'newContact'>) {
		if (busy) return;
		setBusy(true);
		setError('');
		try {
			onDone(await api.send<DraftItem>('PATCH', `/api/drafts/${draftId}`, p));
		} catch (err) {
			setError(
				p.newContact && err instanceof ApiError && err.status === 400
					? "That email address doesn't look right. Check it and save again."
					: failure(err),
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="grid gap-g8 rounded-md border border-warn/30 bg-warn/10 p-g8 text-body">
			<b className="font-semibold">
				Who should get the {kind === 'thank_you' ? 'thank-you' : 'follow-up'}?
			</b>
			<p className="text-foreground/80 text-small leading-relaxed">
				There's nobody with an email address to send this to yet. Pick someone on the job, or add
				someone.
			</p>
			<div className={cn('grid gap-g8', contacts.length > 0 && 'grid-cols-[minmax(0,1fr)_auto]')}>
				{contacts.length > 0 && (
					<select
						aria-label="Contact"
						className={cn(selectCls, 'min-w-0 bg-background')}
						value=""
						disabled={off}
						onChange={(e) => {
							if (e.target.value) void address({ contactId: Number(e.target.value) });
						}}
					>
						<option value="">Choose a contact…</option>
						{contacts.map((c) => (
							<option key={c.id} value={c.id}>
								{[c.name, roleLabel(c.role), c.email].filter(Boolean).join(' · ')}
							</option>
						))}
					</select>
				)}
				{!adding && (
					<Button
						type="button"
						variant="outline"
						className={btn}
						disabled={off}
						onClick={() => setAdding(true)}
					>
						Add someone
					</Button>
				)}
			</div>
			{adding && (
				<form
					className="grid gap-g8"
					onSubmit={(e) => {
						e.preventDefault();
						void address({ newContact: { name: name.trim(), email: email.trim(), role } });
					}}
				>
					<div className="grid gap-g5">
						<Label htmlFor={`${id}-n`}>Name</Label>
						<Input
							id={`${id}-n`}
							className="h-11 bg-background md:h-9"
							required
							maxLength={200}
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</div>
					<div className="grid gap-g5">
						<Label htmlFor={`${id}-e`}>Email</Label>
						<Input
							id={`${id}-e`}
							type="email"
							className="h-11 bg-background md:h-9"
							required
							maxLength={320}
							value={email}
							onChange={(e) => setEmail(e.target.value)}
						/>
						{typo && (
							<button
								type="button"
								className="min-h-11 text-left text-muted-foreground text-body underline md:min-h-0"
								onClick={() => setEmail(typo)}
							>
								Did you mean {typo}?
							</button>
						)}
					</div>
					<div className="grid gap-g5">
						<Label htmlFor={`${id}-r`}>Role</Label>
						<select
							id={`${id}-r`}
							className={cn(selectCls, 'bg-background')}
							value={role}
							onChange={(e) => setRole(e.target.value as JobContactRole)}
						>
							{Object.entries(ROLE_LABELS).map(([value, label]) => (
								<option key={value} value={value}>
									{label}
								</option>
							))}
						</select>
					</div>
					<div className="grid grid-cols-2 gap-g8">
						<Button type="submit" className={btn} disabled={off || !name.trim() || !email.trim()}>
							Save and address
						</Button>
						<Button
							type="button"
							variant="outline"
							className={btn}
							onClick={() => {
								setAdding(false);
								setError('');
							}}
						>
							Cancel
						</Button>
					</div>
				</form>
			)}
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
		</div>
	);
}

/** Attach the job's approved resume PDF to an open draft, or take it off again. */
export function ResumeToggle({
	d,
	disabled = false,
	onDone,
}: {
	d: DraftItem;
	disabled?: boolean;
	onDone: (d: DraftItem) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	// Attached to text already written: the email doesn't mention it until Redraft or an edit.
	const [justAttached, setJustAttached] = useState(false);

	async function send(method: 'POST' | 'DELETE') {
		if (busy) return;
		setBusy(true);
		setError('');
		try {
			onDone(await api.send<DraftItem>(method, `/api/drafts/${d.id}/attach-resume`));
			setJustAttached(method === 'POST');
		} catch (err) {
			setError(failure(err));
		} finally {
			setBusy(false);
		}
	}

	const can = d.canAttachResume;
	return (
		<div className="grid gap-g5">
			{d.resume ? (
				<div className="flex flex-wrap items-center gap-g8 text-body">
					<span>Resume v{d.resume.n} attached</span>
					<Button
						type="button"
						variant="outline"
						className={btn}
						disabled={disabled || busy}
						onClick={() => void send('DELETE')}
					>
						Remove
					</Button>
					{justAttached && (
						<p className="basis-full text-muted-foreground text-small">
							The email doesn't mention it yet. Redraft writes it again saying it's attached, or add
							a line yourself in Gmail.
						</p>
					)}
				</div>
			) : (
				<>
					<Button
						type="button"
						variant="outline"
						className={cn(btn, 'w-fit')}
						disabled={disabled || busy || !can.ok}
						onClick={() => void send('POST')}
					>
						{can.ok ? `Attach resume v${can.n}` : 'Attach resume'}
					</Button>
					{!can.ok && <p className="text-muted-foreground text-small">{can.reason}</p>}
				</>
			)}
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
		</div>
	);
}

/** The Thank-you / Follow-up badge and where it's from. */
function DraftHead({ d, timeZone }: { d: DraftItem; timeZone: string }) {
	return (
		<>
			<Badge variant="secondary">
				{d.kind === 'thank_you'
					? 'Thank-you'
					: d.followUp
						? `Follow-up ${d.followUp.n} of ${d.followUp.of}`
						: 'Follow-up'}
			</Badge>
			<span className="min-w-0 truncate text-muted-foreground text-body">
				{context(d, timeZone)}
			</span>
		</>
	);
}

/**
 * A question rather than a draft to send: one sent whose Gmail draft is still there (Delete draft
 * or Keep: nothing is deleted without asking), or one gone from Gmail (I sent it or I deleted it).
 */
function QuestionRow({
	d,
	timeZone,
	onGone,
	onAnswered,
	life,
}: {
	d: DraftItem;
	timeZone: string;
	onGone: (id: number) => void;
	/** After their own email was confirmed or not: the list is read again (a No leaves a draft). */
	onAnswered: () => void;
	life: RowLife;
}) {
	const still = useReducedMotion() ?? false;
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');

	type Answer = { label: string; path: string; body?: { yes: boolean } };
	// A question folding away stays shut to clicks until it has gone.
	const shut = busy || life.leaving;
	async function answer(a: Answer) {
		if (shut) return;
		setBusy(true);
		setError('');
		// An answer that closes the question folds it away at once (Yes and No reload the list).
		if (!a.body) life.onFold(d.id);
		try {
			await api.send('POST', `/api/drafts/${d.id}/${a.path}`, a.body);
			if (a.body) onAnswered();
			else onGone(d.id);
		} catch (err) {
			if (!a.body) life.onUnfold(d.id);
			setError(failure(err));
		} finally {
			setBusy(false);
		}
	}

	const on = d.sentOn ? shortDay(d.sentOn) : '';
	const leftover = (question: string): [string, Answer, Answer] => [
		question,
		{ label: 'Delete draft', path: 'delete-draft' },
		{ label: 'Keep', path: 'keep-draft' },
	];
	const own = d.ownEmail;
	const round = d.interview?.round ? ` for Round ${d.interview.round}` : '';
	const [question, yes, no]: [string, Answer, Answer] =
		d.leftover === 'own_confirm' && own
			? [
					`You emailed ${own.to} on ${shortDay(own.sentOn)}: “${own.subject}”. Was that your thank-you${round}?`,
					{ label: 'Yes, that was it', path: 'confirm-own', body: { yes: true } },
					{ label: 'No', path: 'confirm-own', body: { yes: false } },
				]
			: d.gone
				? [
						'Not in Gmail anymore. Sent or deleted?',
						{ label: 'I sent it', path: 'mark-sent' },
						{ label: 'I deleted it', path: 'dismiss' },
					]
				: d.leftover === 'own_sent'
					? leftover(`You sent your own thank-you on ${on}.`)
					: leftover(`Sent on ${on}. The draft is still in Gmail.`);
	return (
		<m.li {...rowProps(life, still)}>
			<div className="flex min-w-0 flex-wrap items-center gap-g8">
				<DraftHead d={d} timeZone={timeZone} />
			</div>
			<p className="font-semibold text-body">{d.subject}</p>
			<p className="text-body">{question}</p>
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
			<div className="grid grid-cols-2 gap-g8">
				<Button type="button" className={btn} disabled={shut} onClick={() => void answer(yes)}>
					{yes.label}
				</Button>
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={shut}
					onClick={() => void answer(no)}
				>
					{no.label}
				</Button>
			</div>
		</m.li>
	);
}

function DraftRow({
	d,
	timeZone,
	onChange,
	onGone,
	life,
}: {
	d: DraftItem;
	timeZone: string;
	onChange: (d: DraftItem) => void;
	onGone: (id: number) => void;
	life: RowLife;
}) {
	const still = useReducedMotion() ?? false;
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [editing, setEditing] = useState(false);
	const [subject, setSubject] = useState(d.subject);
	const [body, setBody] = useState(d.body);
	// Redraft opens a notes box first: what the email should say, kept for later redrafts.
	const [guiding, setGuiding] = useState(false);
	// The email shows three lines; Show full email opens the rest when it is longer than that.
	const [fullBody, setFullBody] = useState(false);
	// Closing it, the email shrinks back before it is clamped to three lines again.
	const [shrinking, setShrinking] = useState(false);
	const [clipped, setClipped] = useState(false);
	const [heights, setHeights] = useState<{ clamped: number; full: number } | null>(null);
	useEffect(() => {
		if (!shrinking) return;
		const t = setTimeout(() => setShrinking(false), still ? 0 : GROW_MS);
		return () => clearTimeout(t);
	}, [shrinking, still]);
	const bodyRef = useRef<HTMLParagraphElement>(null);
	const [notes, setNotes] = useState(d.guidance ?? '');
	// Was the draft changed in Gmail? Looked up when the notes box opens, since Redraft replaces it.
	const [inGmail, setInGmail] = useState<GmailCheck>('idle');

	async function openNotes() {
		setNotes(d.guidance ?? '');
		setGuiding(true);
		if (d.state !== 'in_gmail') return setInGmail('idle');
		setInGmail('checking');
		try {
			const r = await api.get<{ changed: boolean }>(`/api/drafts/${d.id}/gmail-changes`);
			setInGmail(r.changed ? 'changed' : 'same');
		} catch {
			setInGmail('failed');
		}
	}

	async function takeGmailVersion() {
		setBusy(true);
		setError('');
		try {
			onChange(await api.send<DraftItem>('POST', `/api/drafts/${d.id}/use-gmail`));
			setInGmail('synced');
		} catch (err) {
			setError(failure(err));
		} finally {
			setBusy(false);
		}
	}
	const id = useId();
	// A draft folding away stays shut to clicks until it has gone.
	const working = busy || d.working || life.leaving;

	async function patch(p: DraftPatch) {
		setBusy(true);
		setError('');
		try {
			const next = await api.send<DraftItem>('PATCH', `/api/drafts/${d.id}`, p);
			setEditing(false);
			onChange(next);
		} catch (err) {
			setError(failure(err));
		} finally {
			setBusy(false);
		}
	}

	async function act(action: 'redraft' | 'dismiss', guidance?: string) {
		setBusy(true);
		setError('');
		// Dismissing folds the draft away at once; it comes back if that fails.
		if (action === 'dismiss') life.onFold(d.id);
		try {
			await api.send(
				'POST',
				`/api/drafts/${d.id}/${action}`,
				guidance === undefined ? undefined : { guidance },
			);
			if (action === 'dismiss') onGone(d.id);
			else {
				setGuiding(false);
				onChange({
					...d,
					working: true,
					error: null,
					...(guidance === undefined ? {} : { guidance: guidance.trim() || null }),
				});
			}
		} catch (err) {
			if (action === 'dismiss') life.onUnfold(d.id);
			setError(
				action === 'dismiss' && !(err instanceof ApiError && err.code.startsWith('google'))
					? "Couldn't dismiss it. Try again."
					: failure(err),
			);
		} finally {
			setBusy(false);
		}
	}

	const { active, kept } = splitKept(d.issues, d.checkedText, d.notClaims);
	const keep = (term: string, on: boolean) =>
		patch({ notClaims: toggleKept(d.notClaims, d.checkedText, term, on) ?? [] });
	const blocked = d.state === 'blocked';
	// Measured while clamped (and again when the card's width changes): is any of the email hidden?
	// biome-ignore lint/correctness/useExhaustiveDependencies: d.body changes what is measured.
	useLayoutEffect(() => {
		const el = bodyRef.current;
		if (!el || fullBody || shrinking || blocked) return;
		const measure = () => {
			setClipped(el.scrollHeight > el.clientHeight + 1);
			setHeights({ clamped: el.clientHeight, full: el.scrollHeight });
		};
		measure();
		if (typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, [d.body, fullBody, shrinking, blocked]);
	const actions = [
		d.gmailUrl && (
			<Button key="open" asChild className={btn}>
				<a
					href={d.gmailUrl}
					target="_blank"
					rel="noopener noreferrer"
					onClick={() => markOpened(d.id)}
				>
					Open in Gmail <ExternalLinkIcon aria-hidden />
				</a>
			</Button>
		),
		blocked && (
			<Button
				key="edit"
				type="button"
				variant="outline"
				className={btn}
				disabled={working || editing}
				onClick={() => {
					setSubject(d.subject);
					setBody(d.body);
					setEditing(true);
				}}
			>
				Edit
			</Button>
		),
		<Button
			key="redraft"
			type="button"
			variant="outline"
			className={btn}
			disabled={working || guiding}
			title={
				d.state === 'in_gmail'
					? 'Writes it again and replaces the draft in Gmail. If you changed it there, it revises your version.'
					: undefined
			}
			onClick={() => void openNotes()}
		>
			Redraft
		</Button>,
		<Button
			key="dismiss"
			type="button"
			variant="ghost"
			className={cn(btn, 'text-muted-foreground')}
			disabled={busy || life.leaving}
			onClick={() => act('dismiss')}
		>
			Dismiss
		</Button>,
	].filter(Boolean);

	return (
		<m.li {...rowProps(life, still)}>
			<div className="flex min-w-0 flex-wrap items-center gap-g8">
				<DraftHead d={d} timeZone={timeZone} />
				{/* Where it stands blur-crossfades as it changes (a fix lands it in Gmail). */}
				<span className="ml-auto">
					<BlurSwap swapKey={d.state === 'in_gmail' ? 'in' : blocked ? 'blocked' : 'none'}>
						{d.state === 'in_gmail' && (
							<Badge variant="outline" className="border-ok/40 bg-ok/10 text-ok">
								<CheckIcon aria-hidden /> In Gmail
							</Badge>
						)}
						{blocked && (
							<Badge variant="outline" className="border-warn/40 bg-warn/10 text-warn">
								Not in Gmail yet
							</Badge>
						)}
					</BlurSwap>
				</span>
			</div>

			{d.state === 'needs_contact' && (
				<RecipientPicker
					draftId={d.id}
					kind={d.kind}
					contacts={d.contacts}
					disabled={working}
					onDone={onChange}
				/>
			)}

			{d.to && (
				<p className="min-w-0 truncate text-body">
					<span className="text-muted-foreground">To</span> {d.to.name} &lt;{d.to.email}&gt;
				</p>
			)}

			{editing ? (
				<form
					className="grid gap-g8"
					onSubmit={(e) => {
						e.preventDefault();
						void patch({ subject, body });
					}}
				>
					<div className="grid gap-g5">
						<Label htmlFor={`${id}-s`}>Subject</Label>
						<Input
							id={`${id}-s`}
							value={subject}
							maxLength={SUBJECT_MAX}
							onChange={(e) => setSubject(e.target.value)}
						/>
					</div>
					<div className="grid gap-g5">
						<Label htmlFor={`${id}-b`}>Body</Label>
						<Textarea
							id={`${id}-b`}
							value={body}
							rows={6}
							maxLength={BODY_MAX}
							onChange={(e) => setBody(e.target.value)}
						/>
					</div>
					<div className="grid grid-cols-2 gap-g8">
						<Button
							type="submit"
							className={btn}
							disabled={busy || !subject.trim() || !body.trim()}
						>
							Save
						</Button>
						<Button
							type="button"
							variant="outline"
							className={btn}
							onClick={() => setEditing(false)}
						>
							Cancel
						</Button>
					</div>
				</form>
			) : (
				<>
					<p className="font-semibold text-body">{d.subject}</p>
					{/* Show full email grows this same paragraph open, and shrinks it back. */}
					<m.div
						data-expanded={String(fullBody)}
						className="overflow-hidden"
						initial={false}
						animate={
							heights && (clipped || fullBody)
								? { height: fullBody ? heights.full : heights.clamped }
								: undefined
						}
						transition={{ duration: still ? 0 : GROW_MS / 1000, ease: 'easeOut' }}
					>
						<p
							ref={bodyRef}
							id={`${id}-body`}
							className={cn(
								'whitespace-pre-line border-border border-l-2 pl-g8 text-muted-foreground text-body',
								!blocked && !fullBody && !shrinking && 'line-clamp-3',
							)}
						>
							<Marked text={d.body} terms={issueTerms(active)} tone="issue" />
						</p>
					</m.div>
					{!blocked && (clipped || fullBody) && (
						<button
							type="button"
							className="justify-self-start text-primary text-small underline-offset-4 hover:underline"
							aria-expanded={fullBody}
							aria-controls={`${id}-body`}
							onClick={() => {
								if (fullBody) setShrinking(true);
								setFullBody(!fullBody);
							}}
						>
							{fullBody ? 'Show less' : 'Show full email'}
						</button>
					)}
				</>
			)}

			{blocked && (
				<IssueFix
					issues={active}
					free
					ways={{ edit: 'button', remove: false, add: true }}
					kept={kept}
					onKeep={(term) => keep(term, true)}
					onUndo={(term) => keep(term, false)}
				/>
			)}

			{guiding ? (
				<m.form
					// The notes box wipes open where Redraft was tapped.
					initial={still ? false : SHUT}
					animate={OPEN}
					transition={{ duration: GROW_MS / 1000, ease: 'easeOut' }}
					className="grid gap-g8 overflow-hidden"
					onSubmit={(e) => {
						e.preventDefault();
						void act('redraft', notes);
					}}
				>
					<div className="grid gap-g5">
						<Label htmlFor={`${id}-g`}>What should it say?</Label>
						<Textarea
							id={`${id}-g`}
							value={notes}
							rows={4}
							maxLength={GUIDANCE_MAX}
							aria-describedby={`${id}-gh`}
							onChange={(e) => setNotes(e.target.value)}
						/>
						<p id={`${id}-gh`} className="text-muted-foreground text-small">
							Optional. For example: thank Sam for the system design walkthrough, mention the review
							pipeline we discussed, say I'll send the questionnaire by Friday. Your notes are kept
							for later redrafts. If you've edited the draft, Redraft revises your wording instead
							of starting over. The result is fact-checked like any other draft.
						</p>
					</div>
					{d.state === 'in_gmail' && (
						<div className="grid gap-g5 rounded-md border border-warn/40 bg-warn/10 px-g8 py-g5 text-small">
							<p>
								<span className="font-medium">Redraft replaces the draft in Gmail</span> with the
								new version.
							</p>
							{inGmail === 'checking' && (
								<p className="text-muted-foreground" aria-live="polite">
									Checking Gmail for changes…
								</p>
							)}
							{inGmail === 'failed' && (
								<p className="text-muted-foreground">Couldn't check Gmail for changes.</p>
							)}
							{inGmail === 'synced' && (
								<p aria-live="polite">The app now has your Gmail version.</p>
							)}
							{inGmail === 'changed' && (
								<>
									<p role="status">
										You changed this draft in Gmail. Redraft will revise your version using your
										notes. To keep it exactly as it is, cancel; Use Gmail's version brings it into
										the app.
									</p>
									<Button
										type="button"
										variant="outline"
										className={btn}
										disabled={busy}
										onClick={() => void takeGmailVersion()}
									>
										Use Gmail's version
									</Button>
								</>
							)}
						</div>
					)}
					<div className="grid grid-cols-2 gap-g8">
						<Button type="submit" className={btn} disabled={busy}>
							Redraft
						</Button>
						<Button
							type="button"
							variant="outline"
							className={btn}
							onClick={() => {
								setGuiding(false);
								setInGmail('idle');
							}}
						>
							Cancel
						</Button>
					</div>
				</m.form>
			) : (
				d.guidance && (
					<p className="line-clamp-2 text-muted-foreground text-small">
						<span className="font-medium">Your notes:</span> {d.guidance}
					</p>
				)
			)}

			<ResumeToggle d={d} disabled={working} onDone={onChange} />

			{d.working && (
				<p className="text-muted-foreground text-body" aria-live="polite">
					Redrafting…
				</p>
			)}
			{d.error && d.error in GOOGLE_ERRORS ? (
				<p role="alert" className="text-destructive text-body">
					{GOOGLE_ERRORS[d.error]}
				</p>
			) : (
				<LastError error={d.error as AiError | null} />
			)}
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}

			<div
				className={cn(
					'grid grid-cols-2 gap-g8',
					actions.length === 3 && '[&>:first-child]:col-span-2',
				)}
			>
				{actions}
			</div>
		</m.li>
	);
}

/**
 * Today's "Drafts to send" card (spec §8): follow-ups and thank-yous the app drafted. Clean ones
 * are Gmail drafts they open, review and send themselves; the app never sends. A blocked one shows
 * the H1 fixes; one with nobody to send to asks for a contact. Hidden when there is nothing.
 */
export function DraftsCard({
	timeZone = 'America/New_York',
	reload = 0,
}: {
	timeZone?: string;
	/** Changed by the page when Check on open found something: the list is read again. */
	reload?: number;
}) {
	const [drafts, setDrafts] = useState<DraftItem[]>([]);
	const [failed, setFailed] = useState(false);
	const still = useReducedMotion() ?? false;
	// Drafts folding away (dismissed or answered), and ones that just changed: each flashes once.
	const [leaving, setLeaving] = useState<ReadonlySet<number>>(new Set());
	const [pulses, setPulses] = useState<ReadonlySet<number>>(new Set());
	const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
	useEffect(() => {
		const all = timers.current;
		return () => {
			for (const t of all) clearTimeout(t);
		};
	}, []);
	const later = (f: () => void, ms: number) => {
		const t = setTimeout(() => {
			timers.current.delete(t);
			f();
		}, ms);
		timers.current.add(t);
	};
	const toggle = (set: ReadonlySet<number>, id: number, on: boolean) => {
		const next = new Set(set);
		if (on) next.add(id);
		else next.delete(id);
		return next;
	};
	const pulse = (id: number) => {
		setPulses((p) => toggle(p, id, true));
		later(() => setPulses((p) => toggle(p, id, false)), PULSE_MS);
	};
	// A redraft that was running and has landed without an error flashes its draft.
	const wasWorking = useRef(new Set<number>());
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs as the list changes; pulse is stable in effect.
	useEffect(() => {
		for (const d of drafts) if (wasWorking.current.has(d.id) && !d.working && !d.error) pulse(d.id);
		wasWorking.current = new Set(drafts.filter((d) => d.working).map((d) => d.id));
	}, [drafts]);

	const load = useCallback(() => {
		api.get<{ drafts: DraftItem[] }>('/api/drafts?open=1').then(
			(r) => {
				setDrafts(r.drafts);
				setFailed(false);
			},
			() => setFailed(true),
		);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `reload` only triggers a new read.
	useEffect(load, [load, reload]);

	// While a redraft runs in the background, check back until it lands.
	const working = drafts.some((d) => d.working);
	useEffect(() => {
		if (!working) return;
		const t = setInterval(load, POLL_MS);
		return () => clearInterval(t);
	}, [working, load]);

	// Quiet, like the wrap-up list: most days there are none, but a failed load isn't "none".
	if (failed && drafts.length === 0)
		return (
			<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-body">
				Couldn't load your drafts.
				<Button
					type="button"
					variant="link"
					className="h-auto min-h-11 px-g8 py-0 md:min-h-0 md:px-0"
					onClick={load}
				>
					Try again
				</Button>
			</p>
		);
	if (drafts.length === 0) return null;
	const toSend = drafts.filter((d) => !isQuestion(d) && !leaving.has(d.id)).length;
	// Gone for good: it leaves the list once it has finished folding away.
	const gone = (id: number) =>
		later(
			() => {
				setDrafts((list) => list.filter((x) => x.id !== id));
				setLeaving((l) => toggle(l, id, false));
			},
			still ? 0 : GROW_MS,
		);
	const life = (id: number): RowLife => ({
		leaving: leaving.has(id),
		pulsing: pulses.has(id),
		onFold: (i) => setLeaving((l) => toggle(l, i, true)),
		onUnfold: (i) => setLeaving((l) => toggle(l, i, false)),
	});
	return (
		<SectionCard
			title="Drafts to send"
			info="Follow-ups and thank-yous, checked against your profile. Open each in Gmail, review it and send it yourself. Nothing is sent for you."
			meta={toSend ? <BlurSwap swapKey={String(toSend)}>{toSend}</BlurSwap> : undefined}
		>
			<ul className="divide-y divide-border">
				{drafts.map((d) =>
					isQuestion(d) ? (
						<QuestionRow
							key={d.id}
							d={d}
							timeZone={timeZone}
							onGone={gone}
							onAnswered={load}
							life={life(d.id)}
						/>
					) : (
						<DraftRow
							key={d.id}
							d={d}
							timeZone={timeZone}
							onChange={(next) => {
								setDrafts((list) => list.map((x) => (x.id === next.id ? next : x)));
								// A saved change flashes the draft; a redraft flashes when it lands.
								if (next.working) load();
								else pulse(next.id);
							}}
							onGone={gone}
							life={life(d.id)}
						/>
					),
				)}
			</ul>
		</SectionCard>
	);
}
