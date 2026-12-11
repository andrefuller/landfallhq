import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { composing } from '@/lib/keys';
import type { FactRow, JobDetail } from '../../../shared/api';
import { type Kind, type RequirementRow, requirementRows, type Scored } from './fit';

const LIST = { must: 'mustHaves', nice: 'niceToHaves' } as const;
const GROUP = { must: 'Must-haves', nice: 'Nice-to-haves' } as const;
const NOUN = { must: 'must-have', nice: 'nice-to-have' } as const;
const MARK = {
	met: { sign: '✓', label: 'Met', className: 'text-ok' },
	partial: { sign: '◐', label: 'Partly', className: 'text-warn' },
	missing: { sign: '✗', label: 'Missing', className: 'text-destructive' },
} as const;

// Gaps first: what's missing, then what's partly met, then the rest in the job's order.
const RANK = { missing: 0, partial: 1, met: 2 } as const;
const rank = (r: RequirementRow) => (r.scored ? RANK[r.scored.result] : 2);

const factLabel = (f: FactRow) => f.text ?? [f.title, f.company].filter(Boolean).join(' at ');

/** ✓, ◐ or ✗, read out as Met, Partly or Missing. */
function Mark({ scored }: { scored?: Scored }) {
	if (!scored) return <span aria-hidden className="w-4 shrink-0" />;
	const m = MARK[scored.result];
	return (
		<span className={`w-4 shrink-0 text-center font-semibold ${m.className}`}>
			<span aria-hidden>{m.sign}</span>
			<span className="sr-only">{`${m.label}: `}</span>
		</span>
	);
}

/** Why it scored as it did: the note and the profile facts it cites. */
function Why({ row, facts }: { row: RequirementRow; facts: Map<number, string> }) {
	const s = row.scored;
	if (!s) return null;
	const cited = [...new Set(s.factIds.map((id) => facts.get(id)).filter(Boolean))] as string[];
	return (
		<div className="grid gap-g5 pt-g5 pl-g21 text-muted-foreground text-small">
			{row.index === null && <p>Found by the fit check in the description.</p>}
			{s.downgraded ? (
				<p>No evidence in your profile</p>
			) : (
				<>
					{s.note && <p>{s.note}</p>}
					{s.result !== 'missing' && cited.length > 0 && (
						<ul className="grid list-disc gap-g3 pl-g21">
							{/* The clamp is on the text, not the item: a line-clamp's -webkit-box display
							    would replace list-item and drop the bullet. */}
							{cited.map((t) => (
								<li key={t}>
									<span className="line-clamp-3">{t}</span>
								</li>
							))}
						</ul>
					)}
				</>
			)}
		</div>
	);
}

/**
 * The job's must-haves and nice-to-haves in one list, each marked with how it fits the profile
 * (✓ met, ◐ partly, ✗ missing), gaps first; open one to see why. Edit shows Remove and Add, and
 * each change saves at once.
 */
export function Requirements({
	job,
	onSaved,
	bare = false,
}: {
	job: JobDetail;
	onSaved: () => Promise<void>;
	/** Inside a card that already says Requirements: no heading of its own. */
	bare?: boolean;
}) {
	const [error, setError] = useState(false);
	const [editing, setEditing] = useState(false);
	// The lists as last edited here, so a second edit made before the first save lands builds on it.
	const [lists, setLists] = useState({ mustHaves: job.mustHaves, niceToHaves: job.niceToHaves });
	const pending = useRef(0);
	const server = useRef(job);
	server.current = job;
	const fromServer = () =>
		setLists({ mustHaves: server.current.mustHaves, niceToHaves: server.current.niceToHaves });
	// Follow the server's lists once no save is in flight.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the server's lists change
	useEffect(() => {
		if (pending.current === 0) fromServer();
	}, [job.mustHaves, job.niceToHaves]);

	const b = job.fitBreakdown;
	const [facts, setFacts] = useState<Map<number, string>>(new Map());
	const cites = !!b?.requirements.some((r) => r.factIds.length > 0);
	useEffect(() => {
		if (!cites) return;
		api.get<{ facts: FactRow[] }>('/api/profile').then(
			(r) => setFacts(new Map(r.facts.map((f) => [f.id, factLabel(f)]))),
			() => {},
		);
	}, [cites]);

	async function save(kind: Kind, items: string[]) {
		const key = LIST[kind];
		setError(false);
		setLists((l) => ({ ...l, [key]: items }));
		pending.current += 1;
		try {
			try {
				await api.send('PATCH', `/api/jobs/${job.id}`, { [key]: items });
			} finally {
				pending.current -= 1;
			}
			await onSaved();
		} catch {
			setError(true);
			// Show what the server has, not the edit it refused.
			if (pending.current === 0) fromServer();
		}
	}

	const rows = requirementRows(lists, b);
	const unscored = !!b && rows.some((r) => r.index !== null && !r.scored);
	return (
		<section
			aria-labelledby={bare ? undefined : `jp-req-${job.id}`}
			aria-label={bare ? 'Requirements' : undefined}
			className="grid gap-g13"
		>
			<div className="flex flex-wrap items-center gap-x-g13 gap-y-g5">
				{!bare && (
					<h2 id={`jp-req-${job.id}`} className="font-semibold text-body">
						Requirements
					</h2>
				)}
				{b && (
					<p aria-hidden className="text-muted-foreground text-small">
						<span className="text-ok">✓</span> met · <span className="text-warn">◐</span> partly ·{' '}
						<span className="text-destructive">✗</span> missing
					</p>
				)}
				<Button
					type="button"
					variant="outline"
					className="ml-auto h-11 md:h-9"
					aria-label={editing ? 'Done editing requirements' : 'Edit requirements'}
					onClick={() => setEditing((e) => !e)}
				>
					{editing ? 'Done' : 'Edit'}
				</Button>
			</div>
			{(['must', 'nice'] as const).map((kind) => (
				<Group
					key={kind}
					kind={kind}
					rows={rows.filter((r) => r.kind === kind).sort((x, y) => rank(x) - rank(y))}
					facts={facts}
					editing={editing}
					onChange={(items) => void save(kind, items)}
					items={lists[LIST[kind]]}
				/>
			))}
			{unscored && (
				<p className="text-muted-foreground text-small">
					Lines without a mark were added after the last fit check. Rescore to check them.
				</p>
			)}
			{error && (
				<span role="alert" className="text-body text-destructive">
					Couldn't save the list.
				</span>
			)}
		</section>
	);
}

function Group({
	kind,
	rows,
	items,
	facts,
	editing,
	onChange,
}: {
	kind: Kind;
	rows: RequirementRow[];
	items: string[];
	facts: Map<number, string>;
	editing: boolean;
	onChange: (items: string[]) => void;
}) {
	const [next, setNext] = useState('');
	const add = () => {
		const v = next.trim();
		if (v) onChange([...items, v]);
		setNext('');
	};
	const inputId = `jp-add-${kind}`;
	return (
		<div className="grid gap-g5">
			<h3 className="text-muted-foreground text-small">{GROUP[kind]}</h3>
			{rows.length === 0 && !editing && <p className="text-body text-muted-foreground">None</p>}
			{rows.length > 0 && (
				<ul className="grid gap-g3">
					{rows.map((r, i) => (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: lines may repeat and are removed by position
							key={`${i}-${r.text}`}
							className="flex items-start gap-g8 text-body"
						>
							{r.scored ? (
								<details className="group min-w-0 flex-1">
									<summary className="flex min-h-11 cursor-pointer list-none items-start gap-g8 py-g5 md:min-h-0 [&::-webkit-details-marker]:hidden">
										<Mark scored={r.scored} />
										<span className="min-w-0 flex-1">{r.text}</span>
										<span
											aria-hidden
											className="text-muted-foreground transition-transform group-open:rotate-90"
										>
											›
										</span>
									</summary>
									<Why row={r} facts={facts} />
								</details>
							) : (
								<span className="flex min-w-0 flex-1 items-start gap-g8 py-g5">
									<Mark />
									<span className="min-w-0 flex-1">{r.text}</span>
								</span>
							)}
							{editing && r.index !== null && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="h-11 text-muted-foreground md:h-8"
									aria-label={`Remove ${r.text}`}
									onClick={() => onChange(items.filter((_, j) => j !== r.index))}
								>
									Remove
								</Button>
							)}
						</li>
					))}
				</ul>
			)}
			{editing && (
				<div className="flex gap-g8">
					<Input
						id={inputId}
						aria-label={`Add a ${NOUN[kind]}`}
						placeholder={`Add a ${NOUN[kind]}`}
						className="h-11 md:h-9"
						maxLength={300}
						value={next}
						onChange={(e) => setNext(e.target.value)}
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
			)}
		</div>
	);
}
