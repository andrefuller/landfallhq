import { m as motion } from 'motion/react';
import { useCallback, useEffect, useId, useState } from 'react';
import { selectCls } from '@/components/form';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { foldMotion, useFold } from '@/lib/fold';
import type { JobListItem } from '../../../shared/api';
import type { UnmatchedItem } from '../../../shared/mail';

const btn = 'h-11 md:h-9';

/** "Nov 8" for the day the server gives in their settings' zone. */
const day = (iso: string) =>
	new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	});

function UnmatchedRow({
	m,
	jobs,
	out,
	still,
	onFold,
	onUnfold,
	onGone,
}: {
	m: UnmatchedItem;
	jobs: JobListItem[];
	/** Folding away: attached or ignored, the server not yet heard from. */
	out: boolean;
	still: boolean;
	onFold: (id: number) => void;
	onUnfold: (id: number) => void;
	onGone: (id: number) => void;
}) {
	const pickerId = useId();
	const [jobId, setJobId] = useState('');
	const [error, setError] = useState('');
	const busy = out;

	// Attach and Ignore fold the row away at once; a failure brings it back with a note.
	async function act(path: string, body?: unknown, failed = "Couldn't do that. Try again.") {
		setError('');
		onFold(m.id);
		try {
			await api.send('POST', path, body);
			onGone(m.id);
		} catch {
			onUnfold(m.id);
			setError(failed);
		}
	}

	const from = m.fromName ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail;
	return (
		<motion.li
			{...foldMotion(out, still)}
			className="grid gap-g8 overflow-hidden px-g21 py-g13 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"
		>
			<div className="min-w-0">
				<div className="truncate font-medium text-body">{m.subject || '(no subject)'}</div>
				<div className="truncate text-muted-foreground text-body">{`${from} · ${day(m.day)}`}</div>
				{m.summary && <div className="text-muted-foreground text-small">{m.summary}</div>}
			</div>
			<div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-g8">
				<select
					id={pickerId}
					aria-label="Attach to job"
					className={`${selectCls} min-w-0 md:max-w-64`}
					value={jobId}
					disabled={busy}
					onChange={(e) => setJobId(e.target.value)}
				>
					<option value="">Attach to job…</option>
					{/* Closed jobs too: a rejection is usually for one already closed. */}
					{(['Open jobs', 'Closed jobs'] as const).map((group) => {
						const listed = jobs.filter((j) => j.status.isEnd === (group === 'Closed jobs'));
						return listed.length === 0 ? null : (
							<optgroup key={group} label={group}>
								{listed.map((j) => (
									<option key={j.id} value={j.id}>
										{j.company.name} · {j.title}
										{j.status.isEnd ? ` (${j.status.label})` : ''}
									</option>
								))}
							</optgroup>
						);
					})}
				</select>
				<Button
					type="button"
					className={btn}
					disabled={busy || !jobId}
					onClick={() =>
						void act(
							`/api/mail/${m.id}/assign`,
							{ jobId: Number(jobId) },
							"Couldn't attach it. Try again.",
						)
					}
				>
					Attach
				</Button>
				<Button
					type="button"
					variant="outline"
					className={btn}
					disabled={busy}
					onClick={() => void act(`/api/mail/${m.id}/ignore`, undefined, "Couldn't ignore it.")}
				>
					Ignore
				</Button>
			</div>
			{error && (
				<p role="alert" className="text-destructive text-body md:col-span-2">
					{error}
				</p>
			)}
		</motion.li>
	);
}

/**
 * Company replies the mail check couldn't put on one job (spec §7): attach each to a job, open
 * or closed, or ignore it. Hidden when there are none.
 */
export function UnmatchedList() {
	const [messages, setMessages] = useState<UnmatchedItem[]>([]);
	const [jobs, setJobs] = useState<JobListItem[]>([]);
	const [failed, setFailed] = useState(false);
	const { leaving, fold, unfold, gone, still } = useFold<number>();

	const load = useCallback(() => {
		api.get<{ messages: UnmatchedItem[] }>('/api/mail/unmatched').then(
			(r) => {
				setMessages(r.messages);
				setFailed(false);
			},
			() => setFailed(true),
		);
	}, []);

	useEffect(() => {
		load();
		api.get<{ jobs: JobListItem[] }>('/api/jobs').then(
			// Hidden statuses aren't shown anywhere else either.
			(r) => setJobs(r.jobs.filter((j) => !j.status.hidden)),
			() => {},
		);
	}, [load]);

	// Quiet, like the wrap-up list: most days there are none, but a failed load isn't "none".
	if (failed && messages.length === 0)
		return (
			<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-body">
				Couldn't load unmatched replies.
				<Button
					type="button"
					variant="link"
					className="h-auto min-h-11 px-g8 py-0 md:min-h-0 md:px-0"
					onClick={load}
				>
					Try again
				</Button>
			</p>
		);
	if (messages.length === 0) return null;
	// The count drops as a row folds away, not when the server answers.
	const n = messages.filter((m) => !leaving.has(m.id)).length;
	return (
		<SectionCard
			title="Unmatched"
			info="Replies that look job-related but couldn't be put on one job. Attach each to the right job, or ignore it."
			meta={`${n} ${n === 1 ? 'email' : 'emails'}`}
		>
			<ul className="divide-y divide-border">
				{messages.map((m) => (
					<UnmatchedRow
						key={m.id}
						m={m}
						jobs={jobs}
						out={leaving.has(m.id)}
						still={still}
						onFold={fold}
						onUnfold={unfold}
						onGone={(id) => gone(id, () => setMessages((list) => list.filter((x) => x.id !== id)))}
					/>
				))}
			</ul>
		</SectionCard>
	);
}
