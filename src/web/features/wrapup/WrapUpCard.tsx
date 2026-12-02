import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { WrapUp, WrapUpResponse } from '../../../shared/api';
import { useAnnounce } from '../moments/announce';
import { WrapUpList } from './WrapUpList';

function Card({ item, onDismissed }: { item: WrapUp; onDismissed: () => void }) {
	const headingId = useId();
	const [error, setError] = useState('');
	const announce = useAnnounce();
	async function dismiss() {
		setError('');
		try {
			await api.send('POST', `/api/wrapup/${item.id}/dismiss`);
			onDismissed();
		} catch {
			setError("Couldn't dismiss it. Try again.");
		}
	}
	return (
		<section
			aria-labelledby={headingId}
			className="grid gap-g8 rounded-xl border border-border bg-card px-g21 py-g13"
		>
			<h2 id={headingId} className="font-semibold text-body">
				To wrap up your search
			</h2>
			<p className="text-muted-foreground text-body">
				You accepted {item.job.title} at {item.job.company}
			</p>
			<WrapUpList
				item={item}
				labelledBy={headingId}
				onClosed={(result) => {
					// The card leaves with everything done; Today has no modal over it, so the app's
					// Announcer speaks the result the card can no longer show.
					announce(result);
					onDismissed();
				}}
				aside={
					<Button
						type="button"
						variant="link"
						className="h-11 px-g8 md:h-9"
						onClick={() => void dismiss()}
					>
						Dismiss
					</Button>
				}
			/>
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
		</section>
	);
}

/**
 * Today's "To wrap up your search" cards (spec §4.4): one per open wrap-up, until every item is
 * done or it's dismissed. The server keeps the state, so it shows on every device.
 */
export function WrapUpCards() {
	const [items, setItems] = useState<WrapUp[]>([]);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		api.get<WrapUpResponse>('/api/wrapup').then(
			(r) => setItems(r.items ?? []),
			() => setFailed(true),
		);
	}, []);
	// Quiet: most days there is nothing to wrap up, so a failed load is only a small line.
	if (failed)
		return <p className="text-muted-foreground text-body">Couldn't load your wrap-up list.</p>;
	return items.map((item) => (
		<Card
			key={item.id}
			item={item}
			onDismissed={() => setItems((list) => list.filter((x) => x.id !== item.id))}
		/>
	));
}
