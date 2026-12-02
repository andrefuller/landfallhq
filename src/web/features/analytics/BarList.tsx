import { FEW } from '../../../shared/analytics';
import { usePhone } from './usePhone';

type BarItem = {
	key: string;
	label: string;
	/** 0–100 */
	pct: number;
	value: string;
	few?: boolean;
	/** A small line under the row. */
	sub?: string;
};

/** Rows of label, bar and value. A `few` row is faded; desktop explains it once under the list. */
export function BarList({ items }: { items: BarItem[] }) {
	const phone = usePhone();
	const anyFew = items.some((i) => i.few);
	return (
		<div className="grid gap-g8">
			{items.map((i) => (
				<div
					key={i.key}
					data-few={i.few ? 'true' : 'false'}
					className={i.few ? 'opacity-45' : undefined}
				>
					<div className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-g8 text-body md:grid-cols-[9rem_minmax(0,1fr)_auto]">
						<span className="truncate">{i.label}</span>
						<span className="h-3 overflow-hidden rounded-sm bg-muted">
							<span
								className="block h-full bg-primary"
								style={{ width: `${Math.min(100, Math.max(0, i.pct))}%` }}
							/>
						</span>
						<span className="text-right text-small tabular-nums">
							{i.value}
							{i.few && phone ? ' few to compare' : ''}
						</span>
					</div>
					{i.sub && <p className="text-small text-muted-foreground">{i.sub}</p>}
				</div>
			))}
			{anyFew && !phone && (
				<p className="text-small text-muted-foreground">Faded: few to compare (under {FEW}).</p>
			)}
		</div>
	);
}
