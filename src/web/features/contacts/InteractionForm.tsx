import { m, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Field, selectCls } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import { OPEN, pulseClass, SHUT } from '@/lib/fold';
import { GROW_MS } from '@/lib/motion-timing';
import type { InteractionKind, InteractionResponse } from '../../../shared/api';
import { todayIn } from '../../../shared/dates';

type Links = { jobId?: number; contactId?: number };
type LinkPick = {
	field: 'jobId' | 'contactId';
	label: string;
	none: string;
	options: { id: number; name: string }[];
};

const KINDS: { value: InteractionKind; label: string }[] = [
	{ value: 'call', label: 'Call' },
	{ value: 'email', label: 'Email' },
	{ value: 'meeting', label: 'Meeting' },
	{ value: 'message', label: 'Message' },
	{ value: 'note', label: 'Note' },
];

/** Real two-way contact with an employer counts by default; messages and notes don't (H2). */
const countsByDefault = (kind: InteractionKind) =>
	kind === 'call' || kind === 'email' || kind === 'meeting';

/**
 * Logs a call, email, meeting, message or note against a job and/or contact.
 * "Counts for DOL" logs a WS5 employer contact directly, because the user is confirming it happened.
 */
export function InteractionForm({
	jobId,
	contactId,
	pick,
	timeZone,
	onLogged,
}: {
	jobId?: number;
	contactId?: number;
	/** Optional "the other side" of the entry: who it was with, or which job it was about. */
	pick?: LinkPick;
	timeZone: string;
	onLogged: () => void;
}) {
	const dol = useDol().enabled;
	const still = useReducedMotion() ?? false;
	// What a save brings in (the confirmation, a suggested task) wipes open from the top.
	const wipe = {
		initial: still ? (false as const) : SHUT,
		animate: OPEN,
		transition: { duration: GROW_MS / 1000, ease: 'easeOut' as const },
		className: 'overflow-hidden',
	};
	const today = todayIn(timeZone);
	const [kind, setKind] = useState<InteractionKind>('call');
	const [countsForDol, setCountsForDol] = useState(true);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState('');
	const [logged, setLogged] = useState<'dol' | 'plain' | null>(null);
	const [suggested, setSuggested] = useState<{ title: string; links: Links } | null>(null);
	const [formKey, setFormKey] = useState(0);

	function changeKind(next: InteractionKind) {
		setKind(next);
		setCountsForDol(countsByDefault(next));
	}

	async function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (sending) return;
		const f = new FormData(e.currentTarget);
		const text = (k: string) => String(f.get(k) ?? '').trim();
		const nextSteps = text('nextSteps');
		const result = text('result');
		const picked = pick && text('pick') ? { [pick.field]: Number(text('pick')) } : {};
		const links: Links = {
			...(jobId !== undefined ? { jobId } : {}),
			...(contactId !== undefined ? { contactId } : {}),
			...picked,
		};
		setSending(true);
		setError('');
		setLogged(null);
		setSuggested(null);
		try {
			const res = await api.send<InteractionResponse>('POST', '/api/interactions', {
				...links,
				kind,
				date: text('date'),
				summary: text('summary'),
				...(nextSteps ? { nextSteps } : {}),
				countsForDol: dol && kind !== 'note' && countsForDol,
				...(result ? { result } : {}),
			});
			setLogged(res.dol ? 'dol' : 'plain');
			setSuggested(res.suggestedTask ? { title: res.suggestedTask.title, links } : null);
			setKind('call');
			setCountsForDol(true);
			setFormKey((k) => k + 1);
			onLogged();
		} catch {
			setError("Couldn't log that. Check the date isn't in the future.");
		} finally {
			setSending(false);
		}
	}

	async function addTask(task: { title: string; links: Links }) {
		setSuggested(null);
		try {
			await api.send('POST', '/api/tasks', { title: task.title, ...task.links });
			onLogged();
		} catch {
			setError("Couldn't add that task.");
		}
	}

	return (
		<div className="grid gap-g13">
			<form key={formKey} onSubmit={submit} className="grid gap-g13">
				<div className="grid grid-cols-2 gap-g13">
					<div className="grid gap-g8">
						<Label htmlFor="ix-kind">Kind</Label>
						<select
							id="ix-kind"
							className={selectCls}
							value={kind}
							onChange={(e) => changeKind(e.target.value as InteractionKind)}
						>
							{KINDS.map((k) => (
								<option key={k.value} value={k.value}>
									{k.label}
								</option>
							))}
						</select>
					</div>
					<Field
						label="Date"
						id="ix-date"
						name="date"
						type="date"
						defaultValue={today}
						max={today}
						required
					/>
				</div>
				{pick && pick.options.length > 0 && (
					<div className="grid gap-g8">
						<Label htmlFor="ix-pick">{pick.label}</Label>
						<select id="ix-pick" name="pick" className={selectCls} defaultValue="">
							<option value="">{pick.none}</option>
							{pick.options.map((o) => (
								<option key={o.id} value={o.id}>
									{o.name}
								</option>
							))}
						</select>
					</div>
				)}
				<div className="grid gap-g8">
					<Label htmlFor="ix-summary">Summary</Label>
					<Textarea id="ix-summary" name="summary" rows={3} maxLength={5000} required />
				</div>
				<Field label="Next steps" id="ix-next" name="nextSteps" maxLength={5000} />
				{dol && (
					<label className="flex min-h-11 items-center gap-g8 text-body md:min-h-8">
						<input
							type="checkbox"
							className="size-4 accent-primary"
							checked={kind !== 'note' && countsForDol}
							disabled={kind === 'note'}
							onChange={(e) => setCountsForDol(e.target.checked)}
						/>
						Counts for DOL
					</label>
				)}
				{dol && kind !== 'note' && countsForDol && (
					<Field
						label="Result"
						id="ix-result"
						name="result"
						maxLength={500}
						placeholder="e.g. Sent resume, phone screen set"
					/>
				)}
				{error && (
					<p role="alert" className="text-body text-destructive">
						{error}
					</p>
				)}
				<Button type="submit" className="h-11 md:h-9" disabled={sending}>
					{sending ? 'Logging…' : 'Log activity'}
				</Button>
			</form>

			{logged && (
				<m.div {...wipe}>
					<p
						role="status"
						data-pulse="ok"
						className={`flex w-fit gap-g13 rounded-md px-g5 text-body ${pulseClass}`}
					>
						{logged === 'dol' ? (
							<>
								<span>Logged for DOL</span>
								<Link to="/dol" className="underline">
									View DOL log
								</Link>
							</>
						) : (
							<span>Logged</span>
						)}
					</p>
				</m.div>
			)}
			{suggested && (
				<m.div {...wipe}>
					<div className="flex flex-wrap items-center gap-g8 rounded-md border border-border p-g13 text-body">
						<span className="flex-1">Add task: {suggested.title}?</span>
						<Button size="sm" className="h-11 md:h-8" onClick={() => void addTask(suggested)}>
							Add
						</Button>
						<Button
							size="sm"
							variant="outline"
							className="h-11 md:h-8"
							onClick={() => setSuggested(null)}
						>
							Skip
						</Button>
					</div>
				</m.div>
			)}
		</div>
	);
}
