import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import type { InterviewRow } from '../../../shared/api';
import { kindLabel } from './InterviewForm';

const btn = 'h-11 md:h-9';

/**
 * Delete one interview round for good, after saying what goes with it. The server removes the
 * round, its prep brief and its unconfirmed DOL suggestions, deletes the event the app put in
 * Google Calendar, leaves a recruiter's invite alone, and renumbers the other rounds.
 */
export function DeleteRoundDialog({
	open,
	round,
	onOpenChange,
	onDeleted,
}: {
	open: boolean;
	round: InterviewRow;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}) {
	const listId = useId();
	const dol = useDol().enabled;
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const appEvent = !!round.calendarEventId && round.calendarOwned === true;
	const invite = !!round.calendarEventId && round.calendarOwned === false;

	async function remove() {
		setBusy(true);
		setError('');
		try {
			await api.send('DELETE', `/api/interviews/${round.id}`);
			setBusy(false);
			onDeleted();
		} catch {
			setBusy(false);
			setError("Couldn't delete this round. Try again.");
		}
	}

	return (
		<Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Delete round ${round.round} · ${kindLabel(round.kind)}?`}</DialogTitle>
					<DialogDescription>This can't be undone.</DialogDescription>
				</DialogHeader>
				<div className="grid gap-g8 text-body">
					<p id={listId} className="font-medium">
						Deleted
					</p>
					<ul aria-labelledby={listId} className="list-disc space-y-g5 pl-g21">
						<li>The round, with its prep notes and prep brief</li>
						{appEvent && <li>The event the app added to Google Calendar, removed from Calendar</li>}
						{dol && <li>DOL suggestions for this round you haven't confirmed</li>}
					</ul>
					<p className="text-muted-foreground">
						{invite && "The recruiter's invite stays in your calendar. "}
						{dol
							? 'Logged DOL entries stay in your DOL log, and the other rounds are renumbered by date. '
							: 'The other rounds are renumbered by date. '}
						To keep it in the job's history, set it to Cancelled instead.
					</p>
				</div>
				{error && (
					<p role="alert" className="text-destructive text-body">
						{error}
					</p>
				)}
				<DialogFooter>
					<Button
						variant="outline"
						className={btn}
						disabled={busy}
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button
						variant="destructive"
						className={btn}
						disabled={busy}
						onClick={() => void remove()}
					>
						{busy ? 'Deleting…' : 'Delete round'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
