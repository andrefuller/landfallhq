import { XIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Field, selectCls } from '@/components/form';
import { SectionCard } from '@/components/section-card';
import { InfoTip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import type { InteractionChannel, InteractionDirection, JobContactRole } from '../../../shared/api';
import { CHANNEL_LABELS, INTERACTION_CHANNELS } from '../../../shared/api-values';
import type { ContactDraft, ThreadApplied, ThreadReview } from '../../../shared/thread';
import { useContacts } from '../contacts/people';
import { useJobList } from '../dol/EmployerFields';
import { INTERVIEW_KINDS } from '../interviews/InterviewForm';
import { ROLE_LABELS } from '../jobs/role-labels';
import { DolSection } from './DolSection';
import { CONTACT_LABELS, Conflict, DateField, JOB_LABELS, pad, Tick, tagCls } from './review-parts';
import {
	countOn,
	defaultEdits,
	isOn,
	jobFromChoice,
	type ThreadEdits,
	toApply,
	withEmployerSlot,
} from './to-apply';

const WORK_MODES = ['remote', 'hybrid', 'onsite'] as const;

/** Review sheet for a pasted thread: tick and edit each proposal, then save them in one go. */
export function ThreadReviewSheet({
	review: proposed,
	onApplied,
	onClose,
}: {
	review: ThreadReview;
	onApplied: (applied: ThreadApplied) => void;
	onClose: () => void;
}) {
	const uid = useId();
	const dol = useDol().enabled;
	const contacts = useContacts();
	const jobs = useJobList();
	// No job title in the message and several jobs at the employer: the one they pick.
	const [chosenId, setChosenId] = useState<number | null>(null);
	const chosen = proposed.job
		? null
		: (proposed.jobChoices?.find((c) => c.id === chosenId) ?? null);
	const review = useMemo(() => {
		const r = withEmployerSlot(proposed);
		return chosen ? { ...r, job: jobFromChoice(chosen) } : r;
	}, [proposed, chosen]);
	const [edits, setEdits] = useState<ThreadEdits>(() => defaultEdits(review));
	const choose = (id: number | null) => {
		setChosenId(id);
		const c = proposed.jobChoices?.find((j) => j.id === id);
		setEdits((e) => ({
			...e,
			ticks: { ...e.ticks, job: c !== undefined },
			values: { ...e.values, job: c ? jobFromChoice(c) : null },
		}));
	};
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const v = edits.values;
	const on = (k: string) => isOn(review, edits, k);
	const tick = (k: string) => (checked: boolean) =>
		setEdits((e) => ({ ...e, ticks: { ...e.ticks, [k]: checked } }));
	const edit = (fn: (values: ThreadReview) => void) =>
		setEdits((e) => {
			const values = structuredClone(e.values);
			fn(values);
			return { ...e, values };
		});
	// A DOL row ticked before its message became inbound comes back unticked, not silently ticked.
	const setDirection = (idx: number, key: string, direction: InteractionDirection) =>
		setEdits((e) => {
			const values = structuredClone(e.values);
			const t = values.interactions[idx];
			if (t) t.direction = direction;
			const ticks = direction === 'inbound' ? { ...e.ticks, [`dol:${key}`]: false } : e.ticks;
			return { ...e, values, ticks };
		});
	const pickSide = (k: string) => (message: boolean) =>
		setEdits((e) => ({ ...e, useIncoming: { ...e.useIncoming, [k]: message } }));
	const n = countOn(review, edits);

	async function confirm(e: React.FormEvent) {
		e.preventDefault();
		// Activity on no job and no contact would show nowhere: the server refuses it too.
		const activity = v.interactions.some((i) => on(`ix:${i.key}`));
		if (activity && !on('job') && !on('contact')) {
			setError(
				proposed.jobChoices?.length
					? 'Pick the job this is about, or save it on a contact.'
					: 'Save these on a job or a contact, or untick them.',
			);
			return;
		}
		setBusy(true);
		setError('');
		try {
			onApplied(
				await api.send<ThreadApplied>('POST', '/api/paste/thread/apply', toApply(review, edits)),
			);
		} catch (err) {
			setError(
				err instanceof ApiError && err.status === 400
					? "Couldn't save these. Check no date is in the future, or paste the thread again."
					: "Couldn't save. Try again.",
			);
		} finally {
			setBusy(false);
		}
	}

	const contact = review.contact;
	const vContact = v.contact;
	const contactFields = (
		contact?.existingId === null
			? (Object.keys(CONTACT_LABELS) as (keyof ContactDraft)[])
			: (contact?.fill ?? [])
	) as (keyof ContactDraft)[];
	const job = review.job;
	const vJob = v.job;
	const jobFields =
		job?.existingId === null
			? Object.keys(JOB_LABELS)
			: (job?.fill ?? []).filter((f) => f in JOB_LABELS);

	return (
		<Sheet open onOpenChange={(open) => !open && onClose()}>
			<SheetContent
				showCloseButton={false}
				className="inset-0 h-dvh w-full gap-0 sm:left-auto sm:max-w-[540px]"
			>
				<SheetHeader className="gap-g5 border-border border-b p-g21 pb-g13">
					<div className="flex items-center gap-g5">
						<SheetClose asChild>
							<Button
								variant="ghost"
								size="icon"
								aria-label="Close"
								className="-ml-3 size-11 sm:order-last sm:-mr-2 sm:ml-auto md:size-8"
							>
								<XIcon aria-hidden />
							</Button>
						</SheetClose>
						<SheetTitle>Review thread</SheetTitle>
						<InfoTip label="About review thread">
							Nothing is saved until you confirm. Untick anything that's wrong.
						</InfoTip>
					</div>
					<SheetDescription>
						{`${CHANNEL_LABELS[review.channel]} · ${review.direction} · pasted ${review.pasteDate}`}
					</SheetDescription>
				</SheetHeader>
				<form onSubmit={confirm} className="flex min-h-0 flex-1 flex-col">
					<div className="min-h-0 flex-1 space-y-g21 overflow-y-auto p-g21">
						{review.storedSubject && (
							<p className="text-body text-muted-foreground">
								{`Part of this thread is already in the app (${review.storedSubject}). Tasks you already have open and rounds already scheduled at the same time are skipped when you save.`}
							</p>
						)}
						{contact && vContact && (
							<SectionCard
								title="Contact"
								meta={contact.existingId === null ? 'New' : 'In your contacts'}
							>
								<div className={pad}>
									<Tick label="Save contact" checked={on('contact')} onChange={tick('contact')}>
										{vContact.draft.name}
									</Tick>
									{contactFields.map((f) => (
										<Field
											key={f}
											id={`${uid}-c-${f}`}
											label={CONTACT_LABELS[f]}
											value={vContact.draft[f] ?? ''}
											required={f === 'name' && on('contact')}
											maxLength={f === 'linkedinUrl' || f === 'bookingUrl' ? 2000 : 200}
											onChange={(e) =>
												edit((x) => {
													if (x.contact) x.contact.draft[f] = e.target.value;
												})
											}
										/>
									))}
									{contact.conflicts.map((c) => (
										<Conflict
											key={c.field}
											conflict={c}
											label={CONTACT_LABELS[c.field as keyof ContactDraft] ?? c.field}
											mine="In your contacts"
											use={!!edits.useIncoming[`contact.${c.field}`]}
											onUse={pickSide(`contact.${c.field}`)}
										/>
									))}
								</div>
							</SectionCard>
						)}

						{(review.employer || review.agency) && (
							<SectionCard title="Companies">
								{(['employer', 'agency'] as const).map((side) => {
									const p = review[side];
									const val = v[side];
									if (!p || !val) return null;
									const label = side === 'employer' ? 'Employer' : 'Recruiting agency';
									return (
										<div key={side} className={pad}>
											<Tick label={`Save ${side}`} checked={on(side)} onChange={tick(side)}>
												{label}{' '}
												<span className={tagCls}>
													{p.existingId === null ? 'New' : 'In your companies'}
												</span>
											</Tick>
											<Field
												id={`${uid}-${side}-name`}
												label={`${label} name`}
												value={val.name}
												required={on(side)}
												maxLength={200}
												readOnly={p.existingId !== null}
												placeholder={
													side === 'employer' && review.agency
														? `Not named in the message (recruiter at ${review.agency.name})`
														: 'Not named in the message'
												}
												onChange={(e) =>
													edit((x) => {
														const co = x[side];
														if (co) co.name = e.target.value;
													})
												}
											/>
											{p.website && (
												<>
													<Tick
														label={`Use the suggested website for ${val.name}`}
														checked={!!edits.ticks[`${side}Website`] && on(side)}
														disabled={!on(side)}
														onChange={tick(`${side}Website`)}
													>
														Use the suggested website
													</Tick>
													<Field
														id={`${uid}-${side}-site`}
														label="Website"
														type="url"
														value={val.website ?? ''}
														maxLength={2000}
														onChange={(e) =>
															edit((x) => {
																const co = x[side];
																if (co) co.website = e.target.value;
															})
														}
													/>
												</>
											)}
										</div>
									);
								})}
							</SectionCard>
						)}

						{review.unmatched && (
							<p className="text-body text-muted-foreground">
								This is the email waiting in Unmatched (“{review.unmatched.subject}”). Saving it on
								a job takes it off that list.
							</p>
						)}

						{!proposed.job && proposed.jobChoices && proposed.jobChoices.length > 0 && (
							<SectionCard title="Which job is this about?">
								<div className={pad}>
									<Label htmlFor={`${uid}-job-choice`}>Job</Label>
									<select
										id={`${uid}-job-choice`}
										className={selectCls}
										value={chosenId ?? ''}
										onChange={(e) => choose(e.target.value ? Number(e.target.value) : null)}
									>
										<option value="">None of these</option>
										{proposed.jobChoices.map((c) => (
											<option key={c.id} value={c.id}>
												{c.title} ({c.status})
											</option>
										))}
									</select>
								</div>
							</SectionCard>
						)}

						{job && vJob && (
							<SectionCard title="Job" meta={job.existingId === null ? 'New' : 'In your pipeline'}>
								<div className={pad}>
									<Tick
										label="Save job"
										checked={on('job')}
										disabled={job.existingId === null && !on('employer')}
										onChange={tick('job')}
									>
										{vJob.title}
										{job.existingId === null && !on('employer') && (
											<span className="block text-muted-foreground text-small">
												{v.employer?.name.trim()
													? 'A new job needs its employer ticked.'
													: "Type the employer's name under Companies to save this job."}
											</span>
										)}
									</Tick>
									{jobFields.map((f) =>
										f === 'workMode' ? (
											<div key={f} className="grid gap-g8">
												<Label htmlFor={`${uid}-j-workMode`}>Work mode</Label>
												<select
													id={`${uid}-j-workMode`}
													className={selectCls}
													value={vJob.workMode ?? ''}
													onChange={(e) =>
														edit((x) => {
															if (x.job)
																x.job.workMode = (e.target.value || null) as typeof vJob.workMode;
														})
													}
												>
													<option value="">Not stated</option>
													{WORK_MODES.map((m) => (
														<option key={m} value={m}>
															{m}
														</option>
													))}
												</select>
											</div>
										) : (
											<Field
												key={f}
												id={`${uid}-j-${f}`}
												label={JOB_LABELS[f] ?? f}
												value={(f === 'title' ? vJob.title : vJob.location) ?? ''}
												required={f === 'title' && on('job')}
												maxLength={f === 'title' ? 200 : 500}
												onChange={(e) =>
													edit((x) => {
														if (!x.job) return;
														if (f === 'title') x.job.title = e.target.value;
														else x.job.location = e.target.value;
													})
												}
											/>
										),
									)}
									{job.conflicts.map((c) => (
										<Conflict
											key={c.field}
											conflict={c}
											label={JOB_LABELS[c.field] ?? c.field}
											mine="In your pipeline"
											use={!!edits.useIncoming[`job.${c.field}`]}
											onUse={pickSide(`job.${c.field}`)}
										/>
									))}
									{vJob.notes !== null && (
										<div className="grid gap-g8">
											<Label htmlFor={`${uid}-j-notes`}>
												{job.existingId === null ? 'Notes' : 'Add to notes'}
											</Label>
											<Textarea
												id={`${uid}-j-notes`}
												rows={4}
												maxLength={10_000}
												value={vJob.notes}
												onChange={(e) =>
													edit((x) => {
														if (x.job) x.job.notes = e.target.value;
													})
												}
											/>
										</div>
									)}
								</div>
								{contact && (
									<div className={pad}>
										<Tick
											label="Link contact to job"
											checked={on('jobRole')}
											disabled={!on('contact') || !on('job')}
											onChange={tick('jobRole')}
										>
											Link {vContact?.draft.name} to this job
										</Tick>
										<div className="grid gap-g8">
											<Label htmlFor={`${uid}-role`}>Role</Label>
											<select
												id={`${uid}-role`}
												className={selectCls}
												value={v.jobRole}
												onChange={(e) =>
													edit((x) => {
														x.jobRole = e.target.value as JobContactRole;
													})
												}
											>
												{Object.entries(ROLE_LABELS).map(([value, label]) => (
													<option key={value} value={value}>
														{label}
													</option>
												))}
											</select>
										</div>
									</div>
								)}
							</SectionCard>
						)}

						{v.interactions.length > 0 && (
							<SectionCard title="Conversation">
								{v.interactions.map((i, idx) => (
									<div key={i.key} className={pad}>
										<Tick
											label={`Save interaction: ${i.summary}`}
											checked={on(`ix:${i.key}`)}
											onChange={tick(`ix:${i.key}`)}
										>
											{CHANNEL_LABELS[i.channel]} · {i.direction}
										</Tick>
										{i.alreadyLogged && (
											<p className="text-small text-muted-foreground">
												Already logged. Tick it if this is a different message.
											</p>
										)}
										<DateField
											id={`${uid}-ix-${i.key}-date`}
											value={i.date}
											flagged={i.dateFlagged}
											max={review.pasteDate}
											required={on(`ix:${i.key}`)}
											onChange={(date) =>
												edit((x) => {
													const t = x.interactions[idx];
													if (t) t.date = date;
												})
											}
										/>
										<div className="grid grid-cols-2 gap-g13">
											<div className="grid gap-g8">
												<Label htmlFor={`${uid}-ix-${i.key}-ch`}>Channel</Label>
												<select
													id={`${uid}-ix-${i.key}-ch`}
													className={selectCls}
													value={i.channel}
													onChange={(e) =>
														edit((x) => {
															const t = x.interactions[idx];
															if (t) t.channel = e.target.value as InteractionChannel;
														})
													}
												>
													{INTERACTION_CHANNELS.map((c) => (
														<option key={c} value={c}>
															{CHANNEL_LABELS[c]}
														</option>
													))}
												</select>
											</div>
											<div className="grid gap-g8">
												<Label htmlFor={`${uid}-ix-${i.key}-dir`}>Direction</Label>
												<select
													id={`${uid}-ix-${i.key}-dir`}
													className={selectCls}
													value={i.direction}
													onChange={(e) =>
														setDirection(idx, i.key, e.target.value as InteractionDirection)
													}
												>
													<option value="inbound">Inbound</option>
													<option value="outbound">Outbound</option>
												</select>
											</div>
										</div>
										<div className="grid gap-g8">
											<Label htmlFor={`${uid}-ix-${i.key}-sum`}>Summary</Label>
											<Textarea
												id={`${uid}-ix-${i.key}-sum`}
												rows={3}
												required={on(`ix:${i.key}`)}
												maxLength={5000}
												value={i.summary}
												onChange={(e) =>
													edit((x) => {
														const t = x.interactions[idx];
														if (t) t.summary = e.target.value;
													})
												}
											/>
										</div>
									</div>
								))}
							</SectionCard>
						)}

						{v.task && (
							<SectionCard title="Next step">
								<div className={pad}>
									<Tick label="Add task" checked={on('task')} onChange={tick('task')}>
										Add a task
									</Tick>
									<Field
										id={`${uid}-task-title`}
										label="Task"
										value={v.task.title}
										required={on('task')}
										maxLength={500}
										onChange={(e) =>
											edit((x) => {
												if (x.task) x.task.title = e.target.value;
											})
										}
									/>
									<Field
										id={`${uid}-task-due`}
										label="Due"
										type="date"
										className="h-11 w-fit md:h-9"
										value={v.task.dueDate ?? ''}
										onChange={(e) =>
											edit((x) => {
												if (x.task) x.task.dueDate = e.target.value || null;
											})
										}
									/>
								</div>
							</SectionCard>
						)}

						{v.interview && (
							<SectionCard title="Interview">
								<div className={pad}>
									<Tick
										label="Add interview"
										checked={on('interview')}
										disabled={!on('job')}
										onChange={tick('interview')}
									>
										Add an interview round
										{!on('job') && (
											<span className="block text-muted-foreground text-small">
												Needs the job ticked.
											</span>
										)}
									</Tick>
									<div className="grid gap-g8">
										<Label htmlFor={`${uid}-iv-kind`}>Type</Label>
										<select
											id={`${uid}-iv-kind`}
											className={selectCls}
											value={v.interview.kind}
											onChange={(e) =>
												edit((x) => {
													if (x.interview)
														x.interview.kind = e.target.value as typeof v.interview.kind;
												})
											}
										>
											{INTERVIEW_KINDS.map((k) => (
												<option key={k.value} value={k.value}>
													{k.label}
												</option>
											))}
										</select>
									</div>
									<div className="grid grid-cols-2 gap-g13">
										<Field
											id={`${uid}-iv-date`}
											label="Date"
											type="date"
											required={on('interview')}
											value={v.interview.date ?? ''}
											onChange={(e) =>
												edit((x) => {
													if (x.interview) x.interview.date = e.target.value || null;
												})
											}
										/>
										<Field
											id={`${uid}-iv-time`}
											label="Time"
											type="time"
											required={on('interview')}
											value={v.interview.time ?? ''}
											onChange={(e) =>
												edit((x) => {
													if (x.interview) x.interview.time = e.target.value || null;
												})
											}
										/>
									</div>
									<Field
										id={`${uid}-iv-people`}
										label="People"
										maxLength={500}
										value={v.interview.people}
										onChange={(e) =>
											edit((x) => {
												if (x.interview) x.interview.people = e.target.value;
											})
										}
									/>
									<Field
										id={`${uid}-iv-location`}
										label="Location or link"
										maxLength={500}
										value={v.interview.location}
										onChange={(e) =>
											edit((x) => {
												if (x.interview) x.interview.location = e.target.value;
											})
										}
									/>
								</div>
							</SectionCard>
						)}

						{review.rejection && (
							<SectionCard title="Status">
								<div className={pad}>
									<Tick
										label="Move to Rejected"
										checked={on('rejection')}
										disabled={!on('job')}
										onChange={tick('rejection')}
									>
										Move to Rejected
										{!on('job') && (
											<span className="block text-muted-foreground text-small">
												Needs the job ticked.
											</span>
										)}
									</Tick>
									<p className="text-muted-foreground text-body">
										Only if they said no. Needs your tick.
									</p>
								</div>
							</SectionCard>
						)}

						{dol && (
							<DolSection
								uid={uid}
								edits={edits}
								on={on}
								tick={tick}
								edit={edit}
								contacts={contacts}
								jobs={jobs}
							/>
						)}
					</div>
					<div className="grid gap-g8 border-border border-t p-g21 pb-[max(1rem,env(safe-area-inset-bottom))]">
						{error && (
							<p role="alert" className="text-destructive text-body">
								{error}
							</p>
						)}
						<div className="flex justify-end gap-g8">
							<Button type="button" variant="outline" className="h-11 md:h-9" onClick={onClose}>
								Cancel
							</Button>
							<Button type="submit" className="h-11 md:h-9" disabled={busy || n === 0}>
								{`Save ${n} ${n === 1 ? 'item' : 'items'}`}
							</Button>
						</div>
					</div>
				</form>
			</SheetContent>
		</Sheet>
	);
}
