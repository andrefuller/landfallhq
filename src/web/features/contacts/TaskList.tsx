import { ArrowRightLeftIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { m } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { ActionMenu } from '@/components/action-menu';
import { shortDate } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { foldMotion, pulseClass, useFold, usePulses } from '@/lib/fold';
import type { TaskRow } from '../../../shared/api';
import { MoveTaskDialog } from './MoveTaskDialog';

const btn = 'h-11 md:h-9';

function DeleteTaskDialog({
	task,
	onOpenChange,
	onConfirm,
}: {
	task: TaskRow | null;
	onOpenChange: (open: boolean) => void;
	/** Deleting doesn't wait here: the list folds the row away and says if it fails. */
	onConfirm: (task: TaskRow) => void;
}) {
	if (!task) return null;
	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Delete "${task.title}"?`}</DialogTitle>
					<DialogDescription>This can't be undone.</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" className={btn} onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button variant="destructive" className={btn} onClick={() => onConfirm(task)}>
						Delete task
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** A task's title and due date, edited in place of its row; an empty date clears it. */
function EditTaskForm({
	task,
	onDone,
	onCancel,
}: {
	task: TaskRow;
	onDone: () => void;
	onCancel: () => void;
}) {
	const [title, setTitle] = useState(task.title);
	const [dueDate, setDueDate] = useState(task.dueDate ?? '');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');

	async function save(e: React.FormEvent) {
		e.preventDefault();
		const t = title.trim();
		if (!t) return;
		setBusy(true);
		setError('');
		try {
			await api.send('PATCH', `/api/tasks/${task.id}`, { title: t, dueDate: dueDate || null });
			onDone();
		} catch {
			setBusy(false);
			setError("Couldn't save that task. Try again.");
		}
	}

	return (
		<form
			onSubmit={save}
			onKeyDown={(e) => e.key === 'Escape' && !busy && onCancel()}
			className="grid gap-g8 py-g5"
		>
			<div className="flex flex-wrap gap-g8">
				<Input
					aria-label="Edit title"
					className="h-11 min-w-40 flex-1 md:h-9"
					maxLength={500}
					autoFocus
					value={title}
					disabled={busy}
					onChange={(e) => setTitle(e.target.value)}
				/>
				<Input
					aria-label="Edit due date"
					type="date"
					className="h-11 w-auto md:h-9"
					value={dueDate}
					disabled={busy}
					onChange={(e) => setDueDate(e.target.value)}
				/>
			</div>
			<div className="flex gap-g8">
				<Button type="submit" className={btn} disabled={busy || !title.trim()}>
					{busy ? 'Saving…' : 'Save'}
				</Button>
				<Button type="button" variant="outline" className={btn} disabled={busy} onClick={onCancel}>
					Cancel
				</Button>
			</div>
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
		</form>
	);
}

/**
 * Open tasks first, then done ones; tick to complete, or add a new one for this job/contact.
 * Each task's menu edits its title and due date, moves it to another job or person, or deletes it.
 */
export function TaskList({
	tasks,
	jobId,
	contactId,
	onChange,
}: {
	tasks: TaskRow[];
	jobId?: number;
	contactId?: number;
	onChange: () => void;
}) {
	const [title, setTitle] = useState('');
	const [dueDate, setDueDate] = useState('');
	const [error, setError] = useState('');
	const [editing, setEditing] = useState<number | null>(null);
	const [moving, setMoving] = useState<TaskRow | null>(null);
	const [deleting, setDeleting] = useState<TaskRow | null>(null);
	// A second Add while the first is out would add the task twice.
	const adding = useRef(false);
	const [busy, setBusy] = useState(false);
	const { leaving, fold, unfold, still } = useFold<number>();
	const { pulsing, pulse } = usePulses<number>();
	// Ticks shown before the server has them; each goes once the tasks agree with it.
	const [ticked, setTicked] = useState<ReadonlyMap<number, boolean>>(new Map());
	useEffect(() => {
		setTicked((now) => {
			const next = new Map(now);
			for (const t of tasks) if (now.get(t.id) === (t.doneAt !== null)) next.delete(t.id);
			return next.size === now.size ? now : next;
		});
	}, [tasks]);
	const isDone = (t: TaskRow) => ticked.get(t.id) ?? t.doneAt !== null;
	// A task just added: it flashes when the reload brings it in.
	const fresh = useRef<number | null>(null);
	useEffect(() => {
		if (fresh.current !== null && tasks.some((t) => t.id === fresh.current)) {
			pulse(fresh.current);
			fresh.current = null;
		}
	}, [tasks, pulse]);
	const sorted = tasks.toSorted((a, b) => Number(isDone(a)) - Number(isDone(b)));

	async function run(action: () => Promise<unknown>, failure: string) {
		setError('');
		try {
			await action();
			// The tasks the parent reloads drop this tick's override, so it can't flicker back.
			onChange();
			return true;
		} catch {
			setError(failure);
			return false;
		}
	}

	function untick(id: number) {
		setTicked((now) => {
			const next = new Map(now);
			next.delete(id);
			return next;
		});
	}

	async function tick(t: TaskRow, done: boolean) {
		setTicked((now) => new Map(now).set(t.id, done));
		const ok = await run(
			() => api.send('PATCH', `/api/tasks/${t.id}`, { done }),
			"Couldn't update that task.",
		);
		if (ok) pulse(t.id);
		else untick(t.id);
	}

	/** Folds the row away now; it comes back if the server says no. */
	async function remove(t: TaskRow) {
		setDeleting(null);
		fold(t.id);
		const ok = await run(
			() => api.send('DELETE', `/api/tasks/${t.id}`),
			"Couldn't delete that task.",
		);
		if (!ok) unfold(t.id);
	}

	async function add(e: React.FormEvent) {
		e.preventDefault();
		const t = title.trim();
		if (!t || adding.current) return;
		adding.current = true;
		setBusy(true);
		const ok = await run(async () => {
			const created = await api.send<TaskRow>('POST', '/api/tasks', {
				title: t,
				...(dueDate ? { dueDate } : {}),
				...(jobId !== undefined ? { jobId } : {}),
				...(contactId !== undefined ? { contactId } : {}),
			});
			fresh.current = created.id;
		}, "Couldn't add that task.");
		adding.current = false;
		setBusy(false);
		if (!ok) return;
		setTitle('');
		setDueDate('');
	}

	return (
		<div className="grid gap-g13">
			{sorted.length === 0 ? (
				<p className="text-body text-muted-foreground">No tasks yet.</p>
			) : (
				<ul className="grid gap-g5">
					{sorted.map((t) => {
						const out = leaving.has(t.id);
						const done = isDone(t);
						return (
							<m.li
								key={t.id}
								{...foldMotion(out, still)}
								data-pulse={pulsing(t.id) ? 'ok' : undefined}
								className={`overflow-hidden rounded-md ${pulsing(t.id) ? pulseClass : ''}`}
							>
								{editing === t.id ? (
									<EditTaskForm
										task={t}
										onCancel={() => setEditing(null)}
										onDone={() => {
											setEditing(null);
											pulse(t.id);
											onChange();
										}}
									/>
								) : (
									<div className="flex min-h-11 items-center gap-g13 md:min-h-9">
										{/* A 44px target around the small box, as on Today. */}
										<label className="-ml-2 flex size-11 shrink-0 cursor-pointer items-center justify-center md:size-9">
											<input
												type="checkbox"
												className="size-4 accent-primary"
												aria-label={`Done: ${t.title}`}
												checked={done}
												// Leaving: out of reach (inert does it in browsers, this in tests too).
												disabled={out}
												onChange={(e) => void tick(t, e.target.checked)}
											/>
										</label>
										<span
											className={`flex-1 text-body ${done ? 'text-muted-foreground line-through' : ''}`}
										>
											{t.title}
										</span>
										{t.dueDate && (
											<span className="text-small text-muted-foreground">
												{shortDate(t.dueDate)}
											</span>
										)}
										<ActionMenu
											label={`Actions for ${t.title}`}
											title={t.title}
											groups={[
												{
													items: [
														{
															label: 'Edit',
															icon: PencilIcon,
															disabled: out,
															onSelect: () => setEditing(t.id),
														},
														{
															label: 'Move to…',
															icon: ArrowRightLeftIcon,
															disabled: out,
															onSelect: () => setMoving(t),
														},
														{
															label: 'Delete',
															icon: Trash2Icon,
															destructive: true,
															disabled: out,
															onSelect: () => setDeleting(t),
														},
													],
												},
											]}
										/>
									</div>
								)}
							</m.li>
						);
					})}
				</ul>
			)}
			<form onSubmit={add} className="flex flex-wrap gap-g8">
				<Input
					aria-label="New task"
					placeholder="New task"
					className="h-11 min-w-40 flex-1 md:h-9"
					maxLength={500}
					value={title}
					onChange={(e) => setTitle(e.target.value)}
				/>
				<Input
					aria-label="Due date"
					type="date"
					className="h-11 w-auto md:h-9"
					value={dueDate}
					onChange={(e) => setDueDate(e.target.value)}
				/>
				<Button
					type="submit"
					variant="outline"
					className="h-11 md:h-9"
					disabled={busy || !title.trim()}
				>
					{busy ? 'Adding…' : 'Add task'}
				</Button>
			</form>
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
			<MoveTaskDialog
				task={moving}
				onOpenChange={(o) => !o && setMoving(null)}
				onMoved={() => {
					// Moved to another job or person: it leaves this list.
					if (moving) fold(moving.id);
					setMoving(null);
					onChange();
				}}
			/>
			<DeleteTaskDialog
				task={deleting}
				onOpenChange={(o) => !o && setDeleting(null)}
				onConfirm={(t) => void remove(t)}
			/>
		</div>
	);
}
