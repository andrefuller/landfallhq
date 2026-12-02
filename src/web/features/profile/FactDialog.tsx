import { useRef, useState } from 'react';
import { Field } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { FactDraft, FactKind, FactRow } from '../../../shared/api';

const hasDates = (kind: FactKind) => kind === 'role' || kind === 'education';
const hasCompany = (kind: FactKind) => hasDates(kind);
const hasTitle = (kind: FactKind) => hasDates(kind) || kind === 'project';
const hasText = (kind: FactKind) => kind !== 'role';

/** Add or edit one fact of one kind. */
export function FactDialog({
	title,
	kind,
	initial,
	groupLabels = [],
	onSave,
	onClose,
}: {
	title: string;
	kind: FactKind;
	initial: FactRow | null;
	/** Existing skill group labels, offered as suggestions. */
	groupLabels?: string[];
	onSave: (draft: FactDraft) => Promise<void>;
	onClose: () => void;
}) {
	const [company, setCompany] = useState(initial?.company ?? '');
	const [jobTitle, setJobTitle] = useState(initial?.title ?? '');
	const [text, setText] = useState(initial?.text ?? '');
	const [startYear, setStartYear] = useState(initial?.startYear?.toString() ?? '');
	const [endYear, setEndYear] = useState(initial?.endYear?.toString() ?? '');
	const [startMonth, setStartMonth] = useState(initial?.startMonth?.toString() ?? '');
	const [endMonth, setEndMonth] = useState(initial?.endMonth?.toString() ?? '');
	const [groupLabel, setGroupLabel] = useState(initial?.groupLabel ?? '');
	const [location, setLocation] = useState(initial?.location ?? '');
	const [isCurrent, setIsCurrent] = useState(initial?.isCurrent ?? false);
	const [onlyWhenRelevant, setOnlyWhenRelevant] = useState(initial?.onlyWhenRelevant ?? false);
	const [error, setError] = useState('');
	// A second click while the first save is out would add the fact twice.
	const saving = useRef(false);
	const [busy, setBusy] = useState(false);

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		if (saving.current) return;
		const draft: FactDraft = { kind };
		if (hasCompany(kind) && company.trim()) draft.company = company.trim();
		if (hasTitle(kind) && jobTitle.trim()) draft.title = jobTitle.trim();
		if (text.trim()) draft.text = text.trim();
		if (kind === 'skill' && groupLabel.trim()) draft.groupLabel = groupLabel.trim();
		if (kind === 'education' && location.trim()) draft.location = location.trim();
		if (hasDates(kind)) {
			if (startYear) draft.startYear = Number(startYear);
			if (startMonth) draft.startMonth = Number(startMonth);
			if (endYear && !isCurrent) draft.endYear = Number(endYear);
			if (endMonth && !isCurrent) draft.endMonth = Number(endMonth);
			if (isCurrent) draft.isCurrent = true;
		}
		if (kind === 'role') draft.onlyWhenRelevant = onlyWhenRelevant;
		saving.current = true;
		setBusy(true);
		try {
			await onSave(draft);
		} catch {
			setError("Couldn't save that. Check the fields and try again.");
		} finally {
			saving.current = false;
			setBusy(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
				</DialogHeader>
				<form onSubmit={submit} className="grid gap-g13">
					{hasCompany(kind) && (
						<Field
							label={kind === 'education' ? 'School' : 'Company'}
							name="company"
							value={company}
							onChange={(e) => setCompany(e.target.value)}
						/>
					)}
					{hasTitle(kind) && (
						<Field
							label={kind === 'education' ? 'Degree' : 'Title'}
							name="title"
							value={jobTitle}
							onChange={(e) => setJobTitle(e.target.value)}
						/>
					)}
					{hasDates(kind) && (
						<div className="grid grid-cols-2 gap-g13">
							<Field
								label="Start month"
								name="startMonth"
								type="number"
								min={1}
								max={12}
								value={startMonth}
								onChange={(e) => setStartMonth(e.target.value)}
							/>
							<Field
								label="Start year"
								name="startYear"
								type="number"
								value={startYear}
								onChange={(e) => setStartYear(e.target.value)}
							/>
							<Field
								label="End month"
								name="endMonth"
								type="number"
								min={1}
								max={12}
								value={endMonth}
								disabled={isCurrent}
								onChange={(e) => setEndMonth(e.target.value)}
							/>
							<Field
								label="End year"
								name="endYear"
								type="number"
								value={endYear}
								disabled={isCurrent}
								onChange={(e) => setEndYear(e.target.value)}
							/>
							<label className="col-span-2 flex h-11 items-center gap-g8 text-body md:h-auto">
								<input
									type="checkbox"
									checked={isCurrent}
									onChange={(e) => setIsCurrent(e.target.checked)}
								/>
								I still work or study here
							</label>
						</div>
					)}
					{kind === 'role' && (
						<fieldset className="grid gap-g5">
							<legend className="mb-g5 font-medium text-body">On resumes</legend>
							<label className="flex h-11 items-center gap-g8 text-body md:h-auto">
								<input
									type="radio"
									name="onResumes"
									checked={!onlyWhenRelevant}
									onChange={() => setOnlyWhenRelevant(false)}
								/>
								Always
							</label>
							<label className="flex h-11 items-center gap-g8 text-body md:h-auto">
								<input
									type="radio"
									name="onResumes"
									checked={onlyWhenRelevant}
									onChange={() => setOnlyWhenRelevant(true)}
								/>
								Only when relevant
							</label>
							<p className="text-muted-foreground text-small">
								Tailoring adds it only when it helps the job. You can still add or remove it on each
								resume.
							</p>
						</fieldset>
					)}
					{kind === 'education' && (
						<Field
							label="Location"
							name="location"
							value={location}
							onChange={(e) => setLocation(e.target.value)}
						/>
					)}
					{kind === 'skill' && (
						<div className="grid gap-g8">
							<Label htmlFor="fact-group">Group</Label>
							<Input
								id="fact-group"
								className="h-11 md:h-9"
								list="fact-groups"
								value={groupLabel}
								onChange={(e) => setGroupLabel(e.target.value)}
							/>
							<datalist id="fact-groups">
								{groupLabels.map((g) => (
									<option key={g} value={g} />
								))}
							</datalist>
						</div>
					)}
					{hasText(kind) && (
						<div className="grid gap-g8">
							<Label htmlFor="fact-text">{kind === 'education' ? 'Field of study' : 'Text'}</Label>
							<Textarea id="fact-text" value={text} onChange={(e) => setText(e.target.value)} />
						</div>
					)}
					{error && (
						<p role="alert" className="text-body text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button type="submit" className="h-11 md:h-9" disabled={busy}>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
