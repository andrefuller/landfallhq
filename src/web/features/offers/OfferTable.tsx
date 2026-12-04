import type { ReactNode } from 'react';
import { pulseClass } from '@/lib/fold';
import type { OfferItem } from '../../../shared/api';
import { formatDollars } from '../../../shared/offers';
import { CompanyLogo } from '../../components/CompanyLogo';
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

const good = 'font-semibold text-ok';

/** Desktop: one column per offer, the baseline first and the past offers greyed after the current ones. */
export function OfferTable(props: OfferColumnsProps) {
	const { current, baseline, menu, pulsing } = props;
	const cols = columnsOf(props);
	const cmp = compare(props);
	const muted = (o: OfferItem) => (current.includes(o) ? '' : 'text-muted-foreground');

	return (
		<div className="overflow-x-auto rounded-xl border border-border bg-card">
			<table className="w-full border-collapse text-body">
				<thead>
					<tr className="border-b border-border">
						<td className="w-40 p-g13" />
						{cols.map((o) => (
							<th
								key={o.id}
								scope="col"
								data-pulse={pulsing?.(o) ? 'ok' : undefined}
								className={`min-w-44 p-g13 text-right align-bottom font-normal ${muted(o)} ${pulsing?.(o) ? pulseClass : ''}`}
							>
								<div className="flex items-start justify-end gap-g8">
									{o.job && <CompanyLogo name={o.job.company} logoUrl={o.job.logoUrl} />}
									<div>
										<b className="block text-body font-semibold">{columnName(o)}</b>
										<span className="block text-small text-muted-foreground">
											{o === baseline ? 'Baseline' : columnSub(o)}
											{o.job?.past && ` · ${o.job.statusLabel}`}
										</span>
									</div>
									{menu(o)}
								</div>
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{TOTALS.map(({ which, label }) => (
						<tr key={which} className="border-b border-border bg-accent/40 font-semibold">
							<th scope="row" className="p-g13 text-left font-semibold">
								{label}
							</th>
							{cols.map((o) => {
								const margin = cmp.marginOf(which, o);
								const vs = cmp.vsLine(which, o);
								return (
									<td
										key={o.id}
										data-tone={margin != null ? 'good' : undefined}
										className={`p-g13 text-right tabular-nums ${margin != null ? 'text-ok' : muted(o)}`}
									>
										{totalText(o, which)}
										{margin != null && (
											<span className="block text-small font-normal">+{formatDollars(margin)}</span>
										)}
										{vs && (
											<span className="block text-small font-normal text-muted-foreground">
												{vs}
											</span>
										)}
									</td>
								);
							})}
						</tr>
					))}
					{SECTIONS.map((s) => (
						<SectionRows key={s.title} title={s.title} span={cols.length + 1}>
							{s.lines.map((line) => (
								<tr key={line.label} className="border-b border-border">
									<th scope="row" className="p-g13 text-left font-normal text-muted-foreground">
										{line.label}
										{line.note && <span className="block text-small">{line.note}</span>}
									</th>
									{cols.map((o) => {
										const win = cmp.wins(o, line.key);
										return (
											<td
												key={o.id}
												data-tone={win ? 'good' : undefined}
												className={`p-g13 text-right tabular-nums ${win ? good : muted(o)}`}
											>
												{line.text(o)}
											</td>
										);
									})}
								</tr>
							))}
							{s.title === 'Not counted in the totals' && (
								<tr className="border-b border-border">
									<th scope="row" className="p-g13 text-left font-normal text-muted-foreground">
										Answer by
									</th>
									{cols.map((o) => {
										const a = cmp.answerBy(o);
										return (
											<td
												key={o.id}
												data-tone={a?.warn ? 'warn' : undefined}
												className={`p-g13 text-right ${a?.warn ? 'font-semibold text-warn' : muted(o)}`}
											>
												{a?.text ?? '—'}
											</td>
										);
									})}
								</tr>
							)}
						</SectionRows>
					))}
					{hasNotes(cols) && (
						<tr>
							<th
								scope="row"
								className="p-g13 text-left align-top font-normal text-muted-foreground"
							>
								Notes
							</th>
							{cols.map((o) => (
								<td
									key={o.id}
									className={`whitespace-pre-wrap p-g13 text-right align-top ${muted(o)}`}
								>
									{o.notes ?? '—'}
								</td>
							))}
						</tr>
					)}
				</tbody>
			</table>
		</div>
	);
}

function SectionRows({
	title,
	span,
	children,
}: {
	title: string;
	span: number;
	children: ReactNode;
}) {
	return (
		<>
			<tr className="border-b border-border bg-muted/50">
				<th
					colSpan={span}
					scope="colgroup"
					className="p-g8 px-g13 text-left text-small font-semibold uppercase tracking-wide text-muted-foreground"
				>
					{title}
				</th>
			</tr>
			{children}
		</>
	);
}
