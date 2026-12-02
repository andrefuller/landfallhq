import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { usePhone } from './usePhone';

export type TableData = { head: string[]; rows: (string | number)[][] };

/** A titled card whose chart can be swapped for the same numbers as a table. */
export function ChartCard({
	title,
	chart,
	table,
	className = '',
}: {
	title: string;
	chart: ReactNode;
	table: TableData;
	className?: string;
}) {
	const phone = usePhone();
	const [asTable, setAsTable] = useState(false);
	return (
		<section className={`grid content-start gap-g13 rounded-xl border bg-card p-g21 ${className}`}>
			<div className="flex items-center justify-between gap-g8">
				<h2 className="font-heading font-semibold">{title}</h2>
				<Button
					type="button"
					variant="outline"
					className="h-11 md:h-9"
					onClick={() => setAsTable((v) => !v)}
				>
					{asTable ? (phone ? 'Chart' : 'Show as chart') : phone ? 'Table' : 'Show as table'}
				</Button>
			</div>
			{asTable ? (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-body">
						<thead>
							<tr className="border-b text-muted-foreground">
								{table.head.map((h, i) => (
									<th key={h} className={`py-g5 pr-g13 font-normal ${i ? 'text-right' : ''}`}>
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{table.rows.map((row) => (
								<tr key={String(row[0])} className="border-b last:border-0">
									{row.map((c, i) => (
										<td
											key={`${row[0]}-${table.head[i]}`}
											className={`py-g5 pr-g13 ${i ? 'text-right' : ''}`}
										>
											{c}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				chart
			)}
		</section>
	);
}
