import { PencilIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ActionMenu } from '@/components/action-menu';
import { LoadError, Loading } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { usePulses } from '@/lib/fold';
import { getSettings, knownTimeZone } from '@/lib/settings';
import type { OfferItem, OfferPatch } from '../../shared/api';
import { AddOfferDialog } from '../features/offers/AddOfferDialog';
import { columnName } from '../features/offers/lines';
import { OfferCards } from '../features/offers/OfferCards';
import { OfferForm, offerSaveError } from '../features/offers/OfferForm';
import { OfferTable } from '../features/offers/OfferTable';
import { useOffers } from '../features/offers/useOffers';
import { WeighCard } from '../features/offers/WeighCard';
import { loadFilter, saveFilter } from '../lib/chips';

const PAST_KEY = 'offers.past';
const btn = 'h-11 md:h-9';

function DeleteOfferDialog({
	offer,
	onClose,
	onConfirm,
}: {
	offer: OfferItem;
	onClose: () => void;
	/** Deleting doesn't wait here: the page takes the offer away and says if it fails. */
	onConfirm: () => void;
}) {
	const baseline = offer.kind === 'baseline';
	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{baseline ? 'Remove the baseline?' : `Delete the offer from ${columnName(offer)}?`}
					</DialogTitle>
					<DialogDescription>This can't be undone.</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" className={btn} onClick={onClose}>
						Cancel
					</Button>
					<Button variant="destructive" className={btn} onClick={onConfirm}>
						{baseline ? 'Remove baseline' : 'Delete offer'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function Offers() {
	const { data, error, reload } = useOffers();
	// Times show in the DOL time zone, like the rest of the app.
	const [timeZone, setTimeZone] = useState(knownTimeZone);
	useEffect(() => {
		getSettings().then(
			(s) => setTimeZone(s.dol.timeZone),
			() => {},
		);
	}, []);
	const [params] = useSearchParams();
	// ?past=1 (from a past job's "Offer details") shows them this visit without saving the toggle.
	const [showPast, setShowPast] = useState(
		() => params.get('past') === '1' || loadFilter<boolean>(PAST_KEY, false) === true,
	);
	const { pulsing, pulse } = usePulses<number>();
	// Offers being deleted: gone from the page at once, back if the server says no.
	const [deleting, setDeleting] = useState<ReadonlySet<number>>(new Set());
	const [deleteError, setDeleteError] = useState('');
	const [dialog, setDialog] = useState<
		{ kind: 'add' } | { kind: 'baseline' } | { kind: 'edit' | 'delete'; offer: OfferItem } | null
	>(null);

	// The full-page error only before anything loaded; a failed refresh keeps the table.
	if (!data)
		return (
			<div className="mx-auto max-w-6xl">
				{error ? <LoadError what="your offers" onRetry={() => void reload()} /> : <Loading />}
			</div>
		);

	const offers = data.offers.filter((o) => !deleting.has(o.id));
	const baseline = data.baseline && !deleting.has(data.baseline.id) ? data.baseline : null;
	const current = offers.filter((o) => !o.job?.past);
	const past = offers.filter((o) => o.job?.past);
	const shown = showPast ? past : [];
	const props = {
		current,
		past: shown,
		baseline,
		today: data.today,
		pulsing: (o: OfferItem) => pulsing(o.id),
		menu: (o: OfferItem) => (
			<ActionMenu
				label={`Actions for ${columnName(o)}`}
				title={columnName(o)}
				groups={[
					{
						items: [
							{
								label: 'Edit',
								icon: PencilIcon,
								onSelect: () => setDialog({ kind: 'edit', offer: o }),
							},
							{
								label: o.kind === 'baseline' ? 'Remove' : 'Delete',
								icon: Trash2Icon,
								destructive: true,
								onSelect: () => setDialog({ kind: 'delete', offer: o }),
							},
						],
					},
				]}
			/>
		),
	};

	const close = () => setDialog(null);
	/** Saved: the offer's column flashes once the reload has it. */
	const saved = (id: number) => {
		close();
		void reload().then(() => pulse(id));
	};
	const forget = (id: number) =>
		setDeleting((s) => {
			const next = new Set(s);
			next.delete(id);
			return next;
		});
	async function remove(offer: OfferItem) {
		close();
		setDeleteError('');
		setDeleting((s) => new Set(s).add(offer.id));
		try {
			await api.send('DELETE', `/api/offers/${offer.id}`);
		} catch {
			forget(offer.id);
			setDeleteError(
				offer.kind === 'baseline'
					? "Couldn't remove the baseline. Try again."
					: `Couldn't delete the offer from ${columnName(offer)}. Try again.`,
			);
			return;
		}
		await reload();
		forget(offer.id);
	}
	const adders = (
		<div className="flex flex-wrap gap-g8">
			<Button className={btn} onClick={() => setDialog({ kind: 'add' })}>
				Add offer
			</Button>
			{!baseline && (
				<Button variant="outline" className={btn} onClick={() => setDialog({ kind: 'baseline' })}>
					Set baseline
				</Button>
			)}
		</div>
	);

	const hasAny = offers.length > 0 || baseline !== null;
	const showTable = current.length > 0 || shown.length > 0;

	const toggle = (on: boolean) => {
		setShowPast(on);
		saveFilter(PAST_KEY, on);
	};

	return (
		<section className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-g21">
			<div className="flex flex-wrap items-center justify-between gap-g13">
				<h1 className="text-heading font-semibold">Offers</h1>
				{hasAny && adders}
				{past.length > 0 && (
					<label className="flex min-h-11 cursor-pointer items-center gap-g8 text-body md:min-h-9">
						<input
							type="checkbox"
							checked={showPast}
							onChange={(e) => toggle(e.target.checked)}
							className="size-4"
						/>
						Show past offers
					</label>
				)}
			</div>
			{error && <LoadError what="the latest offers" onRetry={() => void reload()} />}
			{deleteError && (
				<p role="alert" className="text-body text-destructive">
					{deleteError}
				</p>
			)}

			{!hasAny ? (
				<div className="grid justify-items-start gap-g13">
					<p className="text-body text-muted-foreground">No offers yet.</p>
					{adders}
				</div>
			) : (
				<>
					{current.length === 0 && (
						<p className="text-body text-muted-foreground">
							{offers.length === 0 ? 'No offers yet.' : 'No current offers.'}
						</p>
					)}
					{!showTable && baseline && (
						<div className="flex items-center gap-g8 text-body">
							<span>
								Baseline: <b className="font-semibold">{columnName(baseline)}</b>
							</span>
							{props.menu(baseline)}
						</div>
					)}
					{showTable && (
						<>
							<div className="hidden md:block">
								<OfferTable {...props} />
							</div>
							<div className="md:hidden">
								<OfferCards {...props} />
							</div>
							<p className="max-w-3xl text-small text-muted-foreground">
								<b>First year</b> = base + signing + bonus target + first year of equity (vests at
								the cliff) + 401(k) match − health premium.
								<br />
								<b>Average year</b> = the same without the signing bonus, with the grant spread
								evenly over the vesting years.
								<br />
								The bonus counts at target. Equity counts at grant value, with no guess at the stock
								price. PTO, location and start date are shown as facts and aren't turned into
								dollars. It assumes you put in enough to get the full 401(k) match.
							</p>
						</>
					)}
					{current.length > 0 && (
						<WeighCard
							weigh={data.weigh}
							offers={data.offers}
							timeZone={timeZone}
							onDone={() => void reload()}
						/>
					)}
				</>
			)}
			{dialog?.kind === 'add' && (
				<AddOfferDialog
					takenJobIds={data.offers.flatMap((o) => (o.jobId === null ? [] : [o.jobId]))}
					onClose={close}
					onSaved={saved}
				/>
			)}
			{dialog?.kind === 'baseline' && (
				<OfferForm
					mode="baseline"
					onCancel={close}
					onSave={async (body: OfferPatch) => {
						let created: { id: number };
						try {
							created = await api.send<{ id: number }>('POST', '/api/offers', {
								kind: 'baseline',
								...body,
							});
						} catch (err) {
							throw offerSaveError(err, 'baseline');
						}
						saved(created.id);
					}}
				/>
			)}
			{dialog?.kind === 'edit' && (
				<OfferForm
					mode={dialog.offer.kind}
					initial={dialog.offer}
					jobLabel={
						dialog.offer.job
							? `${dialog.offer.job.title} at ${dialog.offer.job.company}`
							: undefined
					}
					onCancel={close}
					onSave={async (body: OfferPatch) => {
						try {
							await api.send('PATCH', `/api/offers/${dialog.offer.id}`, body);
						} catch (err) {
							throw offerSaveError(err, dialog.offer.kind);
						}
						saved(dialog.offer.id);
					}}
				/>
			)}
			{dialog?.kind === 'delete' && (
				<DeleteOfferDialog
					offer={dialog.offer}
					onClose={close}
					onConfirm={() => void remove(dialog.offer)}
				/>
			)}
		</section>
	);
}
