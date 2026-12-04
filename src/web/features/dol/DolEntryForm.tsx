import { useState } from 'react';
import { Field, selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { ApiError, api } from '@/lib/api';
import type { DolRow } from '../../../shared/api';
import {
	APPLIED_AT_EVENT,
	OTHER_RESOURCE,
	RESOURCES_USED,
	SECTION_LABEL,
	sectionOf,
	sectionsFor,
	TEST_ACTIVITIES,
	TEST_TYPES,
	type Ws5Section,
} from '../../../shared/ws5';
import { useContacts } from '../contacts/people';
import { EmployerFields } from './EmployerFields';
import { MethodSelect } from './MethodSelect';

export type EntryMode =
	| { kind: 'new'; type: DolRow['type'] }
	| { kind: 'edit'; row: DolRow }
	| { kind: 'confirm'; row: DolRow };

/** A required pick from the site's own choices, starting blank. */
function Choice({
	id,
	name,
	label,
	choices,
	value,
	onChange,
}: {
	id: string;
	name: string;
	label: string;
	choices: readonly string[];
	value?: string;
	onChange?: (value: string) => void;
}) {
	return (
		<div className="grid gap-g8">
			<Label htmlFor={id}>{label}</Label>
			<select
				id={id}
				name={name}
				className={selectCls}
				required
				{...(onChange
					? { value, onChange: (e) => onChange(e.target.value) }
					: { defaultValue: value })}
			>
				<option value="">Choose…</option>
				{choices.map((c) => (
					<option key={c} value={c}>
						{c}
					</option>
				))}
			</select>
		</div>
	);
}

const COPY = {
	new: { save: 'Save entry', note: "You're confirming this happened. Leave unknown fields blank." },
	edit: { save: 'Save entry', note: 'Edits are recorded in the audit log.' },
	confirm: { save: 'Log it', note: 'Fix anything that differs from what happened, then log it.' },
};

/**
 * A manual WS5 entry, an edit of a logged row, or a suggestion confirmed with corrections.
 * Unknown text fields stay empty strings; nothing is filled in on the user's behalf.
 */
export function DolEntryForm({
	mode,
	today,
	onClose,
	onSaved,
}: {
	mode: EntryMode;
	today: string;
	onClose: () => void;
	/** The entry saved, so the page can flash it. */
	onSaved: (id: number) => void;
}) {
	const contacts = useContacts();
	const row = mode.kind === 'new' ? null : mode.row;
	const type = mode.kind === 'new' ? mode.type : mode.row.type;
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState('');
	const copy = COPY[mode.kind];
	// A new employer contact starts as an application (its method starts as Web site).
	const [section, setSection] = useState<Ws5Section>(
		row ? sectionOf(row) : type === 'employer_contact' ? 'application' : 'job_search',
	);
	// A career center row from before Resources Used existed keeps its text as the explanation.
	const [resource, setResource] = useState(
		row?.choice ||
			(row && sectionOf(row) === 'career_center' && row.activity ? OTHER_RESOURCE : ''),
	);
	// The row's pick when it's one of the list; blank otherwise.
	const chosen = (list: readonly string[], field: 'choice' | 'testActivity' = 'choice') =>
		row && list.includes(row[field]) ? row[field] : '';

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const form = e.currentTarget;
		if (!form.checkValidity()) {
			form.reportValidity();
			return;
		}
		const f = new FormData(form);
		const text = (k: string) => String(f.get(k) ?? '').trim();
		const values: Record<string, string> =
			type === 'employer_contact'
				? Object.fromEntries(
						[
							'date',
							'employer',
							'employerAddress',
							'method',
							'position',
							'personNameTitle',
							'contactInfo',
							'result',
						].map((k) => [k, text(k)]),
					)
				: Object.fromEntries(
						['date', 'activity', 'employer', 'choice', 'testActivity'].map((k) => [k, text(k)]),
					);
		values.section = section;
		// Required by the WS5 section; checkValidity covers it, this keeps it true without the DOM.
		if (!(type === 'employer_contact' ? values.employer : values.activity || values.employer))
			return;

		const changed = row
			? Object.fromEntries(
					Object.entries(values).filter(([k, v]) =>
						// The section is unchanged when it's still what the row would show.
						k === 'section' ? v !== sectionOf(row) : v !== row[k as keyof DolRow],
					),
				)
			: null;
		setSaving(true);
		setError('');
		try {
			if (mode.kind === 'new')
				return onSaved((await api.send<DolRow>('POST', '/api/dol', { type, ...values })).id);
			if (mode.kind === 'confirm')
				await api.send('POST', `/api/dol/${mode.row.id}/confirm`, changed);
			else if (Object.keys(changed ?? {}).length > 0)
				await api.send('PATCH', `/api/dol/${mode.row.id}`, changed);
			onSaved(mode.row.id);
		} catch (err) {
			const status = err instanceof ApiError ? err.status : 0;
			// 409: the suggestion was already logged, or its interview was cancelled.
			setError(
				status === 409 && mode.kind === 'confirm'
					? 'This was already logged, or its interview was cancelled.'
					: status === 400
						? "Couldn't save that. The date can't be in the future."
						: "Couldn't save that. Try again.",
			);
			setSaving(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>
						{mode.kind === 'confirm'
							? 'Log this suggestion'
							: type === 'employer_contact'
								? 'Employer contact'
								: 'Other work search activity'}
					</DialogTitle>
					<DialogDescription>{copy.note}</DialogDescription>
				</DialogHeader>
				<form onSubmit={submit} noValidate className="grid gap-g13">
					<Field
						label="Date"
						id="dol-date"
						name="date"
						type="date"
						max={today}
						defaultValue={row?.date ?? today}
						required
					/>
					<div className="grid gap-g8">
						<Label htmlFor="dol-section">Kind of activity</Label>
						<select
							id="dol-section"
							className={selectCls}
							value={section}
							onChange={(e) => setSection(e.target.value as Ws5Section)}
						>
							{sectionsFor(type).map((s) => (
								<option key={s} value={s}>
									{SECTION_LABEL[s]}
								</option>
							))}
						</select>
					</div>
					{type === 'employer_contact' ? (
						<>
							<EmployerFields row={row} contacts={contacts} />
							<div className="grid gap-g8">
								<Label htmlFor="dol-method">Method</Label>
								{/* Keyed by kind: an interview only takes its real methods. */}
								<MethodSelect
									key={section}
									id="dol-method"
									name="method"
									section={section}
									defaultValue={row?.method || (section === 'application' ? 'Web site' : '')}
								/>
							</div>
						</>
					) : (
						<OtherFields
							section={section}
							row={row}
							resource={resource}
							onResource={setResource}
							chosen={chosen}
						/>
					)}
					{error && (
						<p role="alert" className="text-body text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button type="button" variant="outline" className="h-11 md:h-9" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" className="h-11 md:h-9" disabled={saving}>
							{saving ? (mode.kind === 'confirm' ? 'Logging…' : 'Saving…') : copy.save}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** An other activity's fields: what the site asks for its Activity Description, in its words. */
function OtherFields({
	section,
	row,
	resource,
	onResource,
	chosen,
}: {
	section: Ws5Section;
	row: DolRow | null;
	resource: string;
	onResource: (value: string) => void;
	chosen: (list: readonly string[], field?: 'choice' | 'testActivity') => string;
}) {
	const text = (label: string, name: 'activity' | 'employer', required: boolean, extra = {}) => (
		<Field
			key={`${section}-${name}`}
			label={required ? label : `${label} (optional)`}
			id={`dol-${name}`}
			name={name}
			maxLength={500}
			defaultValue={row?.[name] ?? ''}
			required={required}
			{...extra}
		/>
	);
	switch (section) {
		case 'career_center':
			return (
				<>
					{text('Local career center name', 'employer', true)}
					<Choice
						id="dol-choice"
						name="choice"
						label="Resources used"
						choices={RESOURCES_USED}
						value={resource}
						onChange={onResource}
					/>
					{resource === OTHER_RESOURCE && text('Other, please explain', 'activity', true)}
				</>
			);
		case 'job_fair':
			return (
				<>
					{text('Activity name or description', 'activity', true, {
						placeholder: 'e.g. Brooklyn tech career fair',
					})}
					{text('Activity location', 'employer', false)}
					<Choice
						key="job_fair"
						id="dol-choice"
						name="choice"
						label="Did you apply for or submit your resume for any jobs?"
						choices={APPLIED_AT_EVENT}
						value={chosen(APPLIED_AT_EVENT)}
					/>
				</>
			);
		case 'agency':
			// The site asks only its name; an older row's description is kept with it.
			return (
				<Field
					key="agency"
					label="Name of agency, placement service, union, school or professional organization"
					id="dol-employer"
					name="employer"
					maxLength={500}
					defaultValue={row?.employer || row?.activity || ''}
					required
				/>
			);
		case 'test':
			return (
				<>
					<Choice
						key="test"
						id="dol-choice"
						name="choice"
						label="Type of test or exam"
						choices={TEST_TYPES}
						value={chosen(TEST_TYPES)}
					/>
					<Choice
						id="dol-test-activity"
						name="testActivity"
						label="Test or exam activity"
						choices={TEST_ACTIVITIES}
						value={chosen(TEST_ACTIVITIES, 'testActivity')}
					/>
					{text('Name or description of test or exam', 'activity', true)}
				</>
			);
		default:
			return text('Describe your activity', 'activity', true, {
				placeholder: 'e.g. Searched LinkedIn for product design roles and saved 3 leads',
			});
	}
}
