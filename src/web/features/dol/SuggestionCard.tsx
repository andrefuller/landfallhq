import { m, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { monthDay } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { foldMotion } from '@/lib/fold';
import type { DolRow } from '../../../shared/api';
import { methodFits, SECTION_LABEL, sectionOf } from '../../../shared/ws5';
import { MethodSelect } from './MethodSelect';

/**
 * A suggested WS5 row (from an interview, their sent mail, or a day of match reviews). It never counts until the user says it happened (H2):
 * "Log it" confirms it, "Edit" confirms with corrections, "Not applicable" dismisses it.
 */
export function SuggestionCard({
	row,
	onEdit,
	onChanged,
	onError,
}: {
	row: DolRow & { emails?: number };
	onEdit: (row: DolRow) => void;
	/** `logged`: the id now in the log, to flash once it shows. */
	onChanged: (logged?: number) => void;
	onError: (message: string) => void;
}) {
	const [confirming, setConfirming] = useState(false);
	const section = sectionOf(row);
	// The certification won't take a blank method, and an interview only its real one.
	const [method, setMethod] = useState(methodFits(section, row.method) ? row.method : '');
	const [busy, setBusy] = useState(false);
	// Logged or dismissed, it folds away before the server answers, and comes back if it fails.
	const [leaving, setLeaving] = useState(false);
	const still = useReducedMotion() ?? false;
	// An other activity (a day of match reviews) is its own description and has no method to pick.
	const other = row.type === 'other';
	const title = other
		? `${SECTION_LABEL[section]} · ${row.activity}`
		: [
				row.origin === 'interview' ? 'Interview' : row.origin === 'email' ? 'Email' : 'Activity',
				row.employer,
				row.personNameTitle,
			]
				.filter(Boolean)
				.join(' · ');

	async function act(path: 'confirm' | 'dismiss', body?: unknown) {
		setBusy(true);
		setLeaving(true);
		try {
			await api.send('POST', `/api/dol/${row.id}/${path}`, body);
			// It stays folded until the reload takes it off the page.
			onChanged(path === 'confirm' ? row.id : undefined);
		} catch {
			setLeaving(false);
			setBusy(false);
			onError(
				path === 'confirm' ? "Couldn't log that suggestion." : "Couldn't dismiss that suggestion.",
			);
			onChanged();
		}
	}

	return (
		<m.div {...foldMotion(leaving, still)} className="overflow-hidden">
			<div
				data-slot="suggestion"
				className="grid gap-g13 rounded-xl border border-dashed border-warn bg-warn/5 p-g13 text-body"
			>
				<div>
					<span className="text-small text-muted-foreground">
						Suggested, not logged yet · {monthDay(row.date)}
					</span>
					<b className="block font-semibold">{title}</b>
					{(row.emails ?? 0) > 1 && (
						<span className="block text-small text-muted-foreground">
							{row.emails} emails this week
						</span>
					)}
				</div>
				{confirming ? (
					<div className="flex flex-wrap items-end gap-g8">
						<div className="grid gap-g8">
							<Label htmlFor={`sg-method-${row.id}`}>Method</Label>
							<MethodSelect
								id={`sg-method-${row.id}`}
								section={section}
								value={method}
								onChange={setMethod}
							/>
						</div>
						<Button
							className="h-11 md:h-9"
							disabled={busy || !methodFits(section, method)}
							onClick={() => void act('confirm', { method })}
						>
							Log it
						</Button>
						<Button variant="ghost" className="h-11 md:h-9" onClick={() => setConfirming(false)}>
							Cancel
						</Button>
					</div>
				) : (
					<div className="flex flex-wrap gap-g8">
						<Button
							className="h-11 md:h-9"
							disabled={busy}
							onClick={() => (other ? void act('confirm') : setConfirming(true))}
						>
							Log it
						</Button>
						<Button
							variant="outline"
							className="h-11 md:h-9"
							disabled={busy}
							onClick={() => onEdit(row)}
						>
							Edit
						</Button>
						<Button
							variant="ghost"
							className="h-11 md:h-9"
							disabled={busy}
							onClick={() => void act('dismiss')}
						>
							Not applicable
						</Button>
					</div>
				)}
			</div>
		</m.div>
	);
}
