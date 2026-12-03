import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { selectCls } from '@/components/form';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api } from '@/lib/api';
import { getSettings } from '@/lib/settings';
import type { ClosedQuiet, StatusRow } from '../../../shared/api';
import { canStartJobs } from '../../../shared/api-values';

/** What a 409 from DELETE /api/statuses/:id means, in words. */
function deleteProblem(err: unknown, label: string) {
	if (err instanceof ApiError && err.code === 'status_has_role')
		return `${label} is built in and used for automatic moves, so it can't be deleted. You can hide it instead.`;
	if (err instanceof ApiError && err.code === 'status_in_use')
		return `Some jobs are in ${label}, or new jobs start there. Move them first.`;
	return `Couldn't delete ${label}.`;
}

/**
 * Rename, reorder (up/down, no drag library), hide, mark as an end state, choose where new jobs
 * start, choose what closed jobs' rows count, add and delete pipeline statuses. Automatic moves find
 * statuses by role, never by name.
 */
export function StatusEditor() {
	const [statuses, setStatuses] = useState<StatusRow[]>([]);
	const [startId, setStartId] = useState<number | null>(null);
	const [closedQuiet, setClosedQuiet] = useState<ClosedQuiet>('last_contact');
	const [newLabel, setNewLabel] = useState('');
	const [error, setError] = useState('');
	// A save is out: moves and adds wait, since they build on `statuses` as it was before it.
	const saving = useRef(false);
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		try {
			const [s, settings] = await Promise.all([
				api.get<{ statuses: StatusRow[] }>('/api/statuses'),
				getSettings(),
			]);
			setStatuses(s.statuses);
			setStartId(settings.pipeline.startStatusId);
			setClosedQuiet(settings.pipeline.closedQuiet);
		} catch {
			setError("Couldn't load statuses.");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	/** Runs one save, then reloads. True when the save worked. */
	async function run(action: () => Promise<unknown>, failure: (err: unknown) => string) {
		setError('');
		saving.current = true;
		setBusy(true);
		let ok = true;
		try {
			await action();
		} catch (err) {
			setError(failure(err));
			ok = false;
		}
		await load();
		saving.current = false;
		setBusy(false);
		return ok;
	}

	const move = (index: number, by: -1 | 1) => {
		if (saving.current) return;
		const ids = statuses.map((s) => s.id);
		const [id] = ids.splice(index, 1);
		if (id === undefined) return;
		ids.splice(index + by, 0, id);
		void run(
			() => api.send('PUT', '/api/statuses/order', { ids }),
			() => "Couldn't reorder statuses.",
		);
	};

	const patch = (s: StatusRow, body: Partial<Pick<StatusRow, 'label' | 'hidden' | 'isEnd'>>) =>
		run(
			() => api.send('PATCH', `/api/statuses/${s.id}`, body),
			() => `Couldn't update ${s.label}.`,
		);

	// With no usable setting, new jobs start in the built-in Saved status (as the server does).
	const configured = statuses.find((s) => s.id === startId);
	const effectiveStart =
		configured && canStartJobs(configured)
			? configured.id
			: (statuses.find((s) => s.role === 'saved')?.id ?? null);

	return (
		<SectionCard title="Pipeline statuses">
			<div className="grid gap-g13 p-g21">
				<p className="text-body text-muted-foreground">
					Built-in statuses drive automatic moves (applying, interviews) and can be renamed or
					hidden, but not deleted.
				</p>
				{error && (
					<p role="alert" className="text-body text-destructive">
						{error}
					</p>
				)}
				<ol className="grid gap-g8">
					{statuses.map((s, i) => (
						<li
							key={s.id}
							className="flex flex-wrap items-center gap-g8 rounded-lg border border-border p-g8"
						>
							<Input
								key={`${s.id}:${s.label}`}
								aria-label={`Name of ${s.label}`}
								className="h-11 min-w-36 flex-1 md:h-9"
								maxLength={60}
								defaultValue={s.label}
								onBlur={(e) => {
									const label = e.target.value.trim();
									if (label && label !== s.label) void patch(s, { label });
									else e.target.value = s.label;
								}}
								onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
							/>
							{s.role && <span className="text-small text-muted-foreground">built in</span>}
							<div className="flex gap-g5">
								<Button
									variant="ghost"
									size="icon"
									className="size-11 md:size-9"
									aria-label={`Move ${s.label} up`}
									disabled={busy || i === 0}
									onClick={() => move(i, -1)}
								>
									<ArrowUpIcon aria-hidden />
								</Button>
								<Button
									variant="ghost"
									size="icon"
									className="size-11 md:size-9"
									aria-label={`Move ${s.label} down`}
									disabled={busy || i === statuses.length - 1}
									onClick={() => move(i, 1)}
								>
									<ArrowDownIcon aria-hidden />
								</Button>
							</div>
							<label className="flex min-h-11 items-center gap-g8 text-body md:min-h-9">
								<input
									type="checkbox"
									className="size-4 accent-primary"
									checked={s.hidden}
									onChange={(e) => void patch(s, { hidden: e.target.checked })}
								/>
								Hidden
							</label>
							<label className="flex min-h-11 items-center gap-g8 text-body md:min-h-9">
								<input
									type="checkbox"
									className="size-4 accent-primary"
									checked={s.isEnd}
									onChange={(e) => void patch(s, { isEnd: e.target.checked })}
								/>
								End state
							</label>
							{canStartJobs(s) && (
								<label className="flex min-h-11 items-center gap-g8 text-body md:min-h-9">
									<input
										type="radio"
										name="start-status"
										className="size-4 accent-primary"
										checked={effectiveStart === s.id}
										onChange={() =>
											void run(
												() =>
													api.send('PUT', '/api/settings', { pipeline: { startStatusId: s.id } }),
												() => "Couldn't change where new jobs start.",
											)
										}
									/>
									New jobs start here
								</label>
							)}
							{s.role === null && (
								<Button
									variant="ghost"
									className="h-11 text-destructive md:h-9"
									aria-label={`Delete ${s.label}`}
									onClick={() =>
										void run(
											() => api.send('DELETE', `/api/statuses/${s.id}`),
											(err) => deleteProblem(err, s.label),
										)
									}
								>
									Delete
								</Button>
							)}
						</li>
					))}
				</ol>
				<div className="grid max-w-80 gap-g8">
					<Label htmlFor="closed-quiet">Closed jobs show</Label>
					<select
						id="closed-quiet"
						className={selectCls}
						value={closedQuiet}
						disabled={busy}
						onChange={(e) => {
							const next = e.target.value as ClosedQuiet;
							setClosedQuiet(next);
							void run(
								() => api.send('PUT', '/api/settings', { pipeline: { closedQuiet: next } }),
								() => "Couldn't change what closed jobs show.",
							);
						}}
					>
						<option value="last_contact">Days quiet (since last contact)</option>
						<option value="closed">Days since closed</option>
						<option value="off">Nothing</option>
					</select>
				</div>
				<form
					className="flex flex-wrap gap-g8"
					onSubmit={(e) => {
						e.preventDefault();
						const label = newLabel.trim();
						if (!label || saving.current) return;
						void run(
							() => api.send('POST', '/api/statuses', { label }),
							() => "Couldn't add that status.",
						).then((ok) => ok && setNewLabel(''));
					}}
				>
					<Input
						aria-label="New status"
						placeholder="New status"
						className="h-11 max-w-60 md:h-9"
						maxLength={60}
						value={newLabel}
						onChange={(e) => setNewLabel(e.target.value)}
					/>
					<Button
						type="submit"
						variant="outline"
						className="h-11 md:h-9"
						disabled={busy || !newLabel.trim()}
					>
						Add status
					</Button>
				</form>
			</div>
		</SectionCard>
	);
}
