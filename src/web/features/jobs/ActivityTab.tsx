// A job's Activity tab: its emails, calls and meetings, status changes and recent email actions.
import {
	ArrowDownLeftIcon,
	ArrowUpRightIcon,
	ExternalLinkIcon,
	PaperclipIcon,
	Trash2Icon,
} from 'lucide-react';
import { m } from 'motion/react';
import { useState } from 'react';
import { capitalize, shortDate } from '@/components/form';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { foldMotion, useFold } from '@/lib/fold';
import type { InterviewRow, JobDetail, StatusRow } from '../../../shared/api';
import { CHANNEL_LABELS } from '../../../shared/api-values';
import { dateIn } from '../../../shared/dates';
import type { ProposalItem } from '../../../shared/mail';
import { doneLine, gmailThreadUrl } from '../mail/itemText';

const _btn = 'h-11 md:h-9';

type ActivityItem = {
	key: string;
	date: string;
	order: number;
	title: string;
	body?: string;
	mail?: {
		inbound: boolean;
		summary: string | null;
		threadId: string;
		attachments: string[] | null;
		deleted: boolean;
	};
	/** An item the app did from an email: its proposal, and the email's subject. */
	undoId?: number;
	/** An activity entry (an email, call, meeting or note): it can be deleted. */
	interactionId?: number;
	source?: string;
};

const interviewId = (p: ProposalItem) =>
	p.kind === 'link_round' || p.kind === 'person_round' || p.kind === 'prep'
		? p.payload.interviewId
		: null;

/** Mail items show in Activity for a week from when they were done. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const NO_UNDO = 'This was confirmed before the app could undo it; change it by hand.';

export function Activity({
	job,
	statuses,
	timeZone,
	recent,
	interviews,
	onUndone,
	onDeleted,
}: {
	job: JobDetail;
	statuses: StatusRow[];
	timeZone: string;
	recent: ProposalItem[];
	interviews: InterviewRow[];
	onUndone: () => void;
	/** An activity entry was deleted: reload the job. */
	onDeleted: () => void;
}) {
	// Undone or deleted entries fold away at once, and come back if the server says no.
	const { leaving, fold, unfold, still } = useFold<string>();
	const [undoError, setUndoError] = useState<{ id: number; text: string } | null>(null);
	async function undo(id: number) {
		setUndoError(null);
		fold(`p${id}`);
		try {
			await api.send('POST', `/api/proposals/${id}/undo`);
			onUndone();
		} catch (err) {
			const code = err instanceof ApiError ? (err.code as string) : null;
			if (code === 'conflict') onUndone();
			else {
				unfold(`p${id}`);
				setUndoError({
					id,
					text: code === 'no_undo' ? NO_UNDO : "Couldn't undo it. Try again.",
				});
			}
		}
	}
	const [deleteError, setDeleteError] = useState<{ id: number; text: string } | null>(null);
	async function remove(it: ActivityItem) {
		const id = it.interactionId;
		if (id === undefined) return;
		const what = `${it.title}, ${shortDate(it.date)}`;
		if (!window.confirm(`Delete “${what}” from Activity? This can't be undone.`)) return;
		setDeleteError(null);
		fold(it.key);
		try {
			await api.send('DELETE', `/api/interactions/${id}`);
			onDeleted();
		} catch (err) {
			const code = err instanceof ApiError ? (err.code as string) : null;
			if (code === 'not_found') onDeleted();
			else {
				unfold(it.key);
				setDeleteError({
					id,
					text:
						code === 'dol_logged'
							? 'This is logged for DOL. Delete that row on the DOL page first.'
							: "Couldn't delete it. Try again.",
				});
			}
		}
	}
	const now = Date.now();
	const label = (id: number) => statuses.find((s) => s.id === id)?.label;
	const contactName = (id: number | null) => job.contacts.find((c) => c.id === id)?.name;
	const items: ActivityItem[] = [
		...job.interactions.map((i): ActivityItem => {
			const base = { key: `i${i.id}`, date: i.date, order: i.createdAt, interactionId: i.id };
			// Email from Gmail: who it was from or to, the subject, and a link to the thread.
			if (i.mail) {
				const inbound = i.direction !== 'outbound';
				const who = inbound
					? contactName(i.contactId) || i.mail.fromName || i.mail.fromEmail
					: contactName(i.contactId);
				return {
					...base,
					title: inbound ? `Email from ${who}` : who ? `You emailed ${who}` : 'You emailed',
					body: i.summary,
					mail: {
						inbound,
						summary: i.mail.summary,
						threadId: i.mail.threadId,
						attachments: i.mail.attachments,
						deleted: i.mail.deletedFromGmail === true,
					},
				};
			}
			return {
				...base,
				title:
					(i.channel ? CHANNEL_LABELS[i.channel] : capitalize(i.kind)) +
					(i.direction ? ` · ${i.direction}` : ''),
				body: i.nextSteps ? `${i.summary}\nNext: ${i.nextSteps}` : i.summary,
			};
		}),
		...job.history.map((h) => ({
			key: `h${h.id}`,
			date: dateIn(new Date(h.at).toISOString(), timeZone),
			order: h.at,
			title: label(h.toStatusId) ? `Moved to ${label(h.toStatusId)}` : 'Status changed',
		})),
		...recent
			.filter((p) => now - (p.decidedAt ?? p.createdAt) <= RECENT_MS)
			.map((p): ActivityItem => {
				const { what, why } = doneLine(
					p,
					interviewId(p) === null
						? null
						: (interviews.find((i) => i.id === interviewId(p))?.round ?? null),
					timeZone,
				);
				return {
					key: `p${p.id}`,
					date: dateIn(new Date(p.decidedAt ?? p.createdAt).toISOString(), timeZone),
					order: p.decidedAt ?? p.createdAt,
					title: what,
					body: why,
					undoId: p.id,
					source: p.mail.subject,
				};
			}),
	].sort((a, b) => b.date.localeCompare(a.date) || b.order - a.order);

	if (items.length === 0)
		return <p className="text-body text-muted-foreground">No activity yet.</p>;
	return (
		<ol className="grid gap-g13 border-t border-border pt-g13">
			{items.map((it) => {
				const Arrow = it.mail?.inbound ? ArrowDownLeftIcon : ArrowUpRightIcon;
				const out = leaving.has(it.key);
				return (
					<m.li key={it.key} {...foldMotion(out, still)} className="flex gap-g8 overflow-hidden">
						{it.mail && (
							<Arrow
								className="mt-g21 size-4 shrink-0 text-muted-foreground"
								aria-label={it.mail.inbound ? 'Received' : 'Sent'}
							/>
						)}
						<div className="grid min-w-0 gap-g3">
							<span className="text-small text-muted-foreground">{shortDate(it.date)}</span>
							<b className="text-body font-semibold">{it.title}</b>
							{it.body && (
								<p className="text-body whitespace-pre-line [overflow-wrap:anywhere]">{it.body}</p>
							)}
							{it.source !== undefined && (
								<p className="text-small text-muted-foreground">From the email: {it.source}</p>
							)}
							{it.undoId !== undefined && (
								<>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										className="h-11 w-fit md:h-8"
										aria-label={`Undo: ${it.title}`}
										// Leaving: out of reach (inert does it in browsers, this in tests too).
										disabled={out}
										onClick={() => void undo(it.undoId as number)}
									>
										Undo
									</Button>
									{undoError?.id === it.undoId && (
										<p role="alert" className="text-destructive text-body">
											{undoError.text}
										</p>
									)}
								</>
							)}
							{it.mail?.summary && (
								<p className="text-small text-muted-foreground">{it.mail.summary}</p>
							)}
							{/* Its attachments once checked; an email not checked yet (null) says nothing. */}
							{it.mail?.attachments && it.mail.attachments.length > 0 && (
								<ul aria-label="Attachments" className="flex flex-wrap gap-g5 text-small">
									{it.mail.attachments.map((name, i) => (
										<li
											// biome-ignore lint/suspicious/noArrayIndexKey: two files may share a name; the order is the email's
											key={`${i}-${name}`}
											className="inline-flex min-w-0 items-center gap-g3 rounded-md border border-border px-g5 [overflow-wrap:anywhere]"
										>
											<PaperclipIcon className="size-3.5 shrink-0" aria-hidden />
											{name}
										</li>
									))}
								</ul>
							)}
							{it.mail?.attachments?.length === 0 && (
								<p className="text-small text-muted-foreground">No attachments</p>
							)}
							{/* Deleted is not "none": what went with it can't be known any more. */}
							{it.mail?.deleted && (
								<p className="text-small text-muted-foreground">Deleted from Gmail</p>
							)}
							{it.mail && !it.mail.deleted && (
								<a
									href={gmailThreadUrl(it.mail.threadId)}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex min-h-11 w-fit items-center gap-g5 text-primary text-body underline md:min-h-0"
								>
									Open in Gmail <ExternalLinkIcon className="size-3.5" aria-hidden />
								</a>
							)}
							{it.interactionId !== undefined && (
								<>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										className="h-11 w-fit text-muted-foreground md:h-8"
										aria-label={`Delete: ${it.title}, ${shortDate(it.date)}`}
										disabled={out}
										onClick={() => void remove(it)}
									>
										<Trash2Icon aria-hidden /> Delete
									</Button>
									{deleteError?.id === it.interactionId && (
										<p role="alert" className="text-destructive text-body">
											{deleteError.text}
										</p>
									)}
								</>
							)}
						</div>
					</m.li>
				);
			})}
		</ol>
	);
}
