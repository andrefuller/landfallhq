import { useId, useState } from 'react';
import { selectCls } from '@/components/form';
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
import { api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import type { ContactDetail } from '../../../shared/api';
import { personLabel, useContacts } from './people';

const btn = 'h-11 md:h-9';
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** "2 jobs, 3 calls and emails and 1 task": what this contact has, or null when nothing. */
function holdings(c: ContactDetail): string | null {
	const parts = [
		c.jobs.length > 0 && many(c.jobs.length, 'job'),
		c.interactions.length > 0 && many(c.interactions.length, 'call or email', 'calls and emails'),
		c.tasks.length > 0 && many(c.tasks.length, 'task'),
	].filter((p): p is string => typeof p === 'string');
	if (parts.length === 0) return null;
	return parts.length === 1
		? (parts[0] ?? null)
		: `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** Merge a duplicate into the contact they keep: everything moves over, then this one is deleted. */
export function MergeContactDialog({
	contact,
	open,
	onOpenChange,
	onMerged,
}: {
	contact: ContactDetail;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onMerged: (keptId: number) => void;
}) {
	const pickId = useId();
	const all = useContacts();
	const same = (n: string) => n.trim().toLowerCase() === contact.name.trim().toLowerCase();
	const others = all
		.filter((c) => c.id !== contact.id)
		.sort((a, b) => Number(same(b.name)) - Number(same(a.name)) || a.name.localeCompare(b.name));
	const [into, setInto] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const has = holdings(contact);

	async function merge() {
		setBusy(true);
		setError('');
		try {
			await api.send('POST', `/api/contacts/${contact.id}/merge`, { into: Number(into) });
			setBusy(false);
			setInto('');
			onMerged(Number(into));
		} catch {
			setBusy(false);
			setError("Couldn't merge them. Try again.");
		}
	}

	return (
		<Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Merge ${contact.name} into another contact`}</DialogTitle>
					<DialogDescription>
						{`Pick the contact to keep. ${has ? `${contact.name}'s ${has} move to it` : 'Nothing is linked to this one'}, details it's missing are filled in from this one, and both sets of notes are kept. Then this ${contact.name} is deleted. This can't be undone.`}
					</DialogDescription>
				</DialogHeader>
				<div className="grid gap-g8">
					<Label htmlFor={pickId}>Keep</Label>
					<select
						id={pickId}
						className={selectCls}
						value={into}
						disabled={busy}
						onChange={(e) => setInto(e.target.value)}
					>
						<option value="">Choose a contact…</option>
						{others.map((c) => (
							<option key={c.id} value={c.id}>
								{[personLabel(c), c.company].filter(Boolean).join(' · ')}
								{same(c.name) ? ' (same name)' : ''}
							</option>
						))}
					</select>
				</div>
				{error && (
					<p role="alert" className="text-destructive text-body">
						{error}
					</p>
				)}
				<DialogFooter>
					<Button
						variant="outline"
						className={btn}
						disabled={busy}
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button className={btn} disabled={busy || !into} onClick={() => void merge()}>
						{busy ? 'Merging…' : 'Merge'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Delete a contact for good, after saying what loses its link. */
export function DeleteContactDialog({
	contact,
	open,
	onOpenChange,
	onDeleted,
}: {
	contact: ContactDetail;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const has = holdings(contact);
	const dol = useDol().enabled;

	async function remove() {
		setBusy(true);
		setError('');
		try {
			await api.send('DELETE', `/api/contacts/${contact.id}`);
			onDeleted();
		} catch {
			setBusy(false);
			setError("Couldn't delete this contact. Try again.");
		}
	}

	return (
		<Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Delete ${contact.name}?`}</DialogTitle>
					<DialogDescription>
						{[
							contact.jobs.length > 0 && `They come off ${many(contact.jobs.length, 'job')}.`,
							(contact.interactions.length > 0 || contact.tasks.length > 0) &&
								'Their calls, emails and tasks stay, with no contact.',
							!has && 'Nothing is linked to them.',
							`${dol ? 'DOL entries keep what they say. ' : ''}This can't be undone. For a duplicate, Merge keeps everything instead.`,
						]
							.filter(Boolean)
							.join(' ')}
					</DialogDescription>
				</DialogHeader>
				{error && (
					<p role="alert" className="text-destructive text-body">
						{error}
					</p>
				)}
				<DialogFooter>
					<Button
						variant="outline"
						className={btn}
						disabled={busy}
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button
						variant="destructive"
						className={btn}
						disabled={busy}
						onClick={() => void remove()}
					>
						{busy ? 'Deleting…' : 'Delete contact'}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
