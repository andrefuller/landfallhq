import { cn } from 'cn';
import { MailIcon } from 'lucide-react';
import { m, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { Link } from 'react-router';
import { BlurSwap } from '@/components/blur-swap';
import { CompanyLogo } from '@/components/CompanyLogo';
import { selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { foldMotion, OPEN, pulseClass, SHUT, usePulses } from '@/lib/fold';
import { GROW_MS } from '@/lib/motion-timing';
import type { InterviewRow, TodayResponse } from '../../../shared/api';
import { markOpened, shortDay } from '../drafts/DraftsCard';
import { kindLabel } from './InterviewForm';

type Round = TodayResponse['interviews'][number];

/**
 * A round's outcome or thank-you changed: the page reloads. `leaveOnAnswer`: the round leaves the
 * list once it has an outcome (How did it go?), so it folds away as it's answered.
 */
type Props = {
	i: Round;
	when: string;
	href: string;
	onChanged: () => Promise<unknown>;
	leaveOnAnswer?: boolean;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const OUTCOME_CHIP: Partial<Record<InterviewRow['outcome'], string>> = {
	passed: 'bg-ok/15 text-ok',
	rejected: 'bg-destructive/15 text-destructive',
};

/** Where the round's thank-you is, in a few words; null when there is none. */
function thankYouLine(t: Round['thankYou']) {
	if (!t) return null;
	if (t.confirmOwn)
		return `Did your email on ${shortDay(t.confirmOwn)} thank them? Answer in Drafts to send`;
	if (t.state === 'in_gmail' && t.gone)
		return 'Thank-you not in Gmail anymore. Sent or deleted? Answer in Drafts to send';
	if (t.state === 'in_gmail')
		return (
			<>
				Thank-you in Gmail ·{' '}
				{t.gmailUrl ? (
					<a
						href={t.gmailUrl}
						target="_blank"
						rel="noreferrer"
						onClick={() => markOpened(t.draftId)}
						className="inline-flex min-h-11 items-center underline md:min-h-0"
					>
						Open
					</a>
				) : (
					'Open it in Gmail'
				)}
			</>
		);
	if (t.state === 'needs_contact') return 'Thank-you needs someone to send to';
	if (t.state === 'blocked') return 'Thank-you blocked: fix it in Drafts to send';
	return 'Thank-you sent';
}

/** The PATCH answer: when the round was the job's last pending one, the Rejected status to offer. */
type OutcomeSaved = { askReject?: number | null };

/** Sets a round's outcome: the Rejected status to offer when it rejected the job's last pending round. */
export async function saveOutcome(id: number, outcome: string): Promise<number | null> {
	const r = await api.send<OutcomeSaved>('PATCH', `/api/interviews/${id}`, { outcome });
	return outcome === 'rejected' ? (r?.askReject ?? null) : null;
}

/** "Mark the job as Rejected too?" after its last pending round was rejected. Only asks. */
export function RejectJobAsk({
	jobId,
	statusId,
	onDone,
}: {
	jobId: number;
	statusId: number;
	/** Answered either way: the page reloads. */
	onDone: () => Promise<unknown>;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	async function answer(yes: boolean) {
		setBusy(true);
		setError('');
		try {
			if (yes) await api.send('POST', `/api/jobs/${jobId}/status`, { statusId });
			await onDone();
		} catch {
			setError("Couldn't move the job. Try again.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="flex flex-wrap items-center gap-g8 text-body">
			<span className="text-foreground">Mark the job as Rejected too?</span>
			<Button
				type="button"
				variant="outline"
				className="h-11 md:h-8"
				disabled={busy}
				onClick={() => void answer(true)}
			>
				Mark as Rejected
			</Button>
			<Button
				type="button"
				variant="ghost"
				className="h-11 md:h-8"
				disabled={busy}
				onClick={() => void answer(false)}
			>
				Not now
			</Button>
			{error && (
				<p role="alert" className="basis-full text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

/**
 * A round that is over (or already has its outcome), under "Earlier today": muted, with what's left
 * to do after it — the outcome, and the thank-you — in place of the prep brief.
 */
export function EarlierRound({ i, when, href, onChanged, leaveOnAnswer = false }: Props) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [askReject, setAskReject] = useState<number | null>(null);
	const still = useReducedMotion() ?? false;
	// The outcome just picked shows at once, before the server answers; it goes back if that fails.
	const [picked, setPicked] = useState<Round['outcome'] | null>(null);
	// Answered under How did it go?: folding away.
	const [out, setOut] = useState(false);
	const { pulsing, pulse } = usePulses<number>();

	/** Folds the round away, then reloads the page that no longer lists it. */
	async function leave() {
		setOut(true);
		await wait(still ? 0 : GROW_MS);
		await onChanged();
	}

	async function run(f: () => Promise<unknown>, failed: string, reload = true, undo?: () => void) {
		if (busy) return;
		setBusy(true);
		setError('');
		try {
			await f();
			if (reload) await onChanged();
		} catch (err) {
			undo?.();
			// Drafted meanwhile (the mail check, or another tab): show where it is.
			if (err instanceof ApiError && err.code === 'already_drafted') await onChanged();
			else setError(failed);
		} finally {
			setBusy(false);
		}
	}

	// Rejected, while the question about the job is open (the page reloads once it's answered).
	const outcome = askReject !== null ? 'rejected' : (picked ?? i.outcome);
	const chip = OUTCOME_CHIP[outcome];
	const ty = thankYouLine(i.thankYou ?? null);
	const tyKey = i.thankYou
		? [i.thankYou.state, i.thankYou.gone, i.thankYou.confirmOwn].join(' ')
		: 'none';
	return (
		<m.li
			{...foldMotion(out, still)}
			data-pulse={pulsing(i.id) ? 'ok' : undefined}
			className={cn(
				'flex flex-wrap gap-g13 overflow-hidden border-b border-border bg-muted/40 px-g21 py-g13 last:border-b-0 md:flex-nowrap',
				pulsing(i.id) && pulseClass,
			)}
		>
			<span className="opacity-60">
				<CompanyLogo name={i.job.company} logoUrl={i.job.logoUrl} />
			</span>
			<div className="min-w-0 flex-1 text-body text-muted-foreground [overflow-wrap:anywhere]">
				<Link to={href} className="group block min-h-11 rounded-sm">
					<b className="block font-semibold group-hover:underline">
						{when} · Round {i.round} · {kindLabel(i.kind)}
					</b>
					<span className="block">
						{i.job.company} · {i.job.title}
					</span>
					{i.askedFor && <span className="block">They asked for: {i.askedFor}</span>}
				</Link>
				<span className="mt-g5 flex flex-wrap items-center gap-g8 text-small">
					{chip ? (
						<span className={cn('rounded-full px-g8 py-g3 font-medium', chip)}>
							{outcome === 'passed' ? 'Passed' : 'Rejected'}
						</span>
					) : (
						<select
							aria-label={`Outcome of ${i.job.company} round ${i.round}`}
							className={cn(selectCls, 'h-11 w-auto text-small md:h-8')}
							value={picked ?? i.outcome}
							disabled={busy || out}
							onChange={(e) => {
								const value = e.target.value as Round['outcome'];
								setPicked(value);
								// Under How did it go? an answer folds the round away at once (Rejected may ask first).
								const folding = !!leaveOnAnswer && value !== 'pending' && value !== 'rejected';
								if (folding) setOut(true);
								void run(
									async () => {
										const [ask] = await Promise.all([
											saveOutcome(i.id, value),
											folding ? wait(still ? 0 : GROW_MS) : null,
										]);
										// The question stays on screen: a past round leaves Today once reloaded.
										if (ask !== null) setAskReject(ask);
										else if (leaveOnAnswer && !folding) await leave();
										else {
											await onChanged();
											if (!folding) pulse(i.id);
										}
										setPicked(null);
									},
									"Couldn't save the outcome. Try again.",
									false,
									() => {
										setPicked(null);
										setOut(false);
									},
								);
							}}
						>
							<option value="pending">Outcome?</option>
							<option value="passed">Passed</option>
							<option value="rejected">Rejected</option>
							<option value="cancelled">Cancelled</option>
						</select>
					)}
					{/* Where the thank-you stands blur-crossfades as it moves on. */}
					<BlurSwap swapKey={tyKey}>
						<span>{ty ?? 'No thank-you yet'}</span>
					</BlurSwap>
				</span>
				{askReject !== null && (
					<m.div
						// The question wipes open under the outcome.
						initial={still ? false : SHUT}
						animate={OPEN}
						transition={{ duration: GROW_MS / 1000, ease: 'easeOut' }}
						className="mt-g5 overflow-hidden"
					>
						<RejectJobAsk
							jobId={i.jobId}
							statusId={askReject}
							onDone={async () => {
								if (leaveOnAnswer) await leave();
								else {
									await onChanged();
									pulse(i.id);
								}
								setAskReject(null);
							}}
						/>
					</m.div>
				)}
				{error && (
					<p role="alert" className="mt-g5 text-destructive text-body">
						{error}
					</p>
				)}
			</div>
			{!ty && outcome !== 'rejected' && (
				<Button
					type="button"
					variant="outline"
					className="h-11 shrink-0 basis-full self-center md:h-9 md:basis-auto"
					disabled={busy}
					onClick={() =>
						void run(
							async () => {
								await api.send('POST', `/api/interviews/${i.id}/thank-you`, {});
								await onChanged();
								// Drafted: the round flashes as its thank-you line moves on.
								pulse(i.id);
							},
							"Couldn't draft the thank-you. Try again.",
							false,
						)
					}
				>
					<MailIcon aria-hidden /> {busy ? 'Drafting…' : 'Draft thank-you'}
				</Button>
			)}
		</m.li>
	);
}
