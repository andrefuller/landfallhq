import { ExternalLinkIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SectionCard } from '@/components/section-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { getGoogleStatus } from '@/lib/shared-read';
import type { EmailCard as Card, PendingItem } from '../../../shared/mail';
import { EmailCard } from './EmailCard';
import { gmailThreadUrl } from './itemText';
import { MailProgressLine, useMailProgress } from './MailProgress';
import { JobLine, MailSource } from './MailSource';

/**
 * A reply attached to a job that no AI has read yet: no Confirm or Dismiss. One the app gave up
 * reading after repeated failures says so, with Open in Gmail and Got it.
 */
function PendingRow({
	m,
	timeZone,
	ollamaReady,
	onGone,
}: {
	m: PendingItem;
	timeZone: string;
	ollamaReady: boolean;
	onGone: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const gotIt = () => {
		setBusy(true);
		setError('');
		api.send('POST', `/api/mail/${m.id}/got-it`).then(onGone, () => {
			setBusy(false);
			setError("Couldn't close it. Try again.");
		});
	};
	return (
		<li className="grid gap-g8 px-g21 py-g13">
			<div className="flex min-w-0 items-center gap-g8">
				<div className="min-w-0 flex-1">
					<JobLine job={m.job} />
				</div>
				{m.failed ? (
					<Badge
						variant="outline"
						className="border-destructive/40 bg-destructive/10 text-destructive"
					>
						Couldn't read this email
					</Badge>
				) : (
					!ollamaReady && (
						<Badge variant="outline" className="border-warn/40 bg-warn/10 text-warn">
							Needs Ollama
						</Badge>
					)
				)}
			</div>
			<MailSource mail={m} timeZone={timeZone} />
			{m.failed ? (
				<>
					<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-small">
						<span>The app tried three times and stopped. Read it in Gmail and update the job.</span>
						<a
							href={gmailThreadUrl(m.threadId)}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex min-h-11 items-center gap-g5 text-primary underline md:min-h-0"
						>
							Open in Gmail <ExternalLinkIcon className="size-3" aria-hidden />
						</a>
					</p>
					{error && (
						<p role="alert" className="text-destructive text-body">
							{error}
						</p>
					)}
					<div className="flex">
						<Button type="button" className="h-11 md:h-9" disabled={busy} onClick={gotIt}>
							Got it
						</Button>
					</div>
				</>
			) : (
				<p className="text-muted-foreground text-small">
					{ollamaReady
						? 'Attached to the job, but not read yet. The next mail check reads it.'
						: 'Attached to the job, but not read yet. Start Ollama and the next mail check reads it.'}
				</p>
			)}
		</li>
	);
}

/**
 * Today's "From your email" card (spec §5): one card per email, with what the app did for it and
 * what waits for their OK, and replies still waiting on Ollama. Shows the mail check's progress
 * while it runs. Hidden when there is nothing to show.
 *
 * With `jobId` it is the job panel's open items: only that job's emails with something waiting
 * (or playing the offer moment), and its replies not read yet. `onChanged` follows any change a
 * card makes; `onSettling` says whether one plays the offer moment; a new `refresh` reloads.
 */
export function FromEmailCard({
	timeZone,
	jobId,
	refresh,
	onChanged,
	onSettling,
}: {
	timeZone: string;
	jobId?: number;
	refresh?: number;
	onChanged?: () => void;
	onSettling?: (playing: boolean) => void;
}) {
	const [cards, setCards] = useState<Card[] | null>(null);
	const [pending, setPending] = useState<PendingItem[]>([]);
	const [ollamaReady, setOllamaReady] = useState(true);
	const [notice, setNotice] = useState('');
	const [failed, setFailed] = useState(false);

	// Cards playing the offer moment (or showing its follow-up): a confirm handled their email, so a
	// reload (a finished mail check, another card gone stale) no longer lists them. They stay, in
	// place, until Later or the offer is saved, like the job panel's settling proposals.
	const settling = useRef(new Set<number>());

	const load = useCallback(() => {
		api.get<{ cards: Card[] }>('/api/mail/cards').then(
			(r) => {
				setFailed(false);
				setCards((prev) => {
					const next = [...(r.cards ?? [])];
					(prev ?? []).forEach((c, i) => {
						if (settling.current.has(c.mail.id) && !next.some((n) => n.mail.id === c.mail.id))
							next.splice(Math.min(i, next.length), 0, c);
					});
					return next;
				});
			},
			() => setFailed(true),
		);
		api.get<{ messages: PendingItem[] }>('/api/mail/pending').then(
			(r) => setPending(r.messages ?? []),
			() => {},
		);
		getGoogleStatus().then(
			// Not known yet (null) is not "down": Needs Ollama shows only once a ping failed.
			(s) => setOllamaReady(s.ollamaReady !== false),
			() => {},
		);
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new `refresh` asks for a reload.
	useEffect(load, [load, refresh]);
	const { progress } = useMailProgress(load);

	const forJob = jobId !== undefined;
	const shown = (cards ?? []).filter(
		(c) => !forJob || (c.job.id === jobId && (c.ask.length > 0 || settling.current.has(c.mail.id))),
	);
	const unread = pending.filter((m) => !forJob || m.jobId === jobId);
	const waiting = shown.reduce((n, c) => n + c.ask.length, 0);
	const checking = !forJob && progress?.running === true && progress.kind === 'check';
	if (shown.length === 0 && unread.length === 0 && !checking && !notice) {
		if (!failed) return null;
		// Quiet, like the wrap-up list: most days nothing waits here, but a failed load isn't "nothing".
		const line = (
			<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-body">
				Couldn't load replies from your email.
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
		return forJob ? <div className="mx-g21 mb-g13">{line}</div> : line;
	}

	const section = (
		<SectionCard
			title="From your email"
			info="Replies from companies in your pipeline. The app logs what is safe and undoable on its own; anything else waits for your OK."
			meta={waiting > 0 ? `${waiting} to confirm` : undefined}
		>
			<MailProgressLine progress={progress} />
			{notice && (
				<div role="status" className="flex items-start gap-g8 px-g21 py-g13 text-body">
					<p className="min-w-0 flex-1">{notice}</p>
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label="Dismiss this message"
						className="size-11 md:size-8"
						onClick={() => setNotice('')}
					>
						<XIcon aria-hidden />
					</Button>
				</div>
			)}
			{shown.length + unread.length > 0 && (
				<ul className="divide-y divide-border">
					{shown.map((c) => (
						<EmailCard
							key={c.mail.id}
							card={c}
							timeZone={timeZone}
							onSettling={() => {
								settling.current.add(c.mail.id);
								onSettling?.(true);
							}}
							onChange={(next, note) => {
								if (!next && settling.current.delete(c.mail.id)) onSettling?.(false);
								setCards((list) =>
									(list ?? []).flatMap((x) => (x.mail.id !== c.mail.id ? [x] : next ? [next] : [])),
								);
								setNotice(note ?? '');
								onChanged?.();
							}}
							onStale={load}
						/>
					))}
					{unread.map((m) => (
						<PendingRow
							key={m.id}
							m={m}
							timeZone={timeZone}
							ollamaReady={ollamaReady}
							onGone={() => setPending((list) => list.filter((x) => x.id !== m.id))}
						/>
					))}
				</ul>
			)}
		</SectionCard>
	);
	return forJob ? <div className="mx-g21 mb-g13">{section}</div> : section;
}
