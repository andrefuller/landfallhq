import type { DolLoggedRow } from '../../../shared/api';
import { LogEntry, type RowHandlers } from './LogEntry';

/** The WS5 "Other Work Search Activities" section: workshops, job fairs, sign-ups… */
export function OtherList({ rows, ...handlers }: { rows: DolLoggedRow[] } & RowHandlers) {
	if (rows.length === 0)
		return <p className="px-g21 py-g21 text-body text-muted-foreground">Nothing yet this week.</p>;
	return (
		<ul aria-label="Other activities" className="text-body">
			{rows.map((r) => (
				<LogEntry key={r.id} row={r} title={r.activity} {...handlers} />
			))}
		</ul>
	);
}
