import { type ReactNode, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { FlagRaised } from './FlagRaised';
import { OfferFollowUp } from './OfferFollowUp';
import { markOnce, seenOnce } from './useOnce';

/**
 * Starts the offer moment for a confirmed "Mark as Offer" (spec §4.1) unless it already played on
 * this device: keyed on the proposal, which is confirmed once. OfferMoment speaks it.
 */
export function claimOfferMoment(p: { id: number; jobId: number }): boolean {
	const once = `offer:${p.jobId}:proposal-${p.id}`;
	if (seenOnce(once)) return false;
	markOnce(once);
	return true;
}

/**
 * A polite live region of the card's own (spec §5). The app's Announcer is hidden from screen
 * readers while a modal sheet is open (the job panel), so the card speaks from inside it. It
 * mounts empty and fills after, so the words are read as a change.
 */
function Say({ text }: { text: string }) {
	const [said, setSaid] = useState('');
	useEffect(() => setSaid(text), [text]);
	return (
		<div role="status" aria-live="polite" data-testid="offer-announce" className="sr-only">
			{said}
		</div>
	);
}

/**
 * Flag raised on a card (option A, the flag in the badge): `children` is the card's own top part;
 * a badge under it turns to Offer, then the follow-up slides in. `onClose` runs on Later or once the offer is saved.
 */
export function OfferMoment({
	job,
	onClose,
	children,
}: {
	job: { id: number; title: string; company: string };
	onClose: () => void;
	children: ReactNode;
}) {
	const [step, setStep] = useState<'playing' | 'follow' | 'closed'>('playing');
	const close = () => {
		setStep('closed');
		onClose();
	};
	return (
		<>
			<Say text={`Offer: ${job.title} at ${job.company}`} />
			<FlagRaised play onDone={() => setStep((s) => (s === 'playing' ? 'follow' : s))}>
				{(offer, flag) => (
					<div className="grid gap-g8">
						{children}
						{/* The badge turns to Offer, its color with it, at the moment's badge step; the
						    planted l's flag runs up in it. */}
						<Badge
							variant="outline"
							className={`gap-g5 transition-colors duration-200 ease-out ${offer ? 'border-ok text-ok' : 'text-muted-foreground'}`}
						>
							{flag}
							{offer ? 'Offer' : 'Marking as Offer'}
						</Badge>
					</div>
				)}
			</FlagRaised>
			{step === 'follow' && (
				<OfferFollowUp className="mt-g13" job={job} onClose={close} onSaved={close} />
			)}
		</>
	);
}
