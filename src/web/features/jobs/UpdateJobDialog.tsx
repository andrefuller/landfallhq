import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import type { JobChange, JobUpdateRead } from '../../../shared/api';
import { MAX_UPLOAD } from '../../../shared/api-values';

type Source = { text?: string; url?: string };

type Phase =
	| {
			kind: 'input';
			notice: string;
			error: string;
			keyMsg: { text: string; badKey: boolean } | null;
	  }
	| { kind: 'reading' }
	| { kind: 'review'; changes: JobChange[]; mismatch: { title: string; company: string } | null }
	| { kind: 'nothing' };

const input = (extra: Partial<Extract<Phase, { kind: 'input' }>> = {}): Phase => ({
	kind: 'input',
	notice: '',
	error: '',
	keyMsg: null,
	...extra,
});

const FIELD_LABELS: Record<JobChange['field'], string> = {
	title: 'Title',
	location: 'Location',
	workMode: 'Work mode',
	apply: 'How to apply',
	salary: 'Salary range',
	mustHaves: 'Must-haves',
	niceToHaves: 'Nice-to-haves',
	description: 'Description',
};

const NOT_SET = 'Not set';
const MODES: Record<string, string> = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };
const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

function salaryText({ min, max }: { min: number | null; max: number | null }) {
	if (min != null && max != null) return `${money(min)}–${money(max)}`;
	if (min != null) return `From ${money(min)}`;
	if (max != null) return `Up to ${money(max)}`;
	return NOT_SET;
}

function applyText({ method, target }: { method: string | null; target: string | null }) {
	if (!method && !target) return NOT_SET;
	const name = method === 'email' ? 'Email' : method === 'web' ? 'Web' : 'Other';
	return target ? `${name} · ${target}` : name;
}

/** The old and new text of a change, or the lines it adds. */
function describe(c: JobChange): { old: string; next: string } | { added: string[] } {
	switch (c.field) {
		case 'title':
		case 'location':
			return { old: c.old || NOT_SET, next: c.next };
		case 'workMode':
			return { old: (c.old && MODES[c.old]) || c.old || NOT_SET, next: MODES[c.next] ?? c.next };
		case 'apply':
			return { old: applyText(c.old), next: applyText(c.next) };
		case 'salary':
			return { old: salaryText(c.old), next: salaryText(c.next) };
		case 'mustHaves':
		case 'niceToHaves':
			return { added: c.added };
		case 'description':
			// An append already starts with its "From the recruiter (date):" heading.
			return c.mode === 'append'
				? { added: [c.next.replace('\n', ' ')] }
				: { old: c.old || NOT_SET, next: c.next };
	}
}

function ChangeRow({
	change,
	ticked,
	onToggle,
}: {
	change: JobChange;
	ticked: boolean;
	onToggle: () => void;
}) {
	const d = describe(change);
	return (
		<li>
			<label className="flex cursor-pointer items-start gap-g13 py-g8">
				<input
					type="checkbox"
					className="mt-g5 size-4 shrink-0"
					checked={ticked}
					onChange={onToggle}
				/>
				<span className="grid min-w-0 gap-g3">
					<span className="font-medium text-small text-muted-foreground">
						{FIELD_LABELS[change.field]}
					</span>{' '}
					{'added' in d ? (
						<span className="grid min-w-0 gap-g5 text-body [overflow-wrap:anywhere]">
							{d.added.map((a) => (
								<span key={a}>+ {a}</span>
							))}
						</span>
					) : (
						<span className="min-w-0 text-body [overflow-wrap:anywhere]">
							<span className="text-muted-foreground text-small">{d.old}</span> →{' '}
							<span>{d.next}</span>
						</span>
					)}
				</span>
			</label>
		</li>
	);
}

const countOf = (n: number) => `${n} ${n === 1 ? 'change' : 'changes'}`;

function Flow({
	job,
	initial,
	onSaved,
	close,
}: {
	job: { id: number; title: string };
	initial?: Source;
	onSaved: () => void;
	close: () => void;
}) {
	const [phase, setPhase] = useState<Phase>(initial ? { kind: 'reading' } : input());
	const [text, setText] = useState('');
	const [file, setFile] = useState<File | null>(null);
	const [ticked, setTicked] = useState<Set<number>>(new Set());
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState('');
	const started = useRef(false);
	const fileInput = useRef<HTMLInputElement>(null);
	// Each step's own first stop takes focus when the step changes, so the keyboard doesn't fall
	// back to the dialog itself when the step it was on goes away.
	const root = useRef<HTMLDivElement>(null);
	const firstStep = useRef(true);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the step changes
	useEffect(() => {
		if (firstStep.current) {
			firstStep.current = false;
			return;
		}
		root.current?.querySelector<HTMLElement>('[data-step-focus]')?.focus();
	}, [phase]);

	function show(r: JobUpdateRead) {
		setFile(null);
		if (r.needText)
			return setPhase(input({ notice: "Couldn't read that page. Paste the text instead." }));
		if (r.changes.length === 0) return setPhase({ kind: 'nothing' });
		setTicked(new Set(r.changes.map((_, i) => i)));
		setPhase({ kind: 'review', changes: r.changes, mismatch: r.mismatch });
	}

	function fail(err: unknown, pdf: boolean) {
		// The file input remounts empty, so forget the file too: the next Read it reads what's shown.
		setFile(null);
		const apiErr = err instanceof ApiError ? err : null;
		const keyMsg = apiErr ? aiErrorMessage(apiErr) : null;
		if (keyMsg)
			return setPhase(
				input({ keyMsg: { text: keyMsg.text, badKey: apiErr?.code === 'ai_bad_key' } }),
			);
		if (pdf && apiErr?.status === 413) return setPhase(input({ error: 'That PDF is over 10 MB.' }));
		if (pdf && apiErr?.code === 'bad_file')
			return setPhase(
				input({ error: 'That PDF has no text to read. It may be a scan; paste the text instead.' }),
			);
		setPhase(input({ error: "Couldn't read that. Try again." }));
	}

	async function readSource(body: Source) {
		setPhase({ kind: 'reading' });
		try {
			show(await api.send<JobUpdateRead>('POST', `/api/jobs/${job.id}/update/read`, body));
		} catch (err) {
			fail(err, false);
		}
	}

	async function readPdf(f: File) {
		if (f.size > MAX_UPLOAD) return setPhase(input({ error: 'That PDF is over 10 MB.' }));
		setPhase({ kind: 'reading' });
		const body = new FormData();
		body.append('file', f);
		try {
			const res = await fetch(`/api/jobs/${job.id}/update/pdf`, {
				method: 'POST',
				credentials: 'same-origin',
				body,
			});
			const data = await res.json().catch(() => undefined);
			if (!res.ok) throw new ApiError(res.status, data?.error ?? 'unknown', undefined, data);
			show(data as JobUpdateRead);
		} catch (err) {
			fail(err, true);
		}
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once per opening; `started` guards StrictMode's second pass
	useEffect(() => {
		if (!initial || started.current) return;
		started.current = true;
		void readSource(initial);
	}, []);

	async function save(changes: JobChange[]) {
		setSaving(true);
		setSaveError('');
		try {
			await api.send('POST', `/api/jobs/${job.id}/update/apply`, {
				changes: changes.filter((_, i) => ticked.has(i)),
			});
		} catch {
			setSaveError("Couldn't save the changes. Try again.");
			setSaving(false);
			return;
		}
		onSaved();
		close();
	}

	return (
		<div ref={root} className="contents">
			{view()}
		</div>
	);

	function view() {
		if (phase.kind === 'reading')
			return (
				<p role="status" tabIndex={-1} data-step-focus className="text-body text-muted-foreground">
					Reading… this takes 15–30 seconds.
				</p>
			);

		if (phase.kind === 'nothing')
			return (
				<div className="grid gap-g13">
					<p className="text-body">Nothing new: everything in it matches what's saved.</p>
					<div className="flex justify-end">
						<Button type="button" data-step-focus className="h-11 md:h-9" onClick={close}>
							Done
						</Button>
					</div>
				</div>
			);

		if (phase.kind === 'review') {
			const { changes, mismatch } = phase;
			return (
				<div className="grid gap-g13">
					{mismatch && (
						<p
							role="alert"
							className="rounded-md border border-warn/30 bg-warn/10 p-g13 font-semibold text-body text-warn"
						>
							This looks like a different job: {mismatch.title} at {mismatch.company}. Check before
							saving.
						</p>
					)}
					<h3 tabIndex={-1} data-step-focus className="font-semibold text-body">
						{countOf(changes.length)} from the message
					</h3>
					<ul className="divide-y divide-border">
						{changes.map((c, i) => (
							<ChangeRow
								key={c.field}
								change={c}
								ticked={ticked.has(i)}
								onToggle={() =>
									setTicked((t) => {
										const n = new Set(t);
										if (!n.delete(i)) n.add(i);
										return n;
									})
								}
							/>
						))}
					</ul>
					{saveError && (
						<p role="alert" className="text-body text-destructive">
							{saveError}
						</p>
					)}
					<div className="flex justify-end gap-g8">
						<Button
							type="button"
							variant="outline"
							className="h-11 md:h-9"
							disabled={saving}
							onClick={close}
						>
							Cancel
						</Button>
						<Button
							type="button"
							className="h-11 md:h-9"
							disabled={ticked.size === 0 || saving}
							onClick={() => void save(changes)}
						>
							Save {countOf(ticked.size)}
						</Button>
					</div>
				</div>
			);
		}

		const ready = !!text.trim() || !!file;
		return (
			<form
				className="grid gap-g13"
				onSubmit={(e) => {
					e.preventDefault();
					if (file) void readPdf(file);
					else if (text.trim()) void readSource({ text: text.trim() });
				}}
			>
				{phase.notice && <p className="text-body">{phase.notice}</p>}
				<div className="grid gap-g8">
					<Label htmlFor="update-job-text">Paste the recruiter's message</Label>
					<Textarea
						data-step-focus
						id="update-job-text"
						rows={8}
						maxLength={60_000}
						value={text}
						onChange={(e) => setText(e.target.value)}
					/>
				</div>
				<div className="flex flex-wrap items-center gap-g8 text-body">
					<span>or</span>
					{/* The button below opens it; hidden from screen readers so they hear one "Choose a PDF". */}
					<input
						ref={fileInput}
						id="update-job-pdf"
						type="file"
						accept="application/pdf,.pdf"
						className="sr-only"
						tabIndex={-1}
						aria-hidden="true"
						onChange={(e) => setFile(e.target.files?.[0] ?? null)}
					/>
					<Button
						type="button"
						variant="outline"
						className="h-11 md:h-9"
						onClick={() => fileInput.current?.click()}
					>
						Choose a PDF
					</Button>
					{file && <span className="text-small">{file.name}</span>}
					<span className="text-muted-foreground text-small">(up to 10 MB)</span>
				</div>
				{phase.error && (
					<p role="alert" className="text-body text-destructive">
						{phase.error}
					</p>
				)}
				{phase.keyMsg && (
					<p role="alert" className="text-body">
						<Link to="/settings/ai" onClick={close} className="underline">
							{phase.keyMsg.text}
						</Link>
						{phase.keyMsg.badKey ? '.' : ' to read for you.'}
					</p>
				)}
				<div className="flex justify-end gap-g8">
					<Button type="button" variant="outline" className="h-11 md:h-9" onClick={close}>
						Cancel
					</Button>
					<Button type="submit" className="h-11 md:h-9" disabled={!ready}>
						Read it
					</Button>
				</div>
			</form>
		);
	}
}

/** Fold a recruiter's message, a link or a PDF into a tracked job, one reviewed change at a time. */
export function UpdateJobDialog({
	job,
	open,
	onOpenChange,
	onSaved,
	initial,
}: {
	job: { id: number; title: string };
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onSaved: () => void;
	/** Read this at once, straight to the review. */
	initial?: Source;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle>Update {job.title}</DialogTitle>
					<DialogDescription>Nothing is saved until you confirm.</DialogDescription>
				</DialogHeader>
				{open && (
					<Flow job={job} initial={initial} onSaved={onSaved} close={() => onOpenChange(false)} />
				)}
			</DialogContent>
		</Dialog>
	);
}
