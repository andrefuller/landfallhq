import { cn } from 'cn';
import { CircleAlertIcon, CircleCheckIcon, LoaderCircleIcon } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { WorkingBanner } from '@/components/working-banner';
import { useElapsed } from '@/lib/use-elapsed';
import { importLabel, useImportJob } from './import-job';

/** Profile page: what is being read, an indeterminate bar, and seconds so far. */
export function ImportBanner() {
	const { job } = useImportJob();
	const reading = job?.phase === 'reading' ? job : null;
	if (!reading) return null;
	return (
		<div className="mt-g21">
			<WorkingBanner
				title={`Reading ${reading.fileName}…`}
				label={`Importing ${reading.fileName}`}
				startedAt={reading.startedAt}
				detail={
					<>
						{reading.endpoint === 'resume' &&
							'The AI is reading it, which usually takes 15 to 30 seconds. '}
						You can leave this page; a notice shows when it's ready to review.
					</>
				}
			/>
		</div>
	);
}

/**
 * Every page but Profile: a pill above the phone tab bar (beside the sidebar on desktop) while a
 * file is read, then "ready — Review" or "failed — View", linking to Profile. The live region is
 * always mounted so screen readers announce the change from reading to ready.
 */
export function ImportPill() {
	const { job } = useImportJob();
	const { pathname } = useLocation();
	const show = job && pathname !== '/profile' ? job : null;
	const seconds = useElapsed(show?.phase === 'reading' ? show.startedAt : null);
	return (
		<div
			role="status"
			className="pointer-events-none fixed inset-x-0 bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+5rem)] z-40 flex justify-center md:inset-x-auto md:bottom-4 md:left-18"
		>
			{show && (
				<Link
					to="/profile"
					className="pointer-events-auto flex min-h-11 items-center gap-g8 rounded-full border bg-card/95 px-g21 text-body shadow-lg backdrop-blur"
				>
					{show.phase === 'reading' && (
						<>
							<LoaderCircleIcon
								aria-hidden
								className="size-4 shrink-0 text-primary motion-safe:animate-spin"
							/>
							Reading {importLabel(show.endpoint).toLowerCase()}…
							<span aria-hidden className="text-muted-foreground tabular-nums">
								{seconds} s
							</span>
						</>
					)}
					{show.phase === 'ready' && (
						<>
							<CircleCheckIcon aria-hidden className="size-4 shrink-0 text-ok" />
							{importLabel(show.endpoint)} ready —{' '}
							<span className="font-medium text-primary">Review</span>
						</>
					)}
					{show.phase === 'failed' && (
						<>
							<CircleAlertIcon aria-hidden className="size-4 shrink-0 text-destructive" />
							Import failed — <span className="font-medium text-primary">View</span>
						</>
					)}
				</Link>
			)}
		</div>
	);
}

/** A dot on the Profile nav item (and the phone More button, where Profile lives). */
export function ImportDot() {
	const { job } = useImportJob();
	if (!job) return null;
	return (
		<span
			aria-hidden
			data-testid="import-dot"
			className={cn(
				'absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-background',
				job.phase === 'reading' && 'bg-primary motion-safe:animate-pulse',
				job.phase === 'ready' && 'bg-ok',
				job.phase === 'failed' && 'bg-destructive',
			)}
		/>
	);
}

/** Beside Profile in the phone More sheet: where the import stands, in words. */
export function ImportNavNote() {
	const { job } = useImportJob();
	if (!job) return null;
	const text = {
		reading: 'Reading…',
		ready: 'Ready to review',
		failed: 'Import failed',
	}[job.phase];
	return (
		<span
			className={cn(
				'ml-auto text-body',
				job.phase === 'ready'
					? 'text-ok'
					: job.phase === 'failed'
						? 'text-destructive'
						: 'text-muted-foreground',
			)}
		>
			{text}
		</span>
	);
}
