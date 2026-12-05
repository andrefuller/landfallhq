import { ClipboardPasteIcon, MergeIcon, Trash2Icon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { CompanyLogo } from '@/components/CompanyLogo';
import { capitalize, Field, shortDate } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { SaveNote, type SaveState } from '@/components/save-note';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { emailTypo } from '@/lib/email-typo';
import type { ContactDetail } from '../../../shared/api';
import { CHANNEL_LABELS } from '../../../shared/api-values';
import { ROLE_LABELS } from '../jobs/role-labels';
import { PasteThreadDialog } from '../threads/ThreadFlow';
import { DeleteContactDialog, MergeContactDialog } from './ContactActions';
import { InteractionForm } from './InteractionForm';
import { TaskList } from './TaskList';

const CONTACT_FIELDS = [
	['name', 'Name'],
	['title', 'Title'],
	['company', 'Company'],
	['email', 'Email'],
	['phone', 'Phone'],
	['linkedinUrl', 'LinkedIn'],
	['bookingUrl', 'Booking link'],
] as const;

const TABS = ['overview', 'activity', 'notes', 'tasks'] as const;
type Tab = (typeof TABS)[number];

/** The name a contact's row and their panel share while one grows into the other. */
export const CONTACT_MORPH = 'contact-panel';

/** Slide-over for one contact: Overview, Activity, Notes and Tasks. */
export function ContactPanel({
	contactId,
	timeZone,
	onClose,
	onChanged,
	onOpen,
	grown = false,
}: {
	contactId: number;
	timeZone: string;
	onClose: () => void;
	onChanged: () => void;
	/** Opens another contact: the one kept after a merge. */
	onOpen?: (id: number) => void;
	/** It grows out of its list row (useRowMorph), so it skips its own slide in. */
	grown?: boolean;
}) {
	const [contact, setContact] = useState<ContactDetail | null>(null);
	const [error, setError] = useState(false);
	const [pasting, setPasting] = useState(false);
	const [merging, setMerging] = useState(false);
	const [deleting, setDeleting] = useState(false);
	// The open tab lives in ?tab=, so a reload comes back to it; the page clears it on close.
	const [params, setParams] = useSearchParams();
	const location = useLocation();
	const tab = TABS.find((t) => t === params.get('tab')) ?? 'overview';
	const pick = (t: string) =>
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				if (t === 'overview') next.delete('tab');
				else next.set('tab', t);
				return next;
			},
			// Keeps the entry's state: whether the panel was opened from the list, so Back closes it.
			{ replace: true, state: location.state },
		);
	// Tabs stay mounted once seen (hidden when not shown), so typing survives a tab switch.
	const [seen, setSeen] = useState(() => new Set<string>([tab]));
	const keep = (t: Tab) => ({
		forceMount: seen.has(t) ? (true as const) : undefined,
		hidden: t !== tab,
	});

	const load = useCallback(async () => {
		try {
			setContact(await api.get<ContactDetail>(`/api/contacts/${contactId}`));
			setError(false);
		} catch {
			setError(true);
		}
	}, [contactId]);

	useEffect(() => {
		void load();
	}, [load]);

	const changed = useCallback(async () => {
		await load();
		onChanged();
	}, [load, onChanged]);

	async function patch(body: Record<string, string>): Promise<SaveState> {
		try {
			await api.send('PATCH', `/api/contacts/${contactId}`, body);
			await changed();
			return 'saved';
		} catch {
			return 'error';
		}
	}

	return (
		<Sheet open onOpenChange={(open) => !open && onClose()}>
			<SheetContent
				className="w-full gap-0 overflow-y-auto sm:max-w-xl"
				// Shares its name with the contact's row, which grows into it.
				style={{ viewTransitionName: CONTACT_MORPH, animation: grown ? 'none' : undefined }}
			>
				<SheetHeader>
					<SheetTitle className="flex items-center gap-g8">
						{contact && <CompanyLogo name={contact.name} logoUrl={contact.logoUrl} size="md" />}
						{contact?.name ?? 'Contact'}
					</SheetTitle>
					<SheetDescription>
						{[contact?.title, contact?.company].filter(Boolean).join(' · ')}
					</SheetDescription>
					{contact && (
						<div className="flex flex-wrap gap-g8">
							<Button
								type="button"
								variant="outline"
								className="h-11 w-fit md:h-9"
								onClick={() => setPasting(true)}
							>
								<ClipboardPasteIcon aria-hidden /> Paste a thread
							</Button>
							<Button
								type="button"
								variant="outline"
								className="h-11 w-fit md:h-9"
								onClick={() => setMerging(true)}
							>
								<MergeIcon aria-hidden /> Merge into…
							</Button>
							<Button
								type="button"
								variant="ghost"
								className="h-11 w-fit text-destructive md:h-9"
								onClick={() => setDeleting(true)}
							>
								<Trash2Icon aria-hidden /> Delete contact
							</Button>
						</div>
					)}
				</SheetHeader>
				{contact && (
					<>
						<MergeContactDialog
							contact={contact}
							open={merging}
							onOpenChange={setMerging}
							onMerged={(kept) => {
								setMerging(false);
								onChanged();
								if (onOpen) onOpen(kept);
								else onClose();
							}}
						/>
						<DeleteContactDialog
							contact={contact}
							open={deleting}
							onOpenChange={setDeleting}
							onDeleted={() => {
								setDeleting(false);
								onChanged();
								onClose();
							}}
						/>
					</>
				)}
				<PasteThreadDialog
					open={pasting}
					contactId={contactId}
					onOpenChange={setPasting}
					onDone={() => void changed()}
				/>
				<div className="px-g21">
					{error ? (
						<LoadError what="this contact" onRetry={() => void load()} />
					) : (
						!contact && <Loading />
					)}
				</div>
				{contact && (
					<Tabs
						value={tab}
						onValueChange={(t) => {
							setSeen((s) => new Set(s).add(t));
							pick(t);
						}}
						className="px-g21 pb-g21"
					>
						<TabsList>
							<TabsTrigger value="overview">Overview</TabsTrigger>
							<TabsTrigger value="activity">Activity</TabsTrigger>
							<TabsTrigger value="notes">Notes</TabsTrigger>
							<TabsTrigger value="tasks">Tasks</TabsTrigger>
						</TabsList>
						<TabsContent value="overview" {...keep('overview')}>
							<Overview contact={contact} save={patch} />
						</TabsContent>
						<TabsContent value="activity" {...keep('activity')} className="grid gap-g21">
							<InteractionForm
								contactId={contact.id}
								pick={{
									field: 'jobId',
									label: 'For job',
									none: 'No specific job',
									options: contact.jobs.map((j) => ({
										id: j.id,
										name: `${j.title} · ${j.company}`,
									})),
								}}
								timeZone={timeZone}
								onLogged={changed}
							/>
							{contact.interactions.length === 0 ? (
								<p className="text-body text-muted-foreground">No activity yet.</p>
							) : (
								<ol className="grid gap-g13 border-t border-border pt-g13">
									{contact.interactions.map((i) => (
										<li key={i.id} className="grid min-w-0 gap-g3">
											<span className="text-small text-muted-foreground">{shortDate(i.date)}</span>
											<b className="text-body font-semibold">
												{i.channel ? CHANNEL_LABELS[i.channel] : capitalize(i.kind)}
												{i.direction && ` · ${i.direction}`}
											</b>
											<p className="text-body whitespace-pre-line [overflow-wrap:anywhere]">
												{i.summary}
											</p>
										</li>
									))}
								</ol>
							)}
						</TabsContent>
						<TabsContent value="notes" {...keep('notes')}>
							<Notes contact={contact} save={patch} />
						</TabsContent>
						<TabsContent value="tasks" {...keep('tasks')}>
							<TaskList tasks={contact.tasks} contactId={contact.id} onChange={changed} />
						</TabsContent>
					</Tabs>
				)}
			</SheetContent>
		</Sheet>
	);
}

function SaveRow({ state }: { state: SaveState }) {
	return (
		<div className="flex items-center justify-end gap-g13">
			<SaveNote state={state} failed="Couldn't save." />
			<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
				{state === 'saving' ? 'Saving…' : 'Save'}
			</Button>
		</div>
	);
}

function Overview({
	contact,
	save,
}: {
	contact: ContactDetail;
	save: (body: Record<string, string>) => Promise<SaveState>;
}) {
	const [state, setState] = useState<SaveState>('idle');
	const [email, setEmail] = useState(contact.email ?? '');
	const typo = emailTypo(email);

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = new FormData(e.currentTarget);
		const body: Record<string, string> = {};
		for (const [key] of CONTACT_FIELDS) {
			const v = String(f.get(key) ?? '').trim();
			if (v !== (contact[key] ?? '')) body[key] = v;
		}
		if (Object.keys(body).length === 0) return setState('saved');
		setState('saving');
		setState(await save(body));
	}

	return (
		<div className="grid gap-g21 pt-g8">
			<form onSubmit={submit} onChange={() => setState('idle')} className="grid gap-g13">
				{CONTACT_FIELDS.map(([key, label]) =>
					key === 'email' ? (
						<div key={key} className="grid gap-g5">
							<Field
								label={label}
								id="cp-email"
								name="email"
								type="email"
								maxLength={320}
								value={email}
								onChange={(e) => setEmail(e.target.value)}
							/>
							{typo && (
								<button
									type="button"
									className="min-h-11 text-left text-body text-muted-foreground underline md:min-h-0"
									onClick={() => {
										setEmail(typo);
										setState('idle');
									}}
								>
									Did you mean {typo}?
								</button>
							)}
						</div>
					) : (
						<Field
							key={key}
							label={label}
							id={`cp-${key}`}
							name={key}
							defaultValue={contact[key] ?? ''}
							required={key === 'name'}
							maxLength={key === 'linkedinUrl' || key === 'bookingUrl' ? 2000 : 320}
						/>
					),
				)}
				<SaveRow state={state} />
			</form>
			{contact.jobs.length > 0 && (
				<div className="grid gap-g5 border-t border-border pt-g13">
					<h3 className="text-body font-semibold">Jobs</h3>
					<ul className="grid gap-g5 text-body">
						{contact.jobs.map((j) => (
							<li key={j.id}>
								{j.title} · {j.company}
								{j.role && <span className="text-muted-foreground"> · {ROLE_LABELS[j.role]}</span>}
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}

function Notes({
	contact,
	save,
}: {
	contact: ContactDetail;
	save: (body: Record<string, string>) => Promise<SaveState>;
}) {
	const [state, setState] = useState<SaveState>('idle');
	return (
		<form
			className="grid gap-g13 pt-g8"
			onChange={() => setState('idle')}
			onSubmit={async (e) => {
				e.preventDefault();
				const notes = String(new FormData(e.currentTarget).get('notes') ?? '');
				if (notes === (contact.notes ?? '')) return setState('saved');
				setState('saving');
				setState(await save({ notes }));
			}}
		>
			<Label htmlFor="cp-notes">Notes</Label>
			<Textarea
				id="cp-notes"
				name="notes"
				rows={10}
				maxLength={5000}
				defaultValue={contact.notes ?? ''}
			/>
			<SaveRow state={state} />
		</form>
	);
}
