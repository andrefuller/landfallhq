import { BriefcaseIcon, UserIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { textMatches } from '@/lib/chips';
import { getContacts } from '@/lib/shared-read';
import type { ContactListItem, JobListItem, TaskRow } from '../../../shared/api';

const MAX_SHOWN = 8;

/** One place a task can go: a job or a person. */
type Place = { kind: 'job' | 'person'; id: number; label: string; sub: string };

function places(jobs: JobListItem[], people: ContactListItem[], task: TaskRow): Place[] {
	return [
		...jobs
			.filter((j) => j.id !== task.jobId)
			.map((j) => ({ kind: 'job' as const, id: j.id, label: j.title, sub: j.company.name })),
		...people
			.filter((p) => p.id !== task.contactId)
			.map((p) => ({ kind: 'person' as const, id: p.id, label: p.name, sub: p.company ?? '' })),
	];
}

/** Move a whole task to one job or one person; the old link is cleared (the server does it). */
export function MoveTaskDialog({
	task,
	onOpenChange,
	onMoved,
}: {
	/** The task being moved; null keeps the dialog closed. */
	task: TaskRow | null;
	onOpenChange: (open: boolean) => void;
	onMoved: () => void;
}) {
	const [jobs, setJobs] = useState<JobListItem[]>([]);
	const [people, setPeople] = useState<ContactListItem[]>([]);
	const [typed, setTyped] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const open = task !== null;

	useEffect(() => {
		if (!open) return;
		let live = true;
		setTyped('');
		setError('');
		setBusy(false);
		api.get<{ jobs: JobListItem[] }>('/api/jobs').then(
			(r) => live && setJobs(r.jobs),
			() => live && setError("Couldn't load your jobs and people. Close this and try again."),
		);
		getContacts().then(
			(contacts) => live && setPeople(contacts),
			() => live && setError("Couldn't load your jobs and people. Close this and try again."),
		);
		return () => {
			live = false;
		};
	}, [open]);

	if (!task) return null;
	const shown = typed.trim()
		? places(jobs, people, task)
				.filter((p) => textMatches([p.label, p.sub], typed))
				.slice(0, MAX_SHOWN)
		: [];

	async function move(p: Place) {
		if (!task) return;
		setBusy(true);
		setError('');
		try {
			await api.send(
				'PATCH',
				`/api/tasks/${task.id}`,
				p.kind === 'job' ? { jobId: p.id, contactId: null } : { jobId: null, contactId: p.id },
			);
			onMoved();
		} catch {
			setBusy(false);
			setError("Couldn't move this task. Try again.");
		}
	}

	return (
		<Dialog open onOpenChange={(o) => !busy && onOpenChange(o)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Move "${task.title}"`}</DialogTitle>
					<DialogDescription>
						Pick a job or a person. The task moves there and leaves where it is now.
					</DialogDescription>
				</DialogHeader>
				<Input
					aria-label="Search jobs and people"
					placeholder="Job, company or person"
					className="h-11 md:h-9"
					autoFocus
					value={typed}
					disabled={busy}
					onChange={(e) => setTyped(e.target.value)}
				/>
				{typed.trim() && shown.length === 0 && (
					<p className="text-muted-foreground text-body">Nothing matches.</p>
				)}
				{shown.length > 0 && (
					<ul className="grid gap-g5">
						{shown.map((p) => {
							const Icon = p.kind === 'job' ? BriefcaseIcon : UserIcon;
							return (
								<li key={`${p.kind}${p.id}`}>
									<Button
										type="button"
										variant="ghost"
										className="h-auto min-h-11 w-full justify-start gap-g13 text-left md:min-h-9"
										disabled={busy}
										onClick={() => void move(p)}
									>
										<Icon
											className="size-4 shrink-0"
											aria-label={p.kind === 'job' ? 'Job' : 'Person'}
										/>
										<span className="min-w-0 flex-1">
											<span className="block truncate">{p.label}</span>
											{p.sub && (
												<span className="block truncate text-muted-foreground text-small">
													{p.sub}
												</span>
											)}
										</span>
									</Button>
								</li>
							);
						})}
					</ul>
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
