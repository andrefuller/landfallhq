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
import type { JobListItem, OfferPatch } from '../../../shared/api';
import { OfferForm, offerSaveError } from './OfferForm';

const MAX_SHOWN = 8;

/**
 * Add an offer: pick the job (unless one is given), then fill in the form. Jobs that already have
 * an offer aren't offered.
 */
export function AddOfferDialog({
	job,
	takenJobIds = [],
	onClose,
	onSaved,
}: {
	/** The job the offer is for, when the caller already knows it (the job panel). */
	job?: { id: number; label: string };
	/** Jobs that already have an offer. */
	takenJobIds?: number[];
	onClose: () => void;
	/** With the new offer's id. */
	onSaved: (id: number) => void;
}) {
	const [picked, setPicked] = useState<{ id: number; label: string } | null>(job ?? null);
	const [jobs, setJobs] = useState<JobListItem[]>([]);
	const [typed, setTyped] = useState('');
	const [error, setError] = useState('');

	useEffect(() => {
		if (job) return;
		let live = true;
		api.get<{ jobs: JobListItem[] }>('/api/jobs').then(
			(r) => live && setJobs(r.jobs),
			() => live && setError("Couldn't load your jobs. Close this and try again."),
		);
		return () => {
			live = false;
		};
	}, [job]);

	if (picked)
		return (
			<OfferForm
				mode="offer"
				jobLabel={picked.label}
				onCancel={onClose}
				onSave={async (body: OfferPatch) => {
					let created: { id: number };
					try {
						created = await api.send<{ id: number }>('POST', '/api/offers', {
							kind: 'offer',
							jobId: picked.id,
							...body,
						});
					} catch (err) {
						throw offerSaveError(err, 'offer');
					}
					onSaved(created.id);
				}}
			/>
		);

	const shown = typed.trim()
		? jobs
				.filter((j) => !takenJobIds.includes(j.id))
				.filter((j) => textMatches([j.title, j.company.name], typed))
				.slice(0, MAX_SHOWN)
		: [];

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Add offer</DialogTitle>
					<DialogDescription>Pick the job this offer is for.</DialogDescription>
				</DialogHeader>
				<Input
					aria-label="Search jobs"
					placeholder="Job or company"
					className="h-11 md:h-9"
					autoFocus
					value={typed}
					onChange={(e) => setTyped(e.target.value)}
				/>
				{typed.trim() && shown.length === 0 && (
					<p className="text-muted-foreground text-body">Nothing matches.</p>
				)}
				{shown.length > 0 && (
					<ul className="grid gap-g5">
						{shown.map((j) => (
							<li key={j.id}>
								<Button
									type="button"
									variant="ghost"
									className="h-auto min-h-11 w-full justify-start text-left md:min-h-9"
									onClick={() => setPicked({ id: j.id, label: `${j.title} at ${j.company.name}` })}
								>
									<span className="min-w-0 flex-1">
										<span className="block truncate">{j.title}</span>
										<span className="block truncate text-muted-foreground text-small">
											{j.company.name}
										</span>
									</span>
								</Button>
							</li>
						))}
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
