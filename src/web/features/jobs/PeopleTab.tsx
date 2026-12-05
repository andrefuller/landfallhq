// A job's People tab: its contacts and their roles, and linking someone to it.
import { m } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { foldMotion, pulseClass, useFold, usePulses } from '@/lib/fold';
import { getContacts } from '@/lib/shared-read';
import type { ContactListItem, JobContactRole, JobDetail } from '../../../shared/api';
import { ROLE_LABELS } from './role-labels';

const btn = 'h-11 md:h-9';

export function People({ job, onChange }: { job: JobDetail; onChange: () => Promise<void> }) {
	const [all, setAll] = useState<ContactListItem[] | null>(null);
	const [contactId, setContactId] = useState('');
	const [role, setRole] = useState<JobContactRole>('recruiter');
	const [error, setError] = useState('');
	const { leaving, fold, unfold, still } = useFold<number>();
	const { pulsing, pulse } = usePulses<number>();
	// Roles shown before the server has them; each goes once the job agrees with it.
	const [roles, setRoles] = useState<ReadonlyMap<number, JobContactRole>>(new Map());
	useEffect(() => {
		setRoles((now) => {
			const next = new Map(now);
			for (const c of job.contacts) if (now.get(c.id) === c.role) next.delete(c.id);
			return next.size === now.size ? now : next;
		});
	}, [job.contacts]);
	// Someone just linked: they flash when the reload brings them in.
	const fresh = useRef<number | null>(null);
	useEffect(() => {
		if (fresh.current !== null && job.contacts.some((c) => c.id === fresh.current)) {
			pulse(fresh.current);
			fresh.current = null;
		}
	}, [job.contacts, pulse]);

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
		} catch {
			setError("Couldn't update people for this job.");
			return false;
		}
		await onChange().catch(() => {});
		return true;
	}

	function forget(id: number) {
		setRoles((now) => {
			const next = new Map(now);
			next.delete(id);
			return next;
		});
	}

	async function changeRole(id: number, role: JobContactRole) {
		setRoles((now) => new Map(now).set(id, role));
		if (await send('PUT', id, { role })) pulse(id);
		else forget(id);
	}

	/** Folds the row away now; it comes back if the server says no. */
	async function unlink(id: number) {
		fold(id);
		if (!(await send('DELETE', id))) unfold(id);
	}

	return (
		<div className="grid gap-g21 pt-g8">
			{job.contacts.length === 0 ? (
				<p className="text-body text-muted-foreground">No one linked yet.</p>
			) : (
				<ul className="grid gap-g5">
					{job.contacts.map((c) => {
						const out = leaving.has(c.id);
						const role = roles.get(c.id) ?? c.role;
						return (
							<m.li
								key={c.id}
								{...foldMotion(out, still)}
								data-pulse={pulsing(c.id) ? 'ok' : undefined}
								className={`flex min-h-11 items-center gap-g13 overflow-hidden rounded-md ${pulsing(c.id) ? pulseClass : ''}`}
							>
								<span className="min-w-0 flex-1">
									<b className="block truncate font-semibold">{c.name}</b>
									{c.title && (
										<span className="block truncate text-body text-muted-foreground">
											{c.title}
										</span>
									)}
								</span>
								<select
									aria-label={`Role for ${c.name}`}
									className={`${selectCls} w-auto`}
									value={role ?? ''}
									// Leaving: out of reach (inert does it in browsers, this in tests too).
									disabled={out}
									onChange={(e) => void changeRole(c.id, e.target.value as JobContactRole)}
								>
									{role === null && (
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
									disabled={out}
									onClick={() => void unlink(c.id)}
								>
									Unlink
								</Button>
							</m.li>
						);
					})}
				</ul>
			)}
			{all !== null && available.length === 0 && (
				<p className="text-body text-muted-foreground">
					Add people on the{' '}
					<Link to="/contacts" className="inline-flex min-h-11 items-center underline md:min-h-0">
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
						if (!contactId) return;
						const id = Number(contactId);
						fresh.current = id;
						void send('PUT', id, { role }).then((ok) => {
							if (ok) setContactId('');
							else fresh.current = null;
						});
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
