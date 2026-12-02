import { XIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { composing } from '@/lib/keys';
import { getSettings } from '@/lib/settings';
import type { Settings } from '../../../shared/api';
import { WatchedBoards } from './WatchedBoards';

type Google = Settings['google'];

/** Settings → Matches: the quick fit lists and the company boards they watch. */
export function MatchSettings() {
	const [settings, setSettings] = useState<Settings | null>(null);
	const [failed, setFailed] = useState(false);
	const load = useCallback(() => {
		setFailed(false);
		getSettings().then(setSettings, () => setFailed(true));
	}, []);
	useEffect(load, [load]);
	if (!settings) return failed ? <LoadError what="settings" onRetry={load} /> : <Loading />;
	return (
		<div className="grid gap-g21">
			<QuickFit google={settings.google} />
			<WatchedBoards timeZone={settings.dol.timeZone} />
		</div>
	);
}

function ChipList({
	id,
	label,
	placeholder,
	items,
	onChange,
}: {
	id: string;
	label: string;
	placeholder: string;
	items: string[];
	onChange: (items: string[]) => void;
}) {
	const [draft, setDraft] = useState('');
	function add() {
		const v = draft.trim();
		if (!v) return;
		if (!items.some((x) => x.toLowerCase() === v.toLowerCase())) onChange([...items, v]);
		setDraft('');
	}
	return (
		<div className="grid gap-g8">
			<Label htmlFor={id}>{label}</Label>
			{items.length > 0 && (
				<ul className="flex flex-wrap gap-g8">
					{items.map((a) => (
						<li
							key={a}
							className="flex min-h-11 max-w-full items-center gap-g5 rounded-full border border-border bg-muted pl-g13 text-body md:min-h-8"
						>
							<span className="min-w-0 break-words">{a}</span>
							<button
								type="button"
								aria-label={`Remove ${a}`}
								className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground md:size-8"
								onClick={() => onChange(items.filter((x) => x !== a))}
							>
								<XIcon className="size-4" aria-hidden="true" />
							</button>
						</li>
					))}
				</ul>
			)}
			<div className="grid grid-cols-[minmax(0,1fr)_auto] gap-g8">
				<Input
					id={id}
					className="h-11 md:h-9"
					placeholder={placeholder}
					value={draft}
					maxLength={200}
					onChange={(e) => setDraft(e.target.value)}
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

function QuickFit({ google }: { google: Google }) {
	const [titles, setTitles] = useState(google.targetTitles);
	const [places, setPlaces] = useState(google.locations);
	const [remoteOk, setRemoteOk] = useState(google.remoteOk);
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [error, setError] = useState('');

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setError('');
		setState('saving');
		try {
			// The whole object: a partial `google` would reset the other fields to their defaults.
			await api.send('PUT', '/api/settings', {
				google: { ...google, targetTitles: titles, locations: places, remoteOk },
			});
			setState('saved');
		} catch {
			setError("Couldn't save.");
			setState('idle');
		}
	}

	return (
		<SectionCard
			title="Quick fit"
			info="Matches are scored on how close the title is to these, and whether the place is one of yours. A watched-board role is listed only when its title has every word of one of these, with the same level word (Staff, Senior). Saving rescores the list at once."
		>
			<form
				onSubmit={save}
				onChange={() => setState('idle')}
				noValidate
				className="grid gap-g21 p-g21"
			>
				<ChipList
					id="target-titles"
					label="Target titles"
					placeholder="e.g. Product Designer"
					items={titles}
					onChange={(v) => {
						setTitles(v);
						setState('idle');
					}}
				/>
				<ChipList
					id="locations"
					label="Locations"
					placeholder="e.g. New York"
					items={places}
					onChange={(v) => {
						setPlaces(v);
						setState('idle');
					}}
				/>
				<label className="flex min-h-11 items-center justify-between gap-g13 text-body">
					Remote roles count
					<input
						type="checkbox"
						role="switch"
						aria-label="Remote roles count"
						aria-checked={remoteOk}
						checked={remoteOk}
						onChange={(e) => setRemoteOk(e.target.checked)}
						className="size-6 accent-primary"
					/>
				</label>
				{error && (
					<p role="alert" className="text-body text-destructive">
						{error}
					</p>
				)}
				<div className="flex items-center gap-g13">
					<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
						Save
					</Button>
					{state === 'saved' && (
						<span role="status" className="text-body text-muted-foreground">
							Saved.
						</span>
					)}
				</div>
			</form>
		</SectionCard>
	);
}
