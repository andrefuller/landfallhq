import { Button } from '@/components/ui/button';

/**
 * A failed load with a "Try again" button. The home-screen app has no reload button, so every
 * page that can fail to load offers this instead of "Refresh to try again".
 */
export function LoadError({ what, onRetry }: { what?: string; onRetry: () => void }) {
	return (
		<div role="alert" className="flex flex-wrap items-center gap-g13 text-body text-destructive">
			Couldn't load{what ? ` ${what}` : ''}.
			<Button type="button" variant="outline" className="h-11 md:h-9" onClick={onRetry}>
				Try again
			</Button>
		</div>
	);
}

/** The line shown until a page's first load finishes. */
export function Loading() {
	return <p className="text-body text-muted-foreground">Loading…</p>;
}
