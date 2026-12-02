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
	onDeleted,
}: {
	offer: OfferItem;
	onClose: () => void;
	onDeleted: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const baseline = offer.kind === 'baseline';

	async function remove() {
		setBusy(true);
		setError('');
		try {
			await api.send('DELETE', `/api/offers/${offer.id}`);
			setBusy(false);
			onDeleted();
		} catch {
			setBusy(false);
			setError(`Couldn't ${baseline ? 'remove' : 'delete'} this. Try again.`);
		}
	}

	return (
		<Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{baseline ? 'Remove the baseline?' : `Delete the offer from ${columnName(offer)}?`}
					</DialogTitle>
					<DialogDescription>This can't be undone.</DialogDescription>
				</DialogHeader>
				{error && (
					<p role="alert" className="text-destructive text-body">
						{error}
					</p>
				)}
				<DialogFooter>
					<Button variant="outline" className={btn} disabled={busy} onClick={onClose}>
						Cancel
					</Button>
					<Button
						variant="destructive"
						className={btn}
						disabled={busy}
						onClick={() => void remove()}
					>
						{busy ? 'Deleting…' : baseline ? 'Remove baseline' : 'Delete offer'}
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

	const current = data.offers.filter((o) => !o.job?.past);
	const past = data.offers.filter((o) => o.job?.past);
	const shown = showPast ? past : [];
	const props = {
		current,
		past: shown,
		baseline: data.baseline,
		today: data.today,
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
	const saved = () => {
		close();
		void reload();
	};
	const adders = (
		<div className="flex flex-wrap gap-g8">
			<Button className={btn} onClick={() => setDialog({ kind: 'add' })}>
				Add offer
			</Button>
			{!data.baseline && (
				<Button variant="outline" className={btn} onClick={() => setDialog({ kind: 'baseline' })}>
					Set baseline
				</Button>
			)}
		</div>
	);

	const hasAny = data.offers.length > 0 || data.baseline !== null;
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

			{!hasAny ? (
				<div className="grid justify-items-start gap-g13">
					<p className="text-body text-muted-foreground">No offers yet.</p>
					{adders}
				</div>
			) : (
				<>
					{current.length === 0 && (
						<p className="text-body text-muted-foreground">
							{data.offers.length === 0 ? 'No offers yet.' : 'No current offers.'}
						</p>
					)}
					{!showTable && data.baseline && (
						<div className="flex items-center gap-g8 text-body">
							<span>
								Baseline: <b className="font-semibold">{columnName(data.baseline)}</b>
							</span>
							{props.menu(data.baseline)}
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
						try {
							await api.send('POST', '/api/offers', { kind: 'baseline', ...body });
						} catch (err) {
							throw offerSaveError(err, 'baseline');
						}
						saved();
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
						saved();
					}}
				/>
			)}
			{dialog?.kind === 'delete' && (
				<DeleteOfferDialog offer={dialog.offer} onClose={close} onDeleted={saved} />
			)}
		</section>
	);
}
