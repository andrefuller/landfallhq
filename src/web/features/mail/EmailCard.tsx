import { cn } from 'cn';
import { CheckIcon, ExternalLinkIcon } from 'lucide-react';
import { m, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { CompanyLogo } from '@/components/CompanyLogo';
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
import { ApiError, api } from '@/lib/api';
import { foldMotion, OPEN, pulseClass, SHUT } from '@/lib/fold';
import { GROW_MS } from '@/lib/motion-timing';
import type { InterviewKind } from '../../../shared/api';
import { INTERVIEW_KIND_LABELS } from '../../../shared/api-values';
import type { EmailCard as Card, ProposalItem } from '../../../shared/mail';
import { claimOfferMoment, OfferMoment } from '../moments/OfferMoment';
import { AskItem, type Edit, problem } from './AskItem';
import { doneLine, gmailThreadUrl, slot, timeOf } from './itemText';
import { mailDay } from './MailSource';

const btn = 'h-11 md:h-9';
const NO_UNDO = 'This was confirmed before the app could undo it; change it by hand.';

const errorCode = (err: unknown) => (err instanceof ApiError ? (err.code as string) : null);

/**
 * One email on Today (spec §5): the email, what the app already did for it (Done for you, each
 * with Undo), and what waits for their OK (Your OK: ticked, editable, one Confirm).
 * `onChange` gets the card as it now stands, or null when it leaves Today (with a notice to show).
 * `onStale` asks the list to reload when the server says the card has moved on. `onSettling`
 * says the card is playing the offer moment: the list keeps it until `onChange(null)`, even when
 * a reload no longer lists it (the confirm handled the email).
 */
export function EmailCard({
	card,
	timeZone,
	onChange,
	onStale,
	onSettling,
	leaving = false,
	pulsing = false,
	onFold,
	onUnfold,
}: {
	card: Card;
	timeZone: string;
	onChange: (next: Card | null, notice?: string) => void;
	onStale: () => void;
	onSettling?: () => void;
	/** Closed: folding away before the server answers. */
	leaving?: boolean;
	/** Just changed (an undo, made automatic): flashes once. */
	pulsing?: boolean;
	onFold?: () => void;
	/** Closing it failed: it grows back. */
	onUnfold?: () => void;
}) {
	const still = useReducedMotion() ?? false;
	const { mail, job, round, done, ask } = card;
	const [off, setOff] = useState<Set<number>>(new Set());
	const [edits, setEdits] = useState<Record<number, Edit>>({});
	const [tucked, setTucked] = useState(false);
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	// A card folding away stays shut to clicks until it has gone.
	const locked = busy || leaving;
	// Review was pressed: Your OK wipes open where the tucked line was.
	const [reviewed, setReviewed] = useState(false);
	const [error, setError] = useState('');
	// Confirming "Mark as Offer" plays Flag raised here; the card leaves after the follow-up.
	const [offerMoment, setOfferMoment] = useState(false);

	const ticked = ask.filter((p) => !off.has(p.id));
	const blocked = ticked.map((p) => problem(p, edits[p.id] ?? {})).find(Boolean) ?? null;

	/** Runs one request with the card locked; a 409 other than `no_undo` means the card is stale. */
	async function run(what: string, go: () => Promise<void>, failed?: () => void) {
		setBusy(true);
		setError('');
		try {
			await go();
		} catch (err) {
			failed?.();
			const code = errorCode(err);
			if (code === 'no_undo') setError(NO_UNDO);
			else if (code === 'conflict') onStale();
			else setError(`Couldn't ${what}. Try again.`);
		} finally {
			setBusy(false);
		}
	}

	const edit = (id: number, patch: Edit) =>
		setEdits((all) => {
			const next = { ...all[id], ...patch };
			for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
			return { ...all, [id]: next };
		});

	const undo = (p: ProposalItem) =>
		run('undo it', async () => {
			try {
				await api.send('POST', `/api/proposals/${p.id}/undo`);
			} catch (err) {
				if (errorCode(err) !== 'conflict') throw err;
				// Already undone elsewhere: the line goes either way.
			}
			const rest = done.filter((d) => d.id !== p.id);
			// Unlinked from its round: the header no longer names it.
			onChange(
				p.kind === 'link_round'
					? { ...card, done: rest, round: null, mail: { ...mail, interviewId: null } }
					: { ...card, done: rest },
			);
		});

	const automatic = (p: ProposalItem) =>
		run('make that automatic', async () => {
			onChange(
				await api.send<Card>(
					'POST',
					`/api/proposals/${p.id}/automatic`,
					edits[p.id] && Object.keys(edits[p.id] as Edit).length > 0
						? { payload: edits[p.id] }
						: undefined,
				),
			);
		});

	const confirm = () =>
		run('confirm', async () => {
			const items = ticked.map((p) => {
				const e = edits[p.id];
				return e && Object.keys(e).length > 0 ? { id: p.id, payload: e } : { id: p.id };
			});
			await api.send('POST', `/api/mail/${mail.id}/confirm`, { items });
			const offer = ticked.find((p) => p.kind === 'status' && p.payload.statusRole === 'offer');
			if (offer && claimOfferMoment(offer)) {
				onSettling?.();
				setOfferMoment(true);
			} else onChange(null);
		});

	// Closing the email folds it away at once; it grows back if that fails.
	const leave = (path: 'got-it' | 'done') => {
		onFold?.();
		return run(
			'close it',
			async () => {
				await api.send('POST', `/api/mail/${mail.id}/${path}`);
				onChange(null);
			},
			onUnfold,
		);
	};

	const notThisJob = () =>
		run('move it', async () => {
			const r = await api.send<{ ok: true; notUndone: number[] }>(
				'POST',
				`/api/mail/${mail.id}/not-this-job`,
			);
			setAsking(false);
			const n = r.notUndone.length;
			onChange(
				null,
				n > 0
					? `Moved to Unmatched. ${n} ${n === 1 ? "item couldn't" : "items couldn't"} be undone because ${n === 1 ? 'it was' : 'they were'} confirmed before the app could undo them; change ${n === 1 ? 'it' : 'them'} by hand.`
					: undefined,
			);
		});

	const roundAt = round && timeOf(round.startsAt);
	const roundLine = round
		? [
				round.round ? `Round ${round.round}` : 'Round',
				INTERVIEW_KIND_LABELS[round.kind as InterviewKind],
				roundAt && slot(roundAt, timeZone),
			]
				.filter(Boolean)
				.join(' · ')
		: null;

	if (offerMoment)
		return (
			<m.li {...foldMotion(leaving, still)} className="overflow-hidden px-g21 py-g13">
				<OfferMoment
					job={{ id: job.id, title: job.title, company: job.company }}
					onClose={() => onChange(null)}
				>
					<div className="flex min-w-0 items-center gap-g8 text-body">
						<CompanyLogo name={job.company} logoUrl={job.logoUrl} />
						<span className="min-w-0 truncate">
							<b className="font-semibold">{job.company}</b>{' '}
							<span className="text-muted-foreground">· {job.title}</span>
						</span>
					</div>
					<p className="font-medium text-body">{mail.subject || '(no subject)'}</p>
				</OfferMoment>
			</m.li>
		);

	return (
		<m.li
			{...foldMotion(leaving, still)}
			data-pulse={pulsing ? 'ok' : undefined}
			className={cn('grid gap-g5 overflow-hidden py-g13', pulsing && pulseClass)}
		>
			<div className="grid gap-g5 px-g21">
				<div className="flex min-w-0 items-center gap-g8 text-body">
					<CompanyLogo name={job.company} logoUrl={job.logoUrl} />
					<span className="min-w-0 truncate">
						<b className="font-semibold">{job.company}</b>{' '}
						<span className="text-muted-foreground">· {job.title}</span>
					</span>
				</div>
				{roundLine && <p className="text-muted-foreground text-small">{roundLine}</p>}
				<p className="font-medium text-body">{mail.subject || '(no subject)'}</p>
				<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-small">
					<span className="min-w-0 [overflow-wrap:anywhere]">
						{mail.fromName || mail.fromEmail} · {mailDay(mail.date, timeZone)}
					</span>
					<a
						href={gmailThreadUrl(mail.threadId)}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex min-h-11 items-center gap-g5 text-primary underline md:min-h-0"
					>
						Open in Gmail <ExternalLinkIcon className="size-3" aria-hidden />
					</a>
				</p>
				{mail.summary && <p className="text-body">{mail.summary}</p>}
			</div>

			<div className="mt-g8 flex items-center gap-g8 px-g21">
				<h3 className="font-semibold text-muted-foreground text-small uppercase tracking-wide">
					Done for you
				</h3>
				<Badge variant="outline" className="border-ok/40 bg-ok/10 text-ok">
					automatic
				</Badge>
			</div>
			<ul>
				<DoneRow
					what={`Logged the email on ${job.company}, from ${mail.fromName || mail.fromEmail}`}
					why="It's attached to this job."
					action={
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="h-11 md:h-8"
							disabled={locked}
							onClick={() => setAsking(true)}
						>
							Not this job
						</Button>
					}
				/>
				{done.map((p) => {
					const { what, why } = doneLine(p, round?.round ?? null, timeZone);
					return (
						<DoneRow
							key={p.id}
							what={what}
							why={why}
							action={
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="h-11 md:h-8"
									aria-label={`Undo: ${what}`}
									disabled={locked}
									onClick={() => void undo(p)}
								>
									Undo
								</Button>
							}
						/>
					);
				})}
			</ul>

			{ask.length > 0 &&
				(tucked ? (
					<div className="flex items-center gap-g13 px-g21 pt-g8 text-body">
						<span>{ask.length} waiting for your OK</span>
						<Button
							type="button"
							variant="outline"
							className={btn}
							onClick={() => {
								setReviewed(true);
								setTucked(false);
							}}
						>
							Review
						</Button>
					</div>
				) : (
					<m.div
						className="grid gap-g5 overflow-hidden"
						initial={reviewed && !still ? SHUT : false}
						animate={OPEN}
						transition={{ duration: GROW_MS / 1000, ease: 'easeOut' }}
					>
						<div className="mt-g8 flex items-center gap-g8 px-g21">
							<h3 className="font-semibold text-muted-foreground text-small uppercase tracking-wide">
								Your OK
							</h3>
							<Badge variant="outline" className="border-primary/40 bg-primary/10 text-primary">
								tick and confirm
							</Badge>
						</div>
						{ask.map((p) => (
							<AskItem
								key={p.id}
								p={p}
								timeZone={timeZone}
								ticked={!off.has(p.id)}
								edit={edits[p.id] ?? {}}
								busy={busy}
								onTick={(on) =>
									setOff((s) => {
										const next = new Set(s);
										if (on) next.delete(p.id);
										else next.add(p.id);
										return next;
									})
								}
								onEdit={(patch) => edit(p.id, patch)}
								onAutomatic={() => void automatic(p)}
							/>
						))}
					</m.div>
				))}

			{error && !asking && (
				<p role="alert" className="px-g21 pt-g5 text-destructive text-body">
					{error}
				</p>
			)}
			{!tucked && ask.length > 0 && blocked && ticked.length > 0 && (
				<p className="px-g21 pt-g5 text-muted-foreground text-small">{blocked}</p>
			)}

			{ask.length === 0 ? (
				<div className="flex px-g21 pt-g8">
					<Button
						type="button"
						className={btn}
						disabled={locked}
						onClick={() => void leave('got-it')}
					>
						Got it
					</Button>
				</div>
			) : (
				!tucked && (
					<div className="mt-g5 flex flex-wrap items-center gap-g8 border-border border-t px-g21 pt-g13">
						<Button
							type="button"
							// Outlined: Today's filled buttons are for thank-you notes and calendar invites.
							variant="outline"
							className={btn}
							disabled={locked || ticked.length === 0 || blocked !== null}
							onClick={() => void confirm()}
						>
							Confirm {ticked.length}
						</Button>
						<Button type="button" variant="outline" className={btn} onClick={() => setTucked(true)}>
							Not now
						</Button>
						<Button
							type="button"
							variant="ghost"
							className={`${btn} md:ml-auto`}
							disabled={locked}
							onClick={() => void leave('done')}
						>
							Nothing else to do with this email
						</Button>
					</div>
				)
			)}

			<Dialog open={asking} onOpenChange={(o) => !busy && setAsking(o)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Not this job?</DialogTitle>
						<DialogDescription>
							This undoes what the app did for this email, takes it out of {job.company}'s activity
							and dismisses what waits for your OK. The email goes to Unmatched so you can attach it
							to the right job.
						</DialogDescription>
					</DialogHeader>
					{error && (
						<p role="alert" className="text-destructive text-body">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							className={btn}
							disabled={locked}
							onClick={() => setAsking(false)}
						>
							Cancel
						</Button>
						<Button
							type="button"
							variant="destructive"
							className={btn}
							disabled={locked}
							onClick={() => void notThisJob()}
						>
							Undo and move to Unmatched
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</m.li>
	);
}

function DoneRow({ what, why, action }: { what: string; why?: string; action: React.ReactNode }) {
	return (
		<li className="flex items-start gap-g13 px-g21 py-g5 text-body">
			<CheckIcon className="mt-g3 size-4 shrink-0 text-ok" aria-hidden />
			<div className="min-w-0 flex-1">
				<p>{what}</p>
				{why && <p className="text-muted-foreground text-small">{why}</p>}
			</div>
			<div className="shrink-0">{action}</div>
		</li>
	);
}
