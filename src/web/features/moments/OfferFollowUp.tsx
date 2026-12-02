import { m, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { AddOfferDialog } from '../offers/AddOfferDialog';

/**
 * The offer moment's next step (spec §4.1): Add offer details opens the add-offer form for this
 * job in place; Later closes it. It slides in, or just appears with Reduce Motion.
 */
export function OfferFollowUp({
	job,
	onClose,
	onSaved,
	className,
}: {
	job: { id: number; title: string; company: string };
	/** Later. */
	onClose: () => void;
	/** The offer was saved. */
	onSaved: () => void;
	className?: string;
}) {
	const still = useReducedMotion();
	const [adding, setAdding] = useState(false);
	return (
		<m.div
			initial={still ? false : { opacity: 0, y: 8 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.25, ease: 'easeOut' }}
			className={className}
		>
			<p className="text-body">Offer from {job.company}. Add the numbers to compare it.</p>
			<div className="mt-g8 flex flex-wrap gap-g8">
				<Button type="button" className="h-11 md:h-9" onClick={() => setAdding(true)}>
					Add offer details
				</Button>
				<Button type="button" variant="outline" className="h-11 md:h-9" onClick={onClose}>
					Later
				</Button>
			</div>
			{adding && (
				<AddOfferDialog
					job={{ id: job.id, label: `${job.title} at ${job.company}` }}
					onClose={() => setAdding(false)}
					onSaved={() => {
						setAdding(false);
						onSaved();
					}}
				/>
			)}
		</m.div>
	);
}
