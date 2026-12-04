import { pulseClass } from '@/lib/fold';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * What a form's save says beside its button: a confirmation that flashes once as it appears (the
 * pulse plays on mount, so each save that lands flashes again), or what went wrong.
 */
export function SaveNote({
	state,
	saved = 'Saved',
	failed,
}: {
	state: SaveState;
	saved?: string;
	/** For forms that show their own error elsewhere, leave it out. */
	failed?: string;
}) {
	if (state === 'saved')
		return (
			<span
				role="status"
				data-pulse="ok"
				className={`rounded-md px-g5 text-body text-muted-foreground ${pulseClass}`}
			>
				{saved}
			</span>
		);
	if (state === 'error' && failed)
		return (
			<span role="alert" className="text-body text-destructive">
				{failed}
			</span>
		);
	return null;
}
