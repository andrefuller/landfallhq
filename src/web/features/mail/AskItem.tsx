import { cn } from 'cn';
import { useState } from 'react';
import { selectCls } from '@/components/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { dateIn, zonedIso } from '../../../shared/dates';
import type { AutoKind, ProposalItem } from '../../../shared/mail';
import { AUTO_KINDS } from '../../../shared/mail-values';
import { slot, statusName, timeOf } from './itemText';

/** What they changed on an item before confirming it: only the fields that differ. */
export type Edit = Record<string, unknown>;

const ROLES = [
	['recruiter', 'Recruiter'],
	['hiring_manager', 'Hiring manager'],
	['interviewer', 'Interviewer'],
	['other', 'Other'],
] as const;

/** The sentence under an item that can be made automatic. */
const ALWAYS: Record<AutoKind, string> = {
	contact: 'add new people',
	interview: 'add new rounds',
	task: 'add tasks',
	prep: 'save prep tips',
};

/** An instant's 24-hour "HH:MM" in the zone. */
export const hhmm = (iso: string, timeZone: string) =>
	new Intl.DateTimeFormat('en-GB', {
		timeZone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}).format(new Date(iso));

/** Why an item can't be confirmed as it stands, or null. */
export function problem(p: ProposalItem, edit: Edit): string | null {
	switch (p.kind) {
		case 'interview':
			return timeOf((edit.startsAt as string | undefined) ?? p.payload.startsAt)
				? null
				: 'Set a time for the new round first.';
		case 'task':
			return String(edit.title ?? p.payload.title).trim() ? null : 'Give the task a title.';
		case 'contact':
			return String(edit.name ?? p.payload.name).trim() ? null : "Give the person's name.";
		case 'prep':
			return ((edit.tips as string[] | undefined) ?? p.payload.tips).length > 0
				? null
				: 'Add at least one prep tip, or untick it.';
		default:
			return null;
	}
}

/** The checkbox's name: what the item is, short. */
export function askName(p: ProposalItem): string {
	switch (p.kind) {
		case 'status':
			return `Mark as ${statusName(p.payload)}`;
		case 'interview':
			return 'Add a new round';
		case 'task':
			return 'Add task';
		case 'contact':
			return p.payload.existingContactId !== undefined ? 'Add an email address' : 'Add a person';
		case 'prep':
			return 'Save the prep tips';
		default:
			return 'Update from this email';
	}
}

/** One "Your OK" line: the checkbox, what it will do, and the fields they can change in place. */
export function AskItem({
	p,
	timeZone,
	ticked,
	edit,
	busy,
	onTick,
	onEdit,
	onAutomatic,
}: {
	p: ProposalItem;
	timeZone: string;
	ticked: boolean;
	edit: Edit;
	busy: boolean;
	onTick: (on: boolean) => void;
	onEdit: (patch: Edit) => void;
	onAutomatic: () => void;
}) {
	const [tipsOpen, setTipsOpen] = useState(false);
	const at =
		p.kind === 'interview' ? timeOf((edit.startsAt as string) ?? p.payload.startsAt) : null;
	const [date, setDate] = useState(at ? dateIn(at, timeZone) : '');
	const [time, setTime] = useState(at ? hhmm(at, timeZone) : '');
	const [tipText, setTipText] = useState(
		p.kind === 'prep' ? ((edit.tips as string[]) ?? p.payload.tips).join('\n') : '',
	);

	const setWhen = (d: string, t: string) => {
		setDate(d);
		setTime(t);
		onEdit({ startsAt: d && t ? zonedIso(d, t, timeZone) : undefined });
	};

	const field = 'h-11 md:h-9';
	let body: React.ReactNode = null;
	if (p.kind === 'task') {
		// As apply saves it: a time (a round's start) becomes its day in their time zone.
		const saved = p.payload.dueDate ?? '';
		const due =
			'dueDate' in edit
				? ((edit.dueDate as string | null) ?? '')
				: saved.includes('T')
					? dateIn(saved, timeZone)
					: saved;
		body = (
			<div className="mt-g5 grid gap-g8 sm:grid-cols-[1fr_auto]">
				<Input
					aria-label="Task title"
					className={field}
					value={String(edit.title ?? p.payload.title)}
					onChange={(e) => onEdit({ title: e.target.value })}
				/>
				<Input
					aria-label="Due date"
					type="date"
					className={field}
					value={due}
					onChange={(e) => onEdit({ dueDate: e.target.value || null })}
				/>
			</div>
		);
	} else if (p.kind === 'contact' && p.payload.existingContactId !== undefined) {
		// A known person: only their address is added, so nothing here to edit.
		body = (
			<p className="mt-g5 text-muted-foreground text-small [overflow-wrap:anywhere]">
				{p.payload.email} to {p.payload.name}
			</p>
		);
	} else if (p.kind === 'contact') {
		body = (
			<div className="mt-g5 grid gap-g8 sm:grid-cols-[1fr_auto]">
				<Input
					aria-label="Person's name"
					className={field}
					value={String(edit.name ?? p.payload.name)}
					onChange={(e) => onEdit({ name: e.target.value })}
				/>
				<select
					aria-label="Their role"
					className={selectCls}
					value={String(edit.role ?? p.payload.role ?? '')}
					onChange={(e) => onEdit({ role: e.target.value || undefined })}
				>
					{!p.payload.role && !edit.role && <option value="">No role</option>}
					{ROLES.map(([value, label]) => (
						<option key={value} value={value}>
							{label}
						</option>
					))}
				</select>
				<p className="text-muted-foreground text-small [overflow-wrap:anywhere] sm:col-span-2">
					{p.payload.email}
				</p>
			</div>
		);
	} else if (p.kind === 'interview') {
		body = (
			<div className="mt-g5 grid grid-cols-2 gap-g8 sm:max-w-sm">
				<Input
					aria-label="Round date"
					type="date"
					className={field}
					value={date}
					onChange={(e) => setWhen(e.target.value, time)}
				/>
				<Input
					aria-label="Round time"
					type="time"
					className={field}
					value={time}
					onChange={(e) => setWhen(date, e.target.value)}
				/>
				{p.payload.kind === 'phone_screen' && (
					<p className="col-span-2 text-muted-foreground text-small">A phone screen.</p>
				)}
			</div>
		);
	} else if (p.kind === 'prep') {
		const count = ((edit.tips as string[]) ?? p.payload.tips).length;
		body = (
			<div className="mt-g5 grid gap-g5">
				{/* Phones: collapsed to a line; from md up the tips are always open. */}
				<button
					type="button"
					aria-expanded={tipsOpen}
					className={cn(
						'min-h-11 w-fit text-left text-muted-foreground text-small underline md:hidden',
						tipsOpen && 'hidden',
					)}
					onClick={() => setTipsOpen(true)}
				>
					{count} {count === 1 ? 'tip' : 'tips'} · see and edit
				</button>
				<Textarea
					aria-label="Prep tips"
					className={cn('min-h-24', !tipsOpen && 'hidden md:flex')}
					value={tipText}
					onChange={(e) => {
						setTipText(e.target.value);
						onEdit({
							tips: e.target.value
								.split('\n')
								.map((l) => l.replace(/^\s*[-•*]\s*/, '').trim())
								.filter(Boolean),
						});
					}}
				/>
				<p className="text-muted-foreground text-small">One tip per line.</p>
			</div>
		);
	}

	const when = p.kind === 'interview' && at ? ` · ${slot(at, timeZone)}` : '';
	return (
		<div className="flex gap-g13 px-g21 py-g8 text-body">
			<label className="-m-2 flex min-h-11 min-w-11 shrink-0 items-start justify-center p-g8 pt-g8 md:m-0 md:min-h-0 md:min-w-0 md:p-0 md:pt-g3">
				<input
					type="checkbox"
					aria-label={askName(p)}
					checked={ticked}
					onChange={(e) => onTick(e.target.checked)}
					className="size-5 accent-primary md:size-4"
				/>
			</label>
			<div className="min-w-0 flex-1">
				<p>
					<b className="font-semibold">{askName(p)}</b>
					{when}
				</p>
				{body}
				{(AUTO_KINDS as readonly string[]).includes(p.kind) && (
					<p className="mt-g5 text-muted-foreground text-small">
						Always {ALWAYS[p.kind as AutoKind]} without asking?{' '}
						<button
							type="button"
							disabled={busy || problem(p, edit) !== null}
							onClick={onAutomatic}
							className="inline-flex min-h-11 items-center font-medium text-primary underline md:min-h-0"
						>
							Make this automatic
						</button>
					</p>
				)}
			</div>
		</div>
	);
}
