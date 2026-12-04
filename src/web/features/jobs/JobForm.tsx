import { useState } from 'react';
import { selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import type { JobInput } from '../../../shared/api';

/** Add-job form. Empty fields are left out so the API sees them as unset. */
/** `onSaved` gets the new job's id. */
export function JobForm({ onSaved }: { onSaved: (jobId: number) => void }) {
	const [error, setError] = useState('');
	const [saving, setSaving] = useState(false);

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = new FormData(e.currentTarget);
		const body: Record<string, string> = {};
		for (const [k, v] of f.entries()) if (typeof v === 'string' && v.trim()) body[k] = v.trim();
		setSaving(true);
		setError('');
		try {
			const made = await api.send<{ id: number }>('POST', '/api/jobs', body as unknown as JobInput);
			onSaved(made.id);
		} catch {
			setError("Couldn't save that job. Check the links are full URLs.");
			setSaving(false);
		}
	}

	const field = (name: string, label: string, props: React.ComponentProps<'input'> = {}) => (
		<div className="grid gap-g8">
			<Label htmlFor={`job-${name}`}>{label}</Label>
			<Input id={`job-${name}`} name={name} className="h-11 md:h-9" {...props} />
		</div>
	);

	return (
		<form onSubmit={submit} className="grid gap-g21 overflow-y-auto p-g21">
			{field('title', 'Title', { required: true, maxLength: 200 })}
			{field('company', 'Company', { required: true, maxLength: 200 })}
			{field('location', 'Location', { maxLength: 500 })}
			<div className="grid gap-g8">
				<Label htmlFor="job-workMode">Work mode</Label>
				<select id="job-workMode" name="workMode" className={selectCls} defaultValue="">
					<option value="">Not set</option>
					<option value="remote">Remote</option>
					<option value="hybrid">Hybrid</option>
					<option value="onsite">On-site</option>
				</select>
			</div>
			<div className="grid gap-g8">
				<Label htmlFor="job-applyMethod">How to apply</Label>
				<select id="job-applyMethod" name="applyMethod" className={selectCls} defaultValue="">
					<option value="">Not set</option>
					<option value="web">Web</option>
					<option value="email">Email</option>
					<option value="other">Other</option>
				</select>
			</div>
			{field('applyTarget', 'Apply link or email', { maxLength: 500 })}
			{field('website', 'Company website', { type: 'url' })}
			{field('sourceUrl', 'Job post link', { type: 'url' })}
			<div className="grid gap-g8">
				<Label htmlFor="job-description">Description</Label>
				<Textarea id="job-description" name="description" rows={5} maxLength={50000} />
			</div>
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
			<Button type="submit" className="h-11 md:h-9" disabled={saving}>
				Save job
			</Button>
		</form>
	);
}
