import { useEffect, useId, useState } from 'react';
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
import type { JobDeletion } from '../../../shared/api';

const btn = 'h-11 md:h-9';
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The lines under "Deleted": the job itself, then only what this job has. */
function goneLines(d: JobDeletion, dol: boolean): string[] {
	return [
		'The job, with its notes, fit score, status history and contact links',
		d.interviews > 0 && many(d.interviews, 'interview'),
		d.calendarEvents > 0 &&
			`${many(d.calendarEvents, 'event')} the app added to Google Calendar, removed from Calendar`,
		d.applications > 0 && many(d.applications, 'application'),
		d.offer && 'Its offer details',
		d.documents > 0 && `${many(d.documents, 'tailored document')}, every version`,
		d.pdfs > 0 && many(d.pdfs, 'PDF'),
		d.gmailDrafts > 0 && `${many(d.gmailDrafts, 'Gmail draft')} the app made, deleted from Gmail`,
		d.drafts > d.gmailDrafts &&
			`${many(d.drafts - d.gmailDrafts, 'other follow-up or thank-you draft')} kept only in the app`,
		dol &&
			d.dolSuggested > 0 &&
			many(
				d.dolSuggested,
				"DOL suggestion you haven't confirmed",
				"DOL suggestions you haven't confirmed",
			),
	].filter((l): l is string => typeof l === 'string');
}

/** Delete a job for good, after showing what goes with it and what stays. */
export function DeleteJobDialog({
	open,
	jobId,
	name,
	onOpenChange,
	onDeleted,
}: {
	open: boolean;
	jobId: number;
	/** "Staff Engineer at Acme" */
	name: string;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}) {
	const listId = useId();
	const dol = useDol().enabled;
	const [what, setWhat] = useState<JobDeletion | null>(null);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!open) return;
		let live = true;
		setWhat(null);
		setError('');
		api.get<JobDeletion>(`/api/jobs/${jobId}/deletion`).then(
			(d) => live && setWhat(d),
			() => live && setError("Couldn't check what this deletes. Close this and try again."),
		);
		return () => {
			live = false;
		};
	}, [open, jobId]);

	async function remove() {
		setBusy(true);
		setError('');
		try {
			await api.send('DELETE', `/api/jobs/${jobId}`);
			onDeleted();
		} catch {
			setBusy(false);
			setError("Couldn't delete this job. Try again.");
		}
	}

	return (
		<Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Delete ${name}?`}</DialogTitle>
					<DialogDescription>This can't be undone.</DialogDescription>
				</DialogHeader>
				{what && (
					<div className="grid gap-g8 text-body">
						<p id={listId} className="font-medium">
							Deleted
						</p>
						<ul aria-labelledby={listId} className="list-disc space-y-g5 pl-g21">
							{goneLines(what, dol).map((l) => (
								<li key={l}>{l}</li>
							))}
						</ul>
						<p className="text-muted-foreground">
							Contacts, their emails and calls, tasks and mail stay; they're just no longer linked
							to this job.
							{dol &&
								what.dolKept > 0 &&
								` ${many(what.dolKept, 'logged DOL entry', 'logged DOL entries')} ${what.dolKept === 1 ? 'stays' : 'stay'} in your DOL log.`}
						</p>
					</div>
				)}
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
						disabled={busy || !what}
						onClick={() => void remove()}
					>
						{busy ? 'Deleting…' : 'Delete job'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
