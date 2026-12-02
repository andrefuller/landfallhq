import type { DolLoggedRow } from '../../../shared/api';
import { LogEntry, NotKnown, type RowHandlers } from './LogEntry';

/** The WS5 "Businesses/Employers Contacted" section, one entry per logged contact. */
export function EmployerList({ rows, ...handlers }: { rows: DolLoggedRow[] } & RowHandlers) {
	if (rows.length === 0)
		return (
			<p className="px-g21 py-g21 text-body text-muted-foreground">No employer contacts yet.</p>
		);
	return (
		<ul aria-label="Employer contacts" className="text-body">
			{rows.map((r) => (
				<LogEntry
					key={r.id}
					row={r}
					title={
						r.employer ? (
							<b className="font-semibold">{r.employer}</b>
						) : (
							// Logged from a contact with no company: the WS5 needs one, so ask for it.
							<>
								<span data-tone="warn" className="font-semibold text-warn">
									Employer missing
								</span>{' '}
								<span className="text-small text-muted-foreground">
									· the form needs one: Edit to add it
								</span>
							</>
						)
					}
					{...handlers}
				>
					<p>{r.position || <NotKnown field="Position" />}</p>
					<p className="text-small text-muted-foreground [overflow-wrap:anywhere]">
						{r.personNameTitle || <NotKnown field="Person" />} ·{' '}
						{r.method || <NotKnown field="Method" />} ·{' '}
						{r.contactInfo || <NotKnown field="Contact info" />}
					</p>
					<p className="mt-g3 flex flex-wrap items-center gap-g8">
						<span className="text-small text-muted-foreground">Result:</span>
						{r.result ? (
							<span className="inline-flex min-h-g21 items-center rounded-full bg-accent px-g8 text-small font-medium">
								{r.result}
							</span>
						) : (
							<NotKnown />
						)}
					</p>
				</LogEntry>
			))}
		</ul>
	);
}
