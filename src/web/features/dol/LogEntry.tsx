import type { ReactNode } from 'react';
import { monthDay, weekday } from '@/components/form';
import type { DolLoggedRow, DolRow } from '../../../shared/api';
import { ProofList, RowActions } from './RowActions';

const SOURCE: Record<DolRow['origin'], string> = {
	application: 'from: application',
	interaction: 'from: call note',
	interview: 'from: interview',
	manual: 'manual',
	email: 'from: sent email',
	review: 'from: match reviews',
};

export type RowHandlers = {
	onEdit: (row: DolLoggedRow) => void;
	onDelete: (row: DolLoggedRow) => void;
	onChanged: () => void;
	onError: (message: string) => void;
};

/** An empty WS5 field, named so it's clear what to fill in; never guessed or left blank. */
export function NotKnown({ field }: { field?: string }) {
	return (
		<span data-tone="warn" className="text-warn">
			{field ? `${field} not known` : 'not known'}
		</span>
	);
}

/**
 * One logged activity, the same shape in both sections: the day and where it came from, a title,
 * the section's own lines, its proof files, and attach / edit / delete beside it (under it on a
 * phone).
 */
export function LogEntry({
	row,
	title,
	children,
	...handlers
}: { row: DolLoggedRow; title: ReactNode; children?: ReactNode } & RowHandlers) {
	return (
		<li className="grid grid-cols-[minmax(0,1fr)] gap-g8 border-b border-border p-g21 last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto] md:gap-g34">
			<div className="grid min-w-0 content-start gap-g3">
				<p className="flex flex-wrap items-center gap-g5 text-small text-muted-foreground">
					{weekday(row.date)}, {monthDay(row.date)} ·
					<span className="rounded-full border border-border px-g8 whitespace-nowrap">
						{SOURCE[row.origin]}
					</span>
				</p>
				<div className="[overflow-wrap:anywhere]">{title}</div>
				{children}
				<ProofList row={row} onChanged={handlers.onChanged} onError={handlers.onError} />
			</div>
			<RowActions row={row} {...handlers} />
		</li>
	);
}
