import { useCallback, useEffect, useState } from 'react';
import { CompanyLogo } from '@/components/CompanyLogo';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import type { CalendarAskItem } from '../../../shared/calendar';
import { slot } from '../mail/itemText';

const btn = 'h-11 md:h-9';

function AskRow({
	a,
	timeZone,
	onGone,
	onStale,
}: {
	a: CalendarAskItem;
	timeZone: string;
	onGone: () => void;
	onStale: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	async function answer(path: 'confirm' | 'dismiss') {
		setBusy(true);
		setError('');
		try {
			await api.send('POST', `/api/calendar/asks/${a.id}/${path}`);
			onGone();
		} catch (err) {
			if (err instanceof ApiError && err.code === 'conflict') onStale();
			else setError("Couldn't save that. Try again.");
			setBusy(false);
		}
	}
	const question =
		a.kind === 'add_round'
			? `Add round on ${slot(a.startsAt, timeZone)}?`
			: `You declined this invite. Was Round ${a.round ?? ''} cancelled?`;
	return (
		<li className="grid gap-g8 px-g21 py-g13">
			<div className="flex min-w-0 items-center gap-g8 text-body">
				<CompanyLogo name={a.job.company} logoUrl={a.job.logoUrl} />
				<span className="min-w-0 truncate">
					<b className="font-semibold">{a.job.company}</b>{' '}
					<span className="text-muted-foreground">· {a.job.title}</span>
				</span>
			</div>
			<p className="text-muted-foreground text-small [overflow-wrap:anywhere]">
				Invite: {a.title || '(no title)'} · {a.durationMin} min
			</p>
			<p className="font-medium text-body">{question}</p>
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
			<div className="grid grid-cols-2 gap-g8">
				<Button
					type="button"
					className={btn}
					disabled={busy}
					onClick={() => void answer('confirm')}
				>
					{a.kind === 'add_round' ? 'Add round' : 'Yes, cancel it'}
				</Button>
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={busy}
					onClick={() => void answer('dismiss')}
				>
					No
				</Button>
			</div>
		</li>
	);
}

/**
 * Today's "From your calendar": invites from companies in your pipeline that no round follows
 * ("Add round on …?") and invites you declined ("Was Round n cancelled?"). Nothing changes until
 * you answer. Hidden when there is nothing to ask.
 */
export function CalendarAsksCard({ timeZone }: { timeZone: string }) {
	const [asks, setAsks] = useState<CalendarAskItem[]>([]);
	const load = useCallback(() => {
		api.get<{ asks: CalendarAskItem[] }>('/api/calendar/asks').then(
			(r) => setAsks(r.asks ?? []),
			() => {},
		);
	}, []);
	useEffect(load, [load]);
	if (asks.length === 0) return null;
	return (
		<SectionCard
			title="From your calendar"
			info="Invites in your Google Calendar the app can't place on its own. Nothing changes until you answer."
			meta={`${asks.length} to answer`}
		>
			<ul className="divide-y divide-border">
				{asks.map((a) => (
					<AskRow
						key={a.id}
						a={a}
						timeZone={timeZone}
						onGone={() => setAsks((list) => list.filter((x) => x.id !== a.id))}
						onStale={load}
					/>
				))}
			</ul>
		</SectionCard>
	);
}
