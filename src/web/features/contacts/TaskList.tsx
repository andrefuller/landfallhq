import { ArrowRightLeftIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { useRef, useState } from 'react';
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
import type { TaskRow } from '../../../shared/api';
import { MoveTaskDialog } from './MoveTaskDialog';

const btn = 'h-11 md:h-9';

function DeleteTaskDialog({
	task,
	onOpenChange,
	onDeleted,
}: {
	task: TaskRow | null;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	if (!task) return null;

	async function remove() {
		if (!task) return;
		setBusy(true);
		setError('');
		try {
			await api.send('DELETE', `/api/tasks/${task.id}`);
			setBusy(false);
			onDeleted();
		} catch {
			setBusy(false);
			setError("Couldn't delete this task. Try again.");
		}
	}

	return (
		<Dialog open onOpenChange={(o) => !busy && onOpenChange(o)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{`Delete "${task.title}"?`}</DialogTitle>
					<DialogDescription>This can't be undone.</DialogDescription>
				</DialogHeader>
				{error && (
					<p role="alert" className="text-destructive text-body">
						{error}
					</p>
				)}
				<DialogFooter>
					<Button
						variant="outline"
						className={btn}
						disabled={busy}
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button
						variant="destructive"
						className={btn}
						disabled={busy}
						onClick={() => void remove()}
					>
						{busy ? 'Deleting…' : 'Delete task'}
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
	const sorted = tasks.toSorted((a, b) => Number(a.doneAt !== null) - Number(b.doneAt !== null));

	async function run(action: () => Promise<unknown>, failure: string) {
		setError('');
		try {
			await action();
			onChange();
			return true;
		} catch {
			setError(failure);
			return false;
		}
	}

	async function add(e: React.FormEvent) {
		e.preventDefault();
		const t = title.trim();
		if (!t || adding.current) return;
		adding.current = true;
		setBusy(true);
		const ok = await run(
			() =>
				api.send('POST', '/api/tasks', {
					title: t,
					...(dueDate ? { dueDate } : {}),
					...(jobId !== undefined ? { jobId } : {}),
					...(contactId !== undefined ? { contactId } : {}),
				}),
			"Couldn't add that task.",
		);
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
					{sorted.map((t) =>
						editing === t.id ? (
							<li key={t.id}>
								<EditTaskForm
									task={t}
									onCancel={() => setEditing(null)}
									onDone={() => {
										setEditing(null);
										onChange();
									}}
								/>
							</li>
						) : (
							<li key={t.id} className="flex min-h-11 items-center gap-g13 md:min-h-9">
								<input
									type="checkbox"
									className="size-4 accent-primary"
									aria-label={`Done: ${t.title}`}
									checked={t.doneAt !== null}
									onChange={(e) =>
										void run(
											() => api.send('PATCH', `/api/tasks/${t.id}`, { done: e.target.checked }),
											"Couldn't update that task.",
										)
									}
								/>
								<span
									className={`flex-1 text-body ${t.doneAt !== null ? 'text-muted-foreground line-through' : ''}`}
								>
									{t.title}
								</span>
								{t.dueDate && (
									<span className="text-small text-muted-foreground">{shortDate(t.dueDate)}</span>
								)}
								<ActionMenu
									label={`Actions for ${t.title}`}
									title={t.title}
									groups={[
										{
											items: [
												{ label: 'Edit', icon: PencilIcon, onSelect: () => setEditing(t.id) },
												{
													label: 'Move to…',
													icon: ArrowRightLeftIcon,
													onSelect: () => setMoving(t),
												},
												{
													label: 'Delete',
													icon: Trash2Icon,
													destructive: true,
													onSelect: () => setDeleting(t),
												},
											],
										},
									]}
								/>
							</li>
						),
					)}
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
					Add task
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
					setMoving(null);
					onChange();
				}}
			/>
			<DeleteTaskDialog
				task={deleting}
				onOpenChange={(o) => !o && setDeleting(null)}
				onDeleted={() => {
					setDeleting(null);
					onChange();
				}}
			/>
		</div>
	);
}
