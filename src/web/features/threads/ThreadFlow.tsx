import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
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
import type { ThreadApplied, ThreadReview, ThreadStored } from '../../../shared/thread';
import { ThreadReviewSheet } from './ThreadReview';

/** The server's cap on a pasted thread. */
const MAX_THREAD = 30_000;

type Phase =
	| { kind: 'text'; failed: boolean | 'too_long' }
	| { kind: 'reading' }
	| { kind: 'review'; review: ThreadReview }
	| { kind: 'stored'; text: string; jobId: number; subject: string }
	| { kind: 'no_key'; text: string; badKey: boolean };

/**
 * Paste a thread → the AI reads it → they review the proposals → saved. Opened from a contact
 * or a job, that record is the default match. Afterwards it opens the job, else the contact.
 */
export function ThreadFlow({
	initialText = '',
	contactId,
	jobId,
	onDone,
	onClose,
}: {
	initialText?: string;
	contactId?: number;
	jobId?: number;
	onDone: (applied: ThreadApplied) => void;
	/** Closes whatever holds the flow (used when a link leaves it). */
	onClose?: () => void;
}) {
	const navigate = useNavigate();
	const [text, setText] = useState(initialText);
	const [phase, setPhase] = useState<Phase>(
		initialText.trim() ? { kind: 'reading' } : { kind: 'text', failed: false },
	);
	const started = useRef(false);

	async function read(value: string, force = false) {
		if (value.trim().length > MAX_THREAD) return setPhase({ kind: 'text', failed: 'too_long' });
		setPhase({ kind: 'reading' });
		try {
			const res = await api.send<ThreadReview | ThreadStored>('POST', '/api/paste/thread', {
				text: value.trim(),
				...(force ? { force: true } : {}),
				...(contactId !== undefined ? { contactId } : {}),
				...(jobId !== undefined ? { jobId } : {}),
			});
			if ('stored' in res)
				setPhase({
					kind: 'stored',
					text: value,
					jobId: res.stored.jobId,
					subject: res.stored.subject,
				});
			else setPhase({ kind: 'review', review: res });
		} catch (err) {
			const apiErr = err instanceof ApiError ? err : null;
			const keyMsg = apiErr ? aiErrorMessage(apiErr) : null;
			setPhase(
				keyMsg
					? { kind: 'no_key', text: keyMsg.text, badKey: apiErr?.code === 'ai_bad_key' }
					: { kind: 'text', failed: true },
			);
		}
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once per opening; `started` guards StrictMode's second pass
	useEffect(() => {
		if (!initialText.trim() || started.current) return;
		started.current = true;
		void read(initialText);
	}, []);

	function applied(a: ThreadApplied) {
		if (a.jobId !== null) navigate(`/pipeline?job=${a.jobId}`);
		else if (a.contactId !== null) navigate(`/contacts?contact=${a.contactId}`);
		onDone(a);
	}

	if (phase.kind === 'reading')
		return (
			<p role="status" className="text-body text-muted-foreground">
				Reading the thread…
			</p>
		);
	if (phase.kind === 'no_key')
		return (
			<p className="text-body">
				<Link to="/settings/ai" onClick={onClose} className="underline">
					{phase.text}
				</Link>
				{phase.badKey ? '.' : ' to read threads for you.'}
			</p>
		);
	if (phase.kind === 'stored') {
		const { text: pasted, jobId: storedJobId, subject } = phase;
		return (
			<div className="grid gap-g13">
				<p role="status" className="text-body">
					This email is already in the app
				</p>
				{subject && <p className="text-body text-muted-foreground">{subject}</p>}
				<div className="flex flex-wrap gap-g8">
					<Button
						className="h-11 md:h-9"
						onClick={() => {
							navigate(`/pipeline?job=${storedJobId}`);
							onClose?.();
						}}
					>
						Open it
					</Button>
					<Button variant="outline" className="h-11 md:h-9" onClick={() => void read(pasted, true)}>
						Paste anyway
					</Button>
				</div>
			</div>
		);
	}
	if (phase.kind === 'review')
		return (
			<>
				<p role="status" className="text-body text-muted-foreground">
					Review what was found, then save.
				</p>
				<ThreadReviewSheet
					review={phase.review}
					onApplied={applied}
					onClose={() => setPhase({ kind: 'text', failed: false })}
				/>
			</>
		);

	return (
		<form
			className="grid gap-g13"
			onSubmit={(e) => {
				e.preventDefault();
				if (text.trim()) void read(text);
			}}
		>
			<p className="text-body">
				{phase.failed === 'too_long'
					? 'That thread is too long. Paste at most 30,000 characters.'
					: phase.failed
						? "Couldn't read that thread. Try again."
						: 'Paste an email thread, a LinkedIn message or call notes'}
			</p>
			<Textarea
				aria-label="Thread text"
				rows={8}
				maxLength={MAX_THREAD}
				value={text}
				onChange={(e) => setText(e.target.value)}
			/>
			<Button type="submit" className="h-11 w-fit md:h-9" disabled={!text.trim()}>
				Read
			</Button>
		</form>
	);
}

/** "Paste a thread" from a contact's or a job's panel; that record is the default match. */
export function PasteThreadDialog({
	open,
	contactId,
	jobId,
	onOpenChange,
	onDone,
}: {
	open: boolean;
	contactId?: number;
	jobId?: number;
	onOpenChange: (open: boolean) => void;
	onDone: (applied: ThreadApplied) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>Paste a thread</DialogTitle>
					<DialogDescription>Nothing is saved until you confirm.</DialogDescription>
				</DialogHeader>
				{open && (
					<ThreadFlow
						contactId={contactId}
						jobId={jobId}
						onClose={() => onOpenChange(false)}
						onDone={(a) => {
							onOpenChange(false);
							onDone(a);
						}}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
