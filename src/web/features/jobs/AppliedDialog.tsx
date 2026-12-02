import { useState } from 'react';
import { Link } from 'react-router';
import { selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import type { JobListItem, Ws5Method } from '../../../shared/api';
import { WS5_METHODS } from '../../../shared/api-values';
import { todayIn } from '../../../shared/dates';

const defaultMethod = (job: JobListItem): Ws5Method =>
	job.applyMethod === 'email' ? 'Email' : 'Web site';

type Phase = 'form' | 'sending' | 'done' | 'already';

export function AppliedDialog({
	job,
	timeZone,
	onClose,
	onDone,
	pins,
	standardShown,
	title = 'I applied',
	onStale,
}: {
	job: JobListItem;
	timeZone: string;
	onClose: () => void;
	onDone: () => void;
	/** The versions sent (the Apply tab's "I submitted it"). */
	pins?: { resume: number; cover?: number; answers?: number };
	/** The standard answers Apply showed (no answers version pinned); the server checks them. */
	standardShown?: { label: string; text: string }[];
	/** The dialog title and its submit button: "I applied", or "I submitted it" from Apply. */
	title?: string;
	/** The pinned versions are no longer valid: the caller reloads what it showed. */
	onStale?: () => void;
}) {
	const dol = useDol().enabled;
	const today = todayIn(timeZone);
	const [date, setDate] = useState(today);
	const [method, setMethod] = useState<Ws5Method>(defaultMethod(job));
	const [contactInfo, setContactInfo] = useState(job.applyTarget ?? '');
	const [phase, setPhase] = useState<Phase>('form');
	const [error, setError] = useState('');

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		if (phase === 'sending') return;
		setPhase('sending');
		setError('');
		try {
			await api.send('POST', `/api/jobs/${job.id}/applied`, {
				date,
				method,
				...(contactInfo ? { contactInfo } : {}),
				...(pins ? { pins } : {}),
				...(pins && standardShown ? { standardShown } : {}),
			});
			setPhase('done');
			onDone();
		} catch (err) {
			if (err instanceof ApiError && err.code === 'already_applied') {
				setPhase('already');
				onDone();
			} else if (err instanceof ApiError && err.code === 'bad_pin') {
				setPhase('form');
				setError('Something changed since you opened this. Reload and try again.');
				onStale?.();
			} else {
				setPhase('form');
				setError("Couldn't save that. Check the date and try again.");
			}
		}
	}

	const finished = phase === 'done' || phase === 'already';
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>
						{job.title} at {job.company.name}
					</DialogDescription>
				</DialogHeader>
				{finished ? (
					<div className="grid gap-g21">
						<p role="status">
							{phase === 'done'
								? dol
									? 'Logged for DOL'
									: 'Marked as applied'
								: 'Already marked as applied'}
						</p>
						<DialogFooter>
							{phase === 'done' && dol && (
								<Button asChild variant="outline" className="h-11 md:h-9">
									<Link to="/dol">View DOL log</Link>
								</Button>
							)}
							<Button className="h-11 md:h-9" onClick={onClose}>
								Close
							</Button>
						</DialogFooter>
					</div>
				) : (
					<form onSubmit={submit} className="grid gap-g21">
						<div className="grid gap-g8">
							<Label htmlFor="applied-date">Date applied</Label>
							<Input
								id="applied-date"
								type="date"
								className="h-11 md:h-9"
								value={date}
								max={today}
								required
								onChange={(e) => setDate(e.target.value)}
							/>
						</div>
						<div className="grid gap-g8">
							<Label htmlFor="applied-method">Method</Label>
							<select
								id="applied-method"
								className={selectCls}
								value={method}
								onChange={(e) => setMethod(e.target.value as Ws5Method)}
							>
								{WS5_METHODS.map((m) => (
									<option key={m} value={m}>
										{m}
									</option>
								))}
							</select>
						</div>
						<div className="grid gap-g8">
							<Label htmlFor="applied-contact">Contact info</Label>
							<Input
								id="applied-contact"
								className="h-11 md:h-9"
								maxLength={500}
								value={contactInfo}
								onChange={(e) => setContactInfo(e.target.value)}
							/>
						</div>
						{error && (
							<p role="alert" className="text-body text-destructive">
								{error}
							</p>
						)}
						<DialogFooter>
							<Button type="button" variant="outline" className="h-11 md:h-9" onClick={onClose}>
								Cancel
							</Button>
							<Button type="submit" className="h-11 md:h-9" disabled={phase === 'sending' || !date}>
								{title}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}
