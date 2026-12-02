import { useState } from 'react';
import { Field } from '@/components/form';
import { SectionCard } from '@/components/section-card';
import { Label } from '@/components/ui/label';
import type { ThreadReview } from '../../../shared/thread';
import type { useContacts } from '../contacts/people';
import { autofill, SuggestionLists, type useJobList } from '../dol/EmployerFields';
import { MethodSelect } from '../dol/MethodSelect';
import { DateField, pad, sourceLine, Tick } from './review-parts';
import { isInboundMessage, type ThreadEdits } from './to-apply';

/**
 * The DOL rows of the review sheet: each unticked, naming the message it comes from, dated by
 * that message. A row whose message isn't in the review is left out (it could never be saved).
 */
export function DolSection({
	uid,
	edits,
	on,
	tick,
	edit,
	contacts,
	jobs,
}: {
	uid: string;
	edits: ThreadEdits;
	on: (key: string) => boolean;
	tick: (key: string) => (checked: boolean) => void;
	edit: (fn: (values: ThreadReview) => void) => void;
	contacts: ReturnType<typeof useContacts>;
	jobs: ReturnType<typeof useJobList>;
}) {
	// Per DOL row, what the last person pick put in Contact info: a later pick may replace only that.
	const [filled, setFilled] = useState<Record<string, string>>({});
	const v = edits.values;
	const rows = v.dol.flatMap((d, idx) => {
		const ix = v.interactions.find((i) => i.key === d.interactionKey);
		return ix ? [{ d, idx, ix }] : [];
	});

	return (
		<SectionCard title="DOL" info="Ticked rows are logged for this week's DOL as things you did.">
			{rows.length === 0 ? (
				<p className="px-g21 py-g13 text-muted-foreground text-body">
					Nothing to log for DOL — only things you did count.
				</p>
			) : (
				rows.map(({ d, idx, ix }) => {
					const source = sourceLine(ix);
					const key = `dol:${d.interactionKey}`;
					const set = (fn: (row: (typeof v.dol)[number]) => void) =>
						edit((x) => {
							const row = x.dol[idx];
							if (row) fn(row);
						});
					const id = `${uid}-dol-${d.interactionKey}`;
					const inbound = isInboundMessage(edits, d.interactionKey);
					return (
						<div key={d.interactionKey} className={pad}>
							<Tick
								label={`Log for DOL: ${source}`}
								checked={on(key)}
								disabled={!on(`ix:${d.interactionKey}`) || inbound}
								onChange={tick(key)}
							>
								{source}
							</Tick>
							{inbound && (
								<p className="text-muted-foreground text-body">Only for messages you sent.</p>
							)}
							<DateField id={`${id}-date`} value={ix.date} flagged={ix.dateFlagged} />
							<div className="grid gap-g13 sm:grid-cols-2">
								<Field
									id={`${id}-position`}
									label="Position"
									list={`${id}-s-position`}
									maxLength={500}
									value={d.position}
									onChange={(e) =>
										set((r) => {
											r.position = e.target.value;
										})
									}
								/>
								<Field
									id={`${id}-employer`}
									label="Employer"
									list={`${id}-s-employer`}
									required={on(key)}
									maxLength={500}
									value={d.employer}
									onChange={(e) =>
										set((r) => {
											r.employer = e.target.value;
										})
									}
								/>
								<Field
									id={`${id}-person`}
									label="Person (name, title)"
									list={`${id}-s-person`}
									maxLength={500}
									value={d.personNameTitle}
									onChange={(e) => {
										const value = e.target.value;
										const info = autofill(
											value,
											d.contactInfo,
											filled[d.interactionKey] ?? null,
											contacts,
										);
										if (info !== null) setFilled((f) => ({ ...f, [d.interactionKey]: info }));
										set((r) => {
											r.personNameTitle = value;
											if (info !== null) r.contactInfo = info;
										});
									}}
								/>
								<div className="grid gap-g8">
									<Label htmlFor={`${id}-method`}>Method</Label>
									<MethodSelect
										id={`${id}-method`}
										value={d.method}
										required={on(key)}
										onChange={(method) =>
											set((r) => {
												r.method = method as typeof d.method;
											})
										}
									/>
								</div>
								<Field
									id={`${id}-contact`}
									label="Contact info"
									list={`${id}-s-reach`}
									maxLength={500}
									value={d.contactInfo}
									onChange={(e) =>
										set((r) => {
											r.contactInfo = e.target.value;
										})
									}
								/>
								<Field
									id={`${id}-result`}
									label="Result"
									maxLength={500}
									value={d.result}
									onChange={(e) =>
										set((r) => {
											r.result = e.target.value;
										})
									}
								/>
							</div>
							<SuggestionLists
								prefix={`${id}-s`}
								employer={d.employer}
								person={d.personNameTitle}
								jobs={jobs}
								contacts={contacts}
							/>
						</div>
					);
				})
			)}
		</SectionCard>
	);
}
