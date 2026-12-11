import { useEffect, useState } from 'react';
import { selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { ApiError, api } from '@/lib/api';
import { getContacts } from '@/lib/shared-read';
import type { ContactListItem, InteractionRow, JobListItem } from '../../../shared/api';

const LOAD_FAILED = "Couldn't load your jobs and people. Close this and try again.";

/** Change which person and job an activity entry is about; its date and text stay as they are. */
export function EditActivityDialog({
	entry,
	title,
	onOpenChange,
	onSaved,
}: {
	/** The entry being changed; null keeps the dialog closed. */
	entry: InteractionRow | null;
	/** How the entry reads in the list, e.g. "Phone · inbound, Dec 4". */
	title: string;
	onOpenChange: (open: boolean) => void;
	onSaved: () => void;
}) {
	// null until loaded: the selects mount once both lists are in, so their defaults stick.
	const [jobs, setJobs] = useState<JobListItem[] | null>(null);
	const [people, setPeople] = useState<ContactListItem[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const open = entry !== null;

	useEffect(() => {
		if (!open) return;
		let live = true;
		setError('');
		setBusy(false);
		setJobs(null);
		setPeople(null);
		api.get<{ jobs: JobListItem[] }>('/api/jobs').then(
			(r) => live && setJobs(r.jobs),
			() => live && setError(LOAD_FAILED),
		);
		getContacts().then(
			(contacts) => live && setPeople(contacts),
			() => live && setError(LOAD_FAILED),
		);
		return () => {
			live = false;
		};
	}, [open]);

	if (!entry) return null;

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!entry) return;
		const f = new FormData(e.currentTarget);
		const id = (name: string) => {
			const v = String(f.get(name) ?? '');
			return v === '' ? null : Number(v);
		};
		const contactId = id('contactId');
		const jobId = id('jobId');
		if (contactId === null && jobId === null)
			return setError('Pick a person or a job, so the entry still shows somewhere.');
		setBusy(true);
		setError('');
		try {
			await api.send('PATCH', `/api/interactions/${entry.id}`, { contactId, jobId });
			onSaved();
		} catch (err) {
			setBusy(false);
			setError(
				err instanceof ApiError && (err.code as string) === 'dol_tied'
					? "This is tied to a DOL entry, so its person and job can't change. Change that entry on the DOL page."
					: "Couldn't save. Try again.",
			);
		}
	}

	return (
		<Dialog open onOpenChange={(o) => !busy && onOpenChange(o)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Change person or job: ${title}`}</DialogTitle>
					<DialogDescription>Its date and what it says stay the same.</DialogDescription>
				</DialogHeader>
				{jobs && people && (
					<form onSubmit={submit} className="grid gap-g13">
						<div className="grid gap-g8">
							<Label htmlFor="ea-contact">Person</Label>
							<select
								id="ea-contact"
								name="contactId"
								className={selectCls}
								defaultValue={entry.contactId ?? ''}
								disabled={busy}
							>
								<option value="">No person</option>
								{people.map((p) => (
									<option key={p.id} value={p.id}>
										{p.company ? `${p.name} · ${p.company}` : p.name}
									</option>
								))}
							</select>
						</div>
						<div className="grid gap-g8">
							<Label htmlFor="ea-job">Job</Label>
							<select
								id="ea-job"
								name="jobId"
								className={selectCls}
								defaultValue={entry.jobId ?? ''}
								disabled={busy}
							>
								<option value="">No job</option>
								{jobs.map((j) => (
									<option key={j.id} value={j.id}>
										{`${j.title} · ${j.company.name}`}
									</option>
								))}
							</select>
						</div>
						<Button type="submit" className="h-11 w-fit md:h-9" disabled={busy}>
							{busy ? 'Saving…' : 'Save'}
						</Button>
					</form>
				)}
				{error && (
					<p role="alert" className="text-destructive text-body">
						{error}
					</p>
				)}
			</DialogContent>
		</Dialog>
	);
}
