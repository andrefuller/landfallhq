import { PlusIcon } from 'lucide-react';
import {
	memo,
	useCallback,
	useDeferredValue,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { CompanyLogo } from '@/components/CompanyLogo';
import { ChipSearch } from '@/components/chip-search';
import { Field, shortDate } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { TitleRow } from '@/components/title-row';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { SHEET_OUT_MS } from '@/components/ui/sheet';
import { ApiError, api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import { emailTypo } from '@/lib/email-typo';
import { pulseClass, usePulses } from '@/lib/fold';
import { getSettings } from '@/lib/settings';
import type { ContactListItem } from '../../shared/api';
import { ContactPanel } from '../features/contacts/ContactPanel';
import { ROLE_LABELS } from '../features/jobs/role-labels';
import {
	type Chip,
	chipKey,
	type KindDef,
	loadChips,
	pruneChips,
	rowMatches,
	saveFilter,
	suggest,
	textMatches,
} from '../lib/chips';
import { getContacts } from '../lib/shared-read';

const FILTER_KEY = 'contacts';
// Rows past this many may be drawn only once they scroll near (the below-fold utility).
const FOLD_ROWS = 10;

const KINDS: KindDef<ContactListItem>[] = [
	{
		kind: 'person',
		kindLabel: 'Person',
		values: (c) => [{ value: String(c.id), label: c.name }],
	},
	{
		kind: 'company',
		kindLabel: 'Company',
		values: (c) => {
			const name = c.company?.trim();
			return name ? [{ value: name.toLowerCase(), label: name }] : [];
		},
	},
	{
		kind: 'role',
		kindLabel: 'Role',
		values: (c) =>
			c.jobs.flatMap((j) => (j.role ? [{ value: j.role, label: ROLE_LABELS[j.role] }] : [])),
	},
];

// Memoized, so typing in the search re-renders only the rows that come or go.
const ContactRow = memo(function ContactRow({
	contact: c,
	belowFold,
	pulsing,
	onOpen,
}: {
	contact: ContactListItem;
	/** Just changed in its panel: flashes once as the panel closes. */
	pulsing: boolean;
	/** Past the first screenful of rows: the browser may skip drawing it until it scrolls near. */
	belowFold: boolean;
	onOpen: (id: number) => void;
}) {
	return (
		<li
			data-contact-id={c.id}
			data-pulse={pulsing ? 'ok' : undefined}
			className={`border-b border-border last:border-b-0 ${belowFold ? 'below-fold' : ''} ${pulsing ? pulseClass : ''}`}
		>
			<button
				type="button"
				onClick={() => onOpen(c.id)}
				className="flex min-h-11 w-full focus-visible:-outline-offset-2 items-center gap-g13 px-g13 py-g8 text-left"
			>
				<CompanyLogo name={c.name} logoUrl={c.logoUrl} />
				<span className="min-w-0 flex-1">
					<b className="block truncate font-semibold">{c.name}</b>
					<span className="block truncate text-body text-muted-foreground">
						{[c.title, c.company].filter(Boolean).join(' · ')}
					</span>
					{c.jobs.length > 0 && (
						<span className="block truncate text-small">
							{c.jobs.map((j) => j.title).join(', ')}
						</span>
					)}
				</span>
				<span className="shrink-0 text-small text-muted-foreground">
					{c.lastInteractionDate ? shortDate(c.lastInteractionDate) : 'No contact yet'}
				</span>
			</button>
		</li>
	);
});

export function Contacts() {
	const dol = useDol().enabled;
	const [contacts, setContacts] = useState<ContactListItem[] | null>(null);
	const [error, setError] = useState(false);
	const [timeZone, setTimeZone] = useState('America/New_York');
	// Links (the thread paste flow) may name a contact: /contacts?contact=3, as Pipeline's ?job=.
	const [params, setParams] = useSearchParams();
	const openId = Number(params.get('contact')) || null;
	// The panel on screen: the open contact's, kept for its slide out once it closes.
	const [panelId, setPanelId] = useState(openId);
	if (openId !== null && openId !== panelId) setPanelId(openId);
	useEffect(() => {
		if (openId !== null || panelId === null) return;
		// A little longer than the slide, so letting go of it never cuts its last frame.
		const t = setTimeout(() => setPanelId(null), SHEET_OUT_MS + 100);
		return () => clearTimeout(t);
	}, [openId, panelId]);
	const location = useLocation();
	const navigate = useNavigate();
	/**
	 * Shows a contact's panel (or none). Opening one from the list (`push`) adds a history entry, so
	 * the browser's Back closes the panel; swapping one for another (after a merge) doesn't.
	 */
	const setOpenId = (id: number | null, push = false) =>
		setParams(
			(p) => {
				const next = new URLSearchParams(p);
				// The panel's open tab (?tab=) goes with it.
				if (id === null) {
					next.delete('contact');
					next.delete('tab');
				} else next.set('contact', String(id));
				return next;
			},
			push ? { state: { fromList: true } } : { replace: true },
		);
	const [adding, setAdding] = useState(false);
	const { pulsing, pulse } = usePulses<number>();
	// Contacts added or changed in the panel: each flashes in the list as its panel closes.
	const touched = useRef(new Set<number>());
	// Closing a panel opened from the list steps back to the list's entry, as Back would; one opened
	// from a link (/contacts?contact=3) swaps itself for the list instead.
	const closePanel = () => {
		if ((location.state as { fromList?: boolean } | null)?.fromList) navigate(-1);
		else setOpenId(null);
	};
	// However the panel closed (its own close, or the browser's Back), a contact changed in it
	// flashes, and focus goes back to their row.
	const wasOpen = useRef(openId);
	useEffect(() => {
		const was = wasOpen.current;
		wasOpen.current = openId;
		if (was === null || was === openId) return;
		if (touched.current.delete(was)) pulse(was);
		if (openId === null)
			document
				.querySelector<HTMLElement>(`li[data-contact-id="${was}"] button`)
				?.focus({ preventScroll: true });
	}, [openId, pulse]);
	const [remembered] = useState(() => loadChips(FILTER_KEY));
	const [chips, setChips] = useState<Chip[]>(remembered.chips);
	const [showClosed, setShowClosed] = useState(remembered.saved.closed === true);
	const [text, setText] = useState('');
	const pruned = useRef(false);

	const refresh = useCallback(async () => {
		try {
			setContacts(await getContacts());
			setError(false);
		} catch {
			setError(true);
		}
	}, []);

	useEffect(() => {
		void refresh();
		getSettings().then(
			(s) => setTimeZone(s.dol.timeZone),
			() => {},
		);
	}, [refresh]);

	// Once, when contacts first arrive: forget chips whose value is gone.
	useEffect(() => {
		if (pruned.current || !contacts) return;
		pruned.current = true;
		const available = new Set<string>();
		for (const c of contacts)
			for (const def of KINDS)
				for (const v of def.values(c)) available.add(chipKey({ kind: def.kind, value: v.value }));
		const kept = pruneChips(chips, available);
		if (kept.length !== chips.length) {
			setChips(kept);
			saveFilter(FILTER_KEY, { chips: kept, closed: showClosed });
		}
	}, [contacts, chips, showClosed]);

	function changeChips(next: Chip[]) {
		setChips(next);
		saveFilter(FILTER_KEY, { chips: next, closed: showClosed });
	}
	function changeShowClosed(next: boolean) {
		setShowClosed(next);
		saveFilter(FILTER_KEY, { chips, closed: next });
	}

	const all = useMemo(() => contacts ?? [], [contacts]);
	const suggestions = useMemo(() => suggest(all, KINDS, chips, text), [all, chips, text]);
	// The list follows the typed text a beat behind, so a keystroke never waits on filtering.
	const query = useDeferredValue(text);
	const filtering = chips.length > 0 || query.trim() !== '';
	// One pass: the people shown, and how many are only from closed jobs (end statuses). People
	// with no jobs stay.
	const { shown, closedCount } = useMemo(() => {
		const shown: ContactListItem[] = [];
		let closedCount = 0;
		for (const c of all) {
			const onlyClosed = c.jobs.length > 0 && c.jobs.every((j) => j.closed);
			if (onlyClosed) closedCount++;
			if (onlyClosed && !showClosed) continue;
			if (!rowMatches(c, KINDS, chips)) continue;
			if (!textMatches([c.name, c.company, c.title, c.email, ...c.jobs.map((j) => j.title)], query))
				continue;
			shown.push(c);
		}
		return { shown, closedCount };
	}, [all, chips, query, showClosed]);

	// The rows get a callback that never changes, which calls this render's opener, so memo holds.
	const openRow = (id: number) => setOpenId(id, true);
	const openRef = useRef(openRow);
	useLayoutEffect(() => {
		openRef.current = openRow;
	});
	const onOpenRow = useCallback((id: number) => openRef.current(id), []);

	return (
		<section className="mx-auto max-w-6xl">
			<TitleRow title="Contacts">
				<Button className="h-11 md:h-9" onClick={() => setAdding(true)}>
					<PlusIcon aria-hidden /> Add contact
				</Button>
			</TitleRow>
			{error && (
				<div className="mt-g13">
					<LoadError what="your contacts" onRetry={() => void refresh()} />
				</div>
			)}
			{!contacts && !error && (
				<div className="mt-g21">
					<Loading />
				</div>
			)}
			{contacts?.length === 0 && (
				<p className="mt-g21 text-body text-muted-foreground">
					No contacts yet. Add recruiters and hiring managers to log calls and emails
					{dol ? ' for DOL' : ''}.
				</p>
			)}
			{contacts && contacts.length > 0 && (
				<ChipSearch
					className="mt-g13"
					label="Search contacts"
					chips={chips}
					text={text}
					suggestions={suggestions}
					onChipsChange={changeChips}
					onTextChange={setText}
					onPick={(s) => {
						if (s.kind !== 'person') return false;
						setOpenId(Number(s.value), true);
						return true;
					}}
					count={
						filtering ? { shown: shown.length, total: all.length, noun: 'contacts' } : undefined
					}
				/>
			)}
			{contacts && contacts.length > 0 && (
				<label className="mt-g5 inline-flex min-h-11 items-center gap-g8 text-body md:min-h-8">
					<input
						type="checkbox"
						role="switch"
						aria-checked={showClosed}
						checked={showClosed}
						onChange={(e) => changeShowClosed(e.target.checked)}
						className="size-4 accent-primary"
					/>
					Show people from closed jobs ({closedCount})
				</label>
			)}
			{filtering && contacts && contacts.length > 0 && shown.length === 0 && (
				// The box's own Clear sits right above: no second one here.
				<p className="mt-g21 text-muted-foreground">Nothing matches.</p>
			)}
			{!filtering && contacts && contacts.length > 0 && shown.length === 0 && (
				<p className="mt-g21 text-muted-foreground">
					Everyone here is from closed jobs. Turn on the switch above to see them.
				</p>
			)}
			{shown.length > 0 && (
				<ul className="mt-g21 overflow-hidden rounded-xl border border-border bg-card">
					{shown.map((c, i) => (
						<ContactRow
							key={c.id}
							contact={c}
							belowFold={i >= FOLD_ROWS}
							pulsing={pulsing(c.id)}
							onOpen={onOpenRow}
						/>
					))}
				</ul>
			)}

			{adding && (
				<AddContactDialog
					onClose={() => setAdding(false)}
					onSaved={(id) => {
						touched.current.add(id);
						setAdding(false);
						setOpenId(id, true);
						void refresh();
					}}
				/>
			)}
			{panelId !== null && (
				<ContactPanel
					// A fresh panel per contact: after a merge, the kept one opens with clean dialogs.
					key={panelId}
					contactId={panelId}
					open={openId === panelId}
					timeZone={timeZone}
					onClose={closePanel}
					onChanged={() => {
						touched.current.add(panelId);
						void refresh();
					}}
					onOpen={setOpenId}
				/>
			)}
		</section>
	);
}

function AddContactDialog({
	onClose,
	onSaved,
}: {
	onClose: () => void;
	onSaved: (id: number) => void;
}) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState('');
	const [email, setEmail] = useState('');
	const typo = emailTypo(email);

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const body = Object.fromEntries(
			[...new FormData(e.currentTarget).entries()]
				.map(([k, v]) => [k, String(v).trim()])
				.filter(([, v]) => v),
		);
		setSaving(true);
		setError('');
		try {
			const created = await api.send<{ id: number }>('POST', '/api/contacts', body);
			onSaved(created.id);
		} catch (err) {
			// Every other field is capped by maxLength, so a 400 means the email.
			setError(
				err instanceof ApiError && err.status === 400
					? "That email address doesn't look right. Check it and save again."
					: "Couldn't save that contact.",
			);
			setSaving(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			{/* A stray tap outside must not throw away what was typed; Escape, X and Cancel close. */}
			<DialogContent onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>Add contact</DialogTitle>
					<DialogDescription>A recruiter, hiring manager or anyone you talk to.</DialogDescription>
				</DialogHeader>
				<form onSubmit={submit} className="grid gap-g13">
					<Field label="Name" id="nc-name" name="name" required maxLength={200} />
					<Field label="Title" id="nc-title" name="title" maxLength={200} />
					<Field label="Company" id="nc-company" name="company" maxLength={200} />
					<div className="grid gap-g5">
						<Field
							label="Email"
							id="nc-email"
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
								onClick={() => setEmail(typo)}
							>
								Did you mean {typo}?
							</button>
						)}
					</div>
					<Field label="Phone" id="nc-phone" name="phone" type="tel" maxLength={100} />
					<Field label="LinkedIn" id="nc-linkedin" name="linkedinUrl" maxLength={2000} />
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
							{saving ? 'Saving…' : 'Save contact'}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
