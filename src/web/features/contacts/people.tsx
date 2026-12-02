import { XIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { composing } from '@/lib/keys';
import { getContacts } from '@/lib/shared-read';
import type { ContactListItem } from '../../../shared/api';

type Contact = Pick<ContactListItem, 'id' | 'name' | 'title'>;

/** Their contacts, loaded once; empty until they arrive or when they can't be read. */
export function useContacts(): ContactListItem[] {
	const [contacts, setContacts] = useState<ContactListItem[]>([]);
	useEffect(() => {
		let live = true;
		getContacts().then(
			(contacts) => live && setContacts(contacts),
			() => {},
		);
		return () => {
			live = false;
		};
	}, []);
	return contacts;
}

/** "Name, Title", the WS5 way of writing a person; just the name without a title. */
export const personLabel = (c: { name: string; title: string | null }) =>
	c.title?.trim() ? `${c.name}, ${c.title.trim()}` : c.name;

/** The suggestions under a text field: pass its `id` as the field's `list`. */
function ContactSuggestions({ id, contacts }: { id: string; contacts: Contact[] }) {
	return (
		<datalist id={id}>
			{contacts.map((c) => (
				<option key={c.id} value={personLabel(c)} />
			))}
		</datalist>
	);
}

/**
 * Someone on an interview: a contact, or a name that isn't one (`contactId` null). A name they typed
 * becomes a contact on save; `plain` marks a name from an older round that stays text only.
 */
export type Person = { contactId: number | null; label: string; plain?: boolean; added?: boolean };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The contact a typed label means: its exact "Name, Title", else its name alone. */
export function contactFor(label: string, contacts: Contact[]): Contact | undefined {
	return (
		contacts.find((c) => sameName(personLabel(c), label)) ??
		contacts.find((c) => sameName(c.name, label))
	);
}

/** Saved people text ("Name, Title; Name") back into people, matched to contacts by name. */
export function peopleFrom(text: string | null, contacts: Contact[]): Person[] {
	return (text ?? '')
		.split(';')
		.map((s) => s.trim())
		.filter(Boolean)
		.map((label) => {
			const c = contactFor(label, contacts) ?? contactFor(label.split(',')[0] ?? '', contacts);
			return c ? { contactId: c.id, label } : { contactId: null, label, plain: true };
		});
}

export const peopleText = (people: Person[]) => people.map((p) => p.label).join('; ');

/** A typed name as a person they added: the contact it names, else a new one. */
export function personFor(typed: string, contacts: Contact[]): Person {
	const match = contactFor(typed, contacts);
	return match
		? { contactId: match.id, label: personLabel(match), added: true }
		: { contactId: null, label: typed.trim(), added: true };
}

/** Whether `p` is already among `people`: the same contact, or the same name. */
export const taken = (people: Person[], p: Person) =>
	people.some(
		(q) => (p.contactId !== null && q.contactId === p.contactId) || sameName(q.label, p.label),
	);

/**
 * Who's on an interview: pick from their contacts as you type, or type someone new. A new name is
 * marked "New contact"; the form that owns this creates it when it saves.
 */
export function PeoplePicker({
	id,
	label,
	people,
	contacts,
	onChange,
	text,
	onText,
}: {
	id: string;
	label: string;
	people: Person[];
	contacts: Contact[];
	onChange: (people: Person[]) => void;
	/** What's typed but not added yet: the owning form adds it on save. */
	text: string;
	onText: (text: string) => void;
}) {
	const listId = useId();
	const setText = onText;
	const typed = text.trim();
	const match = typed ? contactFor(typed, contacts) : undefined;

	function add() {
		if (!typed) return;
		const next = personFor(typed, contacts);
		if (!taken(people, next)) onChange([...people, next]);
		setText('');
	}

	return (
		<div className="grid gap-g8">
			<Label htmlFor={id}>{label}</Label>
			{people.length > 0 && (
				<ul aria-label={`${label}: people`} className="flex flex-wrap gap-g8">
					{people.map((p) => (
						<li
							key={p.label}
							className="inline-flex items-center gap-g5 rounded-full border border-border py-g3 pr-g5 pl-g13 text-body"
						>
							{p.label}
							{p.contactId === null && (
								<span className="text-muted-foreground text-small">
									{p.plain ? '· Not a contact' : '· New contact'}
								</span>
							)}
							<Button
								type="button"
								variant="ghost"
								size="icon"
								className="size-11 md:size-7"
								aria-label={`Remove ${p.label}`}
								onClick={() => onChange(people.filter((q) => q !== p))}
							>
								<XIcon aria-hidden />
							</Button>
						</li>
					))}
				</ul>
			)}
			<div className="flex gap-g8">
				<Input
					id={id}
					list={listId}
					className="h-11 md:h-9"
					value={text}
					maxLength={200}
					placeholder="Start typing a contact, or a new name"
					onChange={(e) => setText(e.target.value)}
					onKeyDown={(e) => {
						// Not an Enter that picks a word in an input method (Japanese, Chinese…).
						if (e.key === 'Enter' && !composing(e)) {
							e.preventDefault();
							add();
						}
					}}
				/>
				<Button
					type="button"
					variant="outline"
					className="h-11 md:h-9"
					disabled={!typed}
					onClick={add}
				>
					{match || !typed ? 'Add' : 'Add new'}
				</Button>
			</div>
			<ContactSuggestions id={listId} contacts={contacts} />
		</div>
	);
}

/** "Pat Roe, Engineer" as a new contact's name and title. */
export function splitLabel(label: string): { name: string; title?: string } {
	const at = label.indexOf(',');
	if (at < 0) return { name: label.trim() };
	const title = label.slice(at + 1).trim();
	return { name: label.slice(0, at).trim(), ...(title ? { title } : {}) };
}
