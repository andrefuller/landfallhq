// A job's People tab: its contacts and their roles, and linking someone to it.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { getContacts } from '@/lib/shared-read';
import type { ContactListItem, JobContactRole, JobDetail } from '../../../shared/api';
import { ROLE_LABELS } from './role-labels';

const btn = 'h-11 md:h-9';

export function People({ job, onChange }: { job: JobDetail; onChange: () => Promise<void> }) {
	const [all, setAll] = useState<ContactListItem[] | null>(null);
	const [contactId, setContactId] = useState('');
	const [role, setRole] = useState<JobContactRole>('recruiter');
	const [error, setError] = useState('');

	useEffect(() => {
		getContacts().then(
			(contacts) => setAll(contacts),
			() => setAll([]),
		);
	}, []);

	const linked = new Set(job.contacts.map((c) => c.id));
	const available = (all ?? []).filter((c) => !linked.has(c.id));

	async function send(method: 'PUT' | 'DELETE', id: number, body?: unknown) {
		setError('');
		try {
			await api.send(method, `/api/jobs/${job.id}/contacts/${id}`, body);
			await onChange();
		} catch {
			setError("Couldn't update people for this job.");
		}
	}

	return (
		<div className="grid gap-g21 pt-g8">
			{job.contacts.length === 0 ? (
				<p className="text-body text-muted-foreground">No one linked yet.</p>
			) : (
				<ul className="grid gap-g5">
					{job.contacts.map((c) => (
						<li key={c.id} className="flex min-h-11 items-center gap-g13">
							<span className="min-w-0 flex-1">
								<b className="block truncate font-semibold">{c.name}</b>
								{c.title && (
									<span className="block truncate text-body text-muted-foreground">{c.title}</span>
								)}
							</span>
							<select
								aria-label={`Role for ${c.name}`}
								className={`${selectCls} w-auto`}
								value={c.role ?? ''}
								onChange={(e) => void send('PUT', c.id, { role: e.target.value })}
							>
								{c.role === null && (
									<option value="" disabled>
										Choose a role
									</option>
								)}
								{Object.entries(ROLE_LABELS).map(([value, label]) => (
									<option key={value} value={value}>
										{label}
									</option>
								))}
							</select>
							<Button
								variant="ghost"
								className={btn}
								aria-label={`Unlink ${c.name}`}
								onClick={() => void send('DELETE', c.id)}
							>
								Unlink
							</Button>
						</li>
					))}
				</ul>
			)}
			{all !== null && available.length === 0 && (
				<p className="text-body text-muted-foreground">
					Add people on the{' '}
					<Link to="/contacts" className="underline">
						Contacts page
					</Link>{' '}
					to link them here.
				</p>
			)}
			{available.length > 0 && (
				<form
					className="flex flex-wrap items-end gap-g8"
					onSubmit={(e) => {
						e.preventDefault();
						if (contactId)
							void send('PUT', Number(contactId), { role }).then(() => setContactId(''));
					}}
				>
					<div className="grid flex-1 gap-g8">
						<Label htmlFor="jp-link-contact">Link contact</Label>
						<select
							id="jp-link-contact"
							className={selectCls}
							value={contactId}
							onChange={(e) => setContactId(e.target.value)}
						>
							<option value="">Choose someone</option>
							{available.map((c) => (
								<option key={c.id} value={c.id}>
									{c.name}
									{c.company ? ` (${c.company})` : ''}
								</option>
							))}
						</select>
					</div>
					<div className="grid gap-g8">
						<Label htmlFor="jp-link-role">Role</Label>
						<select
							id="jp-link-role"
							className={selectCls}
							value={role}
							onChange={(e) => setRole(e.target.value as JobContactRole)}
						>
							{Object.entries(ROLE_LABELS).map(([value, label]) => (
								<option key={value} value={value}>
									{label}
								</option>
							))}
						</select>
					</div>
					<Button type="submit" variant="outline" className={btn} disabled={!contactId}>
						Link
					</Button>
				</form>
			)}
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}
