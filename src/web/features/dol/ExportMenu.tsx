import { DownloadIcon } from 'lucide-react';
import { useState } from 'react';
import { Field } from '@/components/form';
import { daysBetween } from '../../../shared/dates';

const MAX_RANGE_DAYS = 400;

const link =
	'inline-flex min-h-11 items-center gap-g8 rounded-md border border-border px-g13 text-body font-medium hover:bg-accent md:min-h-9';

/**
 * Plain download links to the export routes; the browser sends the session cookie itself.
 * The WS5 uses the week's collapse setting; CSV and the audit packet cover a date range.
 */
export function ExportMenu({ week }: { week: { start: string; end: string } }) {
	const [from, setFrom] = useState(week.start);
	const [to, setTo] = useState(week.end);
	const range = `from=${from}&to=${to}`;
	const ordered = from !== '' && to !== '' && from <= to;
	// The server's rule (rangeOf in routes/dol.ts): both ends count, up to 400 days.
	const tooLong = ordered && daysBetween(from, to) + 1 > MAX_RANGE_DAYS;
	const rangeOk = ordered && !tooLong;

	return (
		<section
			aria-labelledby="dol-export"
			className="grid gap-g13 rounded-xl border border-border bg-card p-g13"
		>
			<h2 id="dol-export" className="text-body font-semibold">
				Export
			</h2>
			<div>
				<a className={link} href={`/api/dol/weeks/${week.start}/ws5.pdf`} download>
					<DownloadIcon className="size-4" aria-hidden />
					WS5 for this week (PDF)
				</a>
			</div>
			<div className="flex flex-wrap items-end gap-g8">
				<Field
					label="From"
					id="dol-from"
					type="date"
					value={from}
					max={to || undefined}
					onChange={(e) => setFrom(e.target.value)}
				/>
				<Field
					label="To"
					id="dol-to"
					type="date"
					value={to}
					min={from || undefined}
					onChange={(e) => setTo(e.target.value)}
				/>
				{rangeOk ? (
					<>
						<a className={link} href={`/api/dol/export.csv?${range}`} download>
							CSV (date range)
						</a>
						<a className={link} href={`/api/dol/packet.zip?${range}`} download>
							Audit packet (date range)
						</a>
					</>
				) : (
					<p className="text-body text-destructive">
						{tooLong
							? 'Pick a range of 400 days or less.'
							: 'Pick a start date on or before the end date.'}
					</p>
				)}
			</div>
			<p className="text-small text-muted-foreground">
				The audit packet holds one WS5 per week, the full log as CSV, and your proof files. Ranges
				can be up to 400 days.
			</p>
		</section>
	);
}
