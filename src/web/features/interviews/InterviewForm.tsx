import { useEffect, useState } from 'react';
import { Field, selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { getSettings } from '@/lib/settings';
import { getContacts } from '@/lib/shared-read';
import type { InterviewKind, InterviewRow } from '../../../shared/api';
import { INTERVIEW_KIND_LABELS } from '../../../shared/api-values';
import { dateIn, zonedIso } from '../../../shared/dates';
import {
	contactFor,
	PeoplePicker,
	type Person,
	peopleFrom,
	peopleText,
	personFor,
	splitLabel,
	taken,
	useContacts,
} from '../contacts/people';
import { hhmm } from '../mail/AskItem';
import { leadOptionsWith } from '../notify/lead-options';

export const INTERVIEW_KINDS: { value: InterviewKind; label: string }[] = (
	Object.entries(INTERVIEW_KIND_LABELS) as [InterviewKind, string][]
).map(([value, label]) => ({ value, label }));
/** A round's kind in words; an unknown kind is shown as it is. */
export const kindLabel = (k: string) => INTERVIEW_KINDS.find((x) => x.value === k)?.label ?? k;

/** An instant as a datetime-local value, in the settings' zone (what the field shows and sends). */
const localValue = (iso: string, timeZone: string) =>
	Number.isNaN(Date.parse(iso)) ? '' : `${dateIn(iso, timeZone)}T${hhmm(iso, timeZone)}`;

/**
 * Adds an interview round, or edits `round`. On add, the server moves the job to Interviewing and
 * only *suggests* a DOL row; it counts once the user confirms "Log it" on the DOL page. A
 * round linked to a recruiter's invite takes its time from the invite, so its time isn't editable.
 */
export function InterviewForm({
	jobId,
	round,
	linkedIds = [],
	company,
	timeZone,
	onSaved,
	onCancel,
}: {
	jobId: number;
	round?: InterviewRow;
	/** Contacts already on the job: they keep their role; anyone else is linked as Interviewer. */
	linkedIds?: number[];
	/** The job's company, given to people added here who aren't contacts yet. */
	company?: string;
	/** The settings' zone: the Starts field is wall time there, as Today and the reminders show it. */
	timeZone: string;
	onSaved: () => void;
	onCancel: () => void;
}) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState('');
	const contacts = useContacts();
	const [people, setPeople] = useState<Person[]>(() => peopleFrom(round?.people ?? null, []));
	const [whoText, setWhoText] = useState('');
	// Contacts arrive after the form opens: match the saved names to them once they do.
	useEffect(() => {
		if (contacts.length > 0)
			setPeople((ps) =>
				ps.map((p) => {
					if (p.contactId !== null) return p;
					const c =
						contactFor(p.label, contacts) ?? contactFor(p.label.split(',')[0] ?? '', contacts);
					return c ? { contactId: c.id, label: p.label } : p;
				}),
			);
	}, [contacts]);
	// Null on both means "use my settings"; anything else is a custom override.
	const wasCustom = round?.remindEvening != null || round?.remindMinutes != null;
	const [custom, setCustom] = useState(wasCustom);
	// Custom starts from Settings → Notifications: evening on, and its lead time until one is picked.
	const [lead, setLead] = useState<number | null>(round?.remindMinutes ?? null);
	const [settingsLead, setSettingsLead] = useState<number | null>(null);
	// Until /api/settings answers, an unpicked Custom lead isn't known: Save waits rather than send 60.
	const [settingsAnswered, setSettingsAnswered] = useState(false);
	useEffect(() => {
		let live = true;
		getSettings().then(
			(s) => {
				if (!live) return;
				setSettingsLead(s.notify?.leadMinutes ?? null);
				setSettingsAnswered(true);
			},
			() => {
				if (live) setSettingsAnswered(true); // the 1 hour shown is what goes
			},
		);
		return () => {
			live = false;
		};
	}, []);
	const fromInvite = !!round?.calendarEventId && round.calendarOwned === false;
	const leadValue = lead ?? settingsLead ?? 60;
	const leadPending = custom && lead === null && !settingsAnswered;

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (saving || leadPending) return;
		const f = new FormData(e.currentTarget);
		const text = (k: string) => String(f.get(k) ?? '').trim();
		// datetime-local is wall time in the settings' zone; send an absolute instant.
		const [day = '', clock = ''] = text('startsAt').split('T');
		const starts = new Date(day && clock ? zonedIso(day, clock, timeZone) : Number.NaN);
		if (!fromInvite && Number.isNaN(starts.getTime())) {
			setError('Pick a start date and time.');
			return;
		}
		const time = fromInvite
			? {}
			: { startsAt: starts.toISOString(), durationMin: Number(text('durationMin')) };
		setSaving(true);
		setError('');
		// Read the contacts now: the list may not have loaded yet, and a new name may be one already.
		const fresh = await getContacts().catch(() => contacts);
		// A name still in the box counts, as if they'd pressed Add.
		const typed = whoText.trim() ? personFor(whoText, fresh) : null;
		const all = typed && !taken(people, typed) ? [...people, typed] : people;
		const resolved = all.map((p) => {
			const known = p.contactId === null && !p.plain ? contactFor(p.label, fresh) : undefined;
			return known ? { ...p, contactId: known.id } : p;
		});
		const texts = [
			['location', text('location')],
			['people', peopleText(resolved)],
			['prepNotes', text('prepNotes')],
			['askedFor', text('askedFor')],
		] as const;
		// Create: Custom sends both, otherwise neither. Edit: also clears a custom back to settings.
		const reminders = custom
			? {
					remindEvening: f.get('remindEvening') === 'on',
					remindMinutes: Number(text('remindMinutes')),
				}
			: round && wasCustom
				? { remindEvening: null, remindMinutes: null }
				: {};
		try {
			if (round)
				// An edit clears a field they emptied (null); an add leaves empty ones out.
				await api.send('PATCH', `/api/interviews/${round.id}`, {
					kind: text('kind'),
					...time,
					...reminders,
					...Object.fromEntries(texts.map(([k, v]) => [k, v || null])),
				});
			else
				await api.send('POST', `/api/jobs/${jobId}/interviews`, {
					kind: text('kind'),
					...time,
					...reminders,
					...Object.fromEntries(texts.filter(([, v]) => v)),
				});
		} catch {
			setError("Couldn't save that round.");
			setSaving(false);
			return;
		}
		// The round is saved. Only the people they added here become contacts (with the job's company)
		// and join the job as Interviewer; anyone already on it keeps their role. These are extras: a
		// failure doesn't undo the round, and saving again would add the round twice.
		const linked = new Set(linkedIds);
		for (const p of resolved) {
			if (!p.added) continue;
			const id =
				p.contactId ??
				(await api
					.send<{ id: number }>('POST', '/api/contacts', {
						...splitLabel(p.label),
						...(company ? { company } : {}),
					})
					.then(
						(r) => r.id,
						() => null,
					));
			if (id !== null && !linked.has(id))
				await api
					.send('PUT', `/api/jobs/${jobId}/contacts/${id}`, { role: 'interviewer', keepRole: true })
					.catch(() => {});
		}
		onSaved();
	}

	return (
		<form onSubmit={submit} className="grid gap-g13 rounded-md border border-border p-g13">
			<div className="grid grid-cols-2 gap-g13">
				<div className="grid gap-g8">
					<Label htmlFor="iv-kind">Type</Label>
					<select
						id="iv-kind"
						name="kind"
						className={selectCls}
						defaultValue={round?.kind ?? 'phone_screen'}
					>
						{INTERVIEW_KINDS.map((k) => (
							<option key={k.value} value={k.value}>
								{k.label}
							</option>
						))}
					</select>
				</div>
				<Field
					label="Minutes"
					id="iv-duration"
					name="durationMin"
					type="number"
					min={15}
					max={480}
					step={15}
					defaultValue={round?.durationMin ?? 60}
					disabled={fromInvite}
					required
				/>
			</div>
			<Field
				label="Starts"
				id="iv-starts"
				name="startsAt"
				type="datetime-local"
				defaultValue={round ? localValue(round.startsAt, timeZone) : undefined}
				disabled={fromInvite}
				required
			/>
			{fromInvite && (
				<p className="text-muted-foreground text-small">
					Its time comes from the recruiter's invite in your calendar. Move it there and the app
					follows.
				</p>
			)}
			<Field
				label="Where"
				id="iv-location"
				name="location"
				maxLength={500}
				defaultValue={round?.location ?? ''}
				placeholder="Zoom link, address"
			/>
			<PeoplePicker
				id="iv-people"
				label="Who"
				people={people}
				contacts={contacts}
				onChange={setPeople}
				text={whoText}
				onText={setWhoText}
			/>
			<div className="grid gap-g8">
				<Label htmlFor="iv-prep">Prep notes</Label>
				<Textarea
					id="iv-prep"
					name="prepNotes"
					rows={3}
					maxLength={5000}
					defaultValue={round?.prepNotes ?? ''}
				/>
			</div>
			<div className="grid gap-g8">
				<Label htmlFor="iv-asked">They asked for</Label>
				<Input
					id="iv-asked"
					name="askedFor"
					maxLength={500}
					placeholder="e.g. Send updated resume"
					defaultValue={round?.askedFor ?? ''}
					aria-describedby="iv-asked-hint"
				/>
				<p id="iv-asked-hint" className="text-muted-foreground text-small">
					The thank-you can answer it ("As requested, I've attached my updated resume.").
				</p>
			</div>
			<div className="grid gap-g8">
				<Label htmlFor="iv-reminders">Reminders</Label>
				<select
					id="iv-reminders"
					className={selectCls}
					value={custom ? 'custom' : 'default'}
					onChange={(e) => setCustom(e.target.value === 'custom')}
				>
					<option value="default">Use my settings</option>
					<option value="custom">Custom</option>
				</select>
			</div>
			{custom && (
				<div className="grid gap-g13 sm:grid-cols-2">
					<label className="flex min-h-11 items-center gap-g8 text-body md:min-h-9">
						<input
							type="checkbox"
							name="remindEvening"
							defaultChecked={round?.remindEvening ?? true}
							className="size-4"
						/>
						Evening before
					</label>
					<div className="grid gap-g8">
						<Label htmlFor="iv-lead">Before it starts</Label>
						<select
							id="iv-lead"
							name="remindMinutes"
							className={selectCls}
							value={leadValue}
							onChange={(e) => setLead(Number(e.target.value))}
						>
							{leadOptionsWith(leadValue).map((o) => (
								<option key={o.value} value={o.value}>
									{o.label}
								</option>
							))}
						</select>
					</div>
				</div>
			)}
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
			<div className="flex justify-end gap-g8">
				<Button type="button" variant="outline" className="h-11 md:h-9" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" className="h-11 md:h-9" disabled={saving || leadPending}>
					Save round
				</Button>
			</div>
		</form>
	);
}
