import { cn } from 'cn';
import { selectCls } from '@/components/form';
import { Segmented } from '@/components/segmented';
import { Label } from '@/components/ui/label';
import type { ContactDraft, FieldConflict, ThreadInteraction } from '../../../shared/thread';
import { DATE_FLAG } from '../../../shared/thread-values';

export const CONTACT_LABELS: Record<keyof ContactDraft, string> = {
	name: 'Name',
	title: 'Title',
	company: 'Company',
	email: 'Email',
	phone: 'Phone',
	linkedinUrl: 'LinkedIn',
	bookingUrl: 'Booking link',
};
export const JOB_LABELS: Record<string, string> = {
	title: 'Title',
	location: 'Location',
	workMode: 'Work mode',
};
export const tagCls =
	'shrink-0 rounded-full border border-border px-g8 py-g3 text-muted-foreground text-small';
export const pad = 'grid gap-g13 px-g21 py-g13';

/** The message a DOL row comes from, so a wrong one is obvious (Review Focus 1). */
const SOURCE: Record<ThreadInteraction['kind'], string> = {
	message: 'You sent',
	call: 'Call',
	interview: 'Interview',
};
export function sourceLine(i: Pick<ThreadInteraction, 'kind' | 'summary'>): string {
	return `From: ${SOURCE[i.kind]} "${i.summary}"`;
}

export function Tick({
	label,
	checked,
	disabled,
	onChange,
	children,
}: {
	label: string;
	checked: boolean;
	disabled?: boolean;
	onChange: (on: boolean) => void;
	children?: React.ReactNode;
}) {
	return (
		<label className="flex min-h-11 items-center gap-g8 text-body md:min-h-9">
			<input
				type="checkbox"
				aria-label={label}
				className="size-4 shrink-0"
				checked={checked}
				disabled={disabled}
				onChange={(e) => onChange(e.target.checked)}
			/>
			<span className={cn('min-w-0 flex-1', !checked && 'text-muted-foreground')}>
				{children ?? label}
			</span>
		</label>
	);
}

/** A date with the flag when the thread didn't state it; an input when `onChange` is given. */
export function DateField({
	id,
	value,
	flagged,
	max,
	required,
	onChange,
}: {
	id: string;
	value: string;
	flagged: boolean;
	max?: string;
	required?: boolean;
	onChange?: (value: string) => void;
}) {
	return (
		<div className="grid gap-g8">
			{onChange ? (
				<Label htmlFor={id}>Date</Label>
			) : (
				<span className="text-body font-medium">Date</span>
			)}
			<div className="flex flex-wrap items-center gap-g8">
				{onChange ? (
					<input
						id={id}
						type="date"
						required={required}
						max={max}
						className={cn(selectCls, 'w-fit')}
						value={value}
						onChange={(e) => onChange(e.target.value)}
					/>
				) : (
					<span className="text-body">{value}</span>
				)}
				{flagged && <span className="text-warn text-small">{DATE_FLAG}</span>}
			</div>
		</div>
	);
}

export function Conflict({
	conflict,
	label,
	mine,
	use,
	onUse,
}: {
	conflict: FieldConflict;
	/** The field's name in words. */
	label: string;
	mine: string;
	use: boolean;
	onUse: (message: boolean) => void;
}) {
	return (
		<div className="grid gap-g8 text-body">
			<p>
				<span className="text-muted-foreground">{label}: </span>
				{`${mine}: ${conflict.existing} · In the message: ${conflict.incoming}`}
			</p>
			<Segmented
				label={`Which ${label}`}
				value={use ? 'message' : 'mine'}
				options={[
					{ value: 'mine', label: 'Keep mine' },
					{ value: 'message', label: 'Message' },
				]}
				onChange={(v) => onUse(v === 'message')}
				className="w-full *:flex-1 sm:w-auto sm:*:flex-none"
			/>
		</div>
	);
}
