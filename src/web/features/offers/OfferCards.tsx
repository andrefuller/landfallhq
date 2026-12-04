import { Fragment } from 'react';
import { pulseClass } from '@/lib/fold';
import type { OfferItem } from '../../../shared/api';
import { formatDollars } from '../../../shared/offers';
import {
	columnName,
	columnSub,
	columnsOf,
	compare,
	hasNotes,
	type OfferColumnsProps,
	SECTIONS,
	TOTALS,
	totalText,
} from './lines';

/** Phone: a card per offer with its totals and answer-by, then one compact row per line. */
export function OfferCards(props: OfferColumnsProps) {
	const { current, baseline, menu, pulsing } = props;
	const cols = columnsOf(props);
	const cmp = compare(props);
	const muted = (o: OfferItem) => (current.includes(o) ? '' : 'text-muted-foreground');
	// Three or more values don't fit beside the label at 375px: put the label above and give
	// each value its own column, in card order, so none drops onto a line of its own.
	const stacked = cols.length > 2;

	return (
		<div className="rounded-xl border border-border bg-card">
			<div className="grid grid-cols-2 gap-g8 p-g13">
				{cols.map((o) => {
					const a = cmp.answerBy(o);
					return (
						<div
							key={o.id}
							data-pulse={pulsing?.(o) ? 'ok' : undefined}
							className={`min-w-0 rounded-lg border border-border p-g13 ${muted(o)} ${pulsing?.(o) ? pulseClass : ''}`}
						>
							<div className="flex items-start justify-between gap-g5">
								<div className="min-w-0">
									<b className="block truncate text-body font-semibold">{columnName(o)}</b>
									<span className="block truncate text-small text-muted-foreground">
										{o === baseline ? 'Baseline' : columnSub(o)}
										{o.job?.past && ` · ${o.job.statusLabel}`}
									</span>
								</div>
								{menu(o)}
							</div>
							{TOTALS.map(({ which, label }) => {
								const margin = cmp.marginOf(which, o);
								const vs = cmp.vsLine(which, o);
								return (
									<div key={which} className="mt-g8">
										<div className="text-small text-muted-foreground">{label}</div>
										<div
											data-tone={margin != null ? 'good' : undefined}
											className={`text-body font-semibold tabular-nums ${margin != null ? 'text-ok' : ''}`}
										>
											{totalText(o, which)}
											{margin != null && (
												<span className="block text-small font-normal">
													+{formatDollars(margin)}
												</span>
											)}
										</div>
										{vs && <div className="text-small text-muted-foreground">{vs}</div>}
									</div>
								);
							})}
							{a && (
								<div
									data-tone={a.warn ? 'warn' : undefined}
									className={`mt-g8 text-small ${a.warn ? 'font-semibold text-warn' : 'text-muted-foreground'}`}
								>
									Answer by {a.text}
								</div>
							)}
						</div>
					);
				})}
			</div>
			{SECTIONS.map((s) => (
				<Fragment key={s.title}>
					<h3 className="bg-muted/50 px-g13 py-g5 text-small font-semibold uppercase tracking-wide text-muted-foreground">
						{s.title}
					</h3>
					{s.lines.map((line) => (
						<div
							key={line.label}
							data-line={line.label}
							className={`border-b border-border px-g13 py-g8 text-body ${
								stacked ? 'grid gap-g5' : 'flex justify-between gap-g13'
							}`}
						>
							<span className="shrink-0 text-muted-foreground">{line.label}</span>
							<span
								data-values={stacked ? 'grid' : 'row'}
								className={
									stacked
										? 'grid gap-x-g8 text-right tabular-nums [overflow-wrap:anywhere]'
										: 'flex flex-wrap justify-end gap-x-g8 text-right tabular-nums'
								}
								style={
									stacked
										? { gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }
										: undefined
								}
							>
								{cols.map((o) => {
									const win = cmp.wins(o, line.key);
									return (
										<span
											key={o.id}
											data-tone={win ? 'good' : undefined}
											className={win ? 'font-semibold text-ok' : muted(o)}
										>
											{(line.short ?? line.text)(o)}
										</span>
									);
								})}
							</span>
						</div>
					))}
				</Fragment>
			))}
			{hasNotes(cols) && (
				<div className="px-g13 py-g8 text-body">
					<span className="text-muted-foreground">Notes</span>
					{cols.map((o) =>
						o.notes ? (
							<p key={o.id} className={`whitespace-pre-wrap ${muted(o)}`}>
								<b>{columnName(o)}:</b> {o.notes}
							</p>
						) : null,
					)}
				</div>
			)}
		</div>
	);
}
