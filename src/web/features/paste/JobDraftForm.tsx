import { useRef, useState } from 'react';
import { Field, selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { composing } from '@/lib/keys';
import type { JobInput } from '../../../shared/api';

export function ListEditor({
	label,
	noun,
	items,
	onChange,
}: {
	label: string;
	noun: string;
	items: string[];
	onChange: (items: string[]) => void;
}) {
	const [next, setNext] = useState('');
	const add = () => {
		const v = next.trim();
		if (v) onChange([...items, v]);
		setNext('');
	};
	return (
		<div className="grid gap-g8">
			<Label htmlFor={`draft-add-${noun}`}>{label}</Label>
			<ul className="grid gap-g5">
				{items.map((it, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: items may repeat and are removed by position
					<li key={`${i}-${it}`} className="flex items-center gap-g8 text-body">
						<span className="min-w-0 flex-1">{it}</span>
						<Button
							type="button"
							variant="ghost"
							className="h-11 md:h-9"
							aria-label={`Remove ${it}`}
							onClick={() => onChange(items.filter((_, j) => j !== i))}
						>
							Remove
						</Button>
					</li>
				))}
			</ul>
			<div className="flex gap-g8">
				<Input
					id={`draft-add-${noun}`}
					aria-label={`Add a ${noun}`}
					className="h-11 md:h-9"
					maxLength={300}
					value={next}
					onChange={(e) => setNext(e.target.value)}
					onKeyDown={(e) => {
						// Not an Enter that picks a word in an input method (Japanese, Chinese…).
						if (e.key === 'Enter' && !composing(e)) {
							e.preventDefault();
							add();
						}
					}}
				/>
				<Button type="button" variant="outline" className="h-11 md:h-9" onClick={add}>
					Add
				</Button>
			</div>
		</div>
	);
}

/** Editable job draft from the paste flow. Empty fields are left out of what `onSave` gets. */
export function JobDraftForm({
	draft,
	saving,
	error,
	onSave,
}: {
	draft: JobInput;
	saving: boolean;
	error: string;
	/** `tailor`: they chose "Tailor resume", which saves the job and then opens the review. */
	onSave: (job: JobInput, then?: 'tailor') => void;
}) {
	const [v, setV] = useState(draft);
	const then = useRef<'tailor' | undefined>(undefined);
	const [mustHaves, setMust] = useState(draft.mustHaves ?? []);
	const [niceToHaves, setNice] = useState(draft.niceToHaves ?? []);
	const set = <K extends keyof JobInput>(k: K, value: JobInput[K]) =>
		setV((p) => ({ ...p, [k]: value }));
	const text = (
		k: 'title' | 'company' | 'website' | 'location' | 'applyTarget' | 'description',
	) => ({
		name: k,
		value: v[k] ?? '',
		onChange: (e: { target: { value: string } }) => set(k, e.target.value),
	});
	const num = (k: 'salaryMin' | 'salaryMax') => ({
		name: k,
		type: 'number',
		min: 0,
		value: v[k] ?? '',
		onChange: (e: { target: { value: string } }) =>
			set(k, e.target.value === '' ? undefined : Number(e.target.value)),
	});

	function submit(e: React.FormEvent) {
		e.preventDefault();
		const out: Record<string, unknown> = { ...v, mustHaves, niceToHaves };
		for (const [k, val] of Object.entries(out)) if (val === '' || val === undefined) delete out[k];
		onSave(out as unknown as JobInput, then.current);
	}

	return (
		<form onSubmit={submit} className="grid gap-g21">
			<Field label="Title" id="draft-title" required maxLength={200} {...text('title')} />
			<Field label="Company" id="draft-company" required maxLength={200} {...text('company')} />
			<Field label="Company website" id="draft-website" maxLength={500} {...text('website')} />
			<Field label="Location" id="draft-location" maxLength={500} {...text('location')} />
			<div className="grid grid-cols-2 gap-g13">
				<div className="grid gap-g8">
					<Label htmlFor="draft-workMode">Work mode</Label>
					<select
						id="draft-workMode"
						className={selectCls}
						value={v.workMode ?? ''}
						onChange={(e) => set('workMode', (e.target.value || undefined) as JobInput['workMode'])}
					>
						<option value="">Not set</option>
						<option value="remote">Remote</option>
						<option value="hybrid">Hybrid</option>
						<option value="onsite">On-site</option>
					</select>
				</div>
				<div className="grid gap-g8">
					<Label htmlFor="draft-applyMethod">How to apply</Label>
					<select
						id="draft-applyMethod"
						className={selectCls}
						value={v.applyMethod ?? ''}
						onChange={(e) =>
							set('applyMethod', (e.target.value || undefined) as JobInput['applyMethod'])
						}
					>
						<option value="">Not set</option>
						<option value="web">Web</option>
						<option value="email">Email</option>
						<option value="other">Other</option>
					</select>
				</div>
			</div>
			<div className="grid grid-cols-2 gap-g13">
				<Field label="Salary from" id="draft-salaryMin" {...num('salaryMin')} />
				<Field label="Salary to" id="draft-salaryMax" {...num('salaryMax')} />
			</div>
			<Field
				label="Apply link or email"
				id="draft-applyTarget"
				maxLength={500}
				{...text('applyTarget')}
			/>
			<div className="grid gap-g8">
				<Label htmlFor="draft-description">Description</Label>
				<Textarea id="draft-description" rows={6} maxLength={50000} {...text('description')} />
			</div>
			<ListEditor label="Must-haves" noun="must-have" items={mustHaves} onChange={setMust} />
			<ListEditor
				label="Nice-to-haves"
				noun="nice-to-have"
				items={niceToHaves}
				onChange={setNice}
			/>
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
			<div className="flex flex-wrap gap-g8">
				<Button
					type="submit"
					className="h-11 md:h-9"
					disabled={saving}
					onClick={() => {
						then.current = undefined;
					}}
				>
					Save job
				</Button>
				<Button
					type="submit"
					variant="outline"
					className="h-11 md:h-9"
					disabled={saving}
					onClick={() => {
						then.current = 'tailor';
					}}
				>
					Tailor resume
				</Button>
			</div>
		</form>
	);
}
