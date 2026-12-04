import { cn } from 'cn';
import { RefreshCwIcon } from 'lucide-react';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { useDol } from '@/lib/dol';
import { pulseClass } from '@/lib/fold';
import type { AiProvider, AiTask, AiTaskSetting, ModelList } from '../../../../shared/ai';
import { AI_TASKS } from '../../../../shared/ai-values';
import type { Settings } from '../../../../shared/api';
import { TaskRow } from './TaskRow';

type Ai = Settings['ai'];

/** The tasks whose provider, model or temperature differ from the saved ones, in task order. */
export function dirtyTasks(saved: Ai, ai: Ai): AiTask[] {
	return AI_TASKS.filter((task) => {
		const a = saved.tasks[task];
		const b = ai.tasks[task];
		return a.provider !== b.provider || a.model !== b.model || a.temperature !== b.temperature;
	});
}

/**
 * Six task rows, one open at a time, with a footer that counts unsaved changes. On phones the
 * footer floats above the tab bar (TabBar: h-16 at bottom max(0.75rem, safe area)) while dirty.
 */
export function TaskModels({
	ai,
	models,
	dirty,
	state,
	busy,
	refreshing,
	open,
	onOpenChange,
	error,
	onChangeTask,
	onRefresh,
	onDiscard,
	onSave,
}: {
	ai: Ai;
	models: Partial<Record<AiProvider, ModelList>>;
	dirty: number;
	state: 'idle' | 'saving' | 'saved';
	busy: boolean;
	refreshing: boolean;
	open: AiTask | null;
	onOpenChange: (task: AiTask | null) => void;
	error: string;
	onChangeTask: (task: AiTask, patch: Partial<AiTaskSetting>) => void;
	onRefresh: () => void;
	onDiscard: () => void;
	onSave: (e: React.FormEvent) => void;
}) {
	const dol = useDol();
	const status =
		dirty > 0
			? `${dirty} unsaved ${dirty === 1 ? 'change' : 'changes'}`
			: state === 'saved'
				? 'All changes saved'
				: '';
	return (
		<form onSubmit={onSave}>
			<SectionCard
				title="Models per task"
				headingLevel={3}
				info="Each task can use any provider. The icon shows where that task's data goes."
				actions={
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={refreshing ? 'Refreshing model lists' : 'Refresh model lists'}
						className="size-11 md:size-8"
						disabled={refreshing}
						onClick={onRefresh}
					>
						<RefreshCwIcon aria-hidden className={cn('size-4', refreshing && 'animate-spin')} />
					</Button>
				}
				footerClassName={cn(
					dirty > 0 &&
						'max-md:fixed max-md:inset-x-3 max-md:bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4.5rem)] max-md:z-40 max-md:rounded-xl max-md:border max-md:bg-card max-md:shadow-lg',
				)}
				footer={
					<div className="grid gap-g8">
						{error && (
							<p role="alert" className="text-destructive text-body">
								{error}
							</p>
						)}
						<div className="flex items-center gap-g8">
							{/* Always there, so screen readers hear each change; it flashes when all is saved. */}
							<span
								role="status"
								data-pulse={dirty === 0 && state === 'saved' ? 'ok' : undefined}
								className={cn(
									'mr-auto rounded-md text-muted-foreground text-body',
									dirty === 0 && state === 'saved' && `px-g5 ${pulseClass}`,
								)}
							>
								{status}
							</span>
							<Button
								type="button"
								variant="ghost"
								className="h-11 md:h-9"
								disabled={dirty === 0 || busy}
								onClick={onDiscard}
							>
								Discard
							</Button>
							<Button
								type="submit"
								className="h-11 md:h-9"
								disabled={dirty === 0 || busy || state === 'saving'}
							>
								{state === 'saving' ? 'Saving…' : 'Save'}
							</Button>
						</div>
					</div>
				}
			>
				{AI_TASKS.filter((task) => dol.enabled || task !== 'audit_scan').map((task) => (
					<TaskRow
						key={task}
						task={task}
						setting={ai.tasks[task]}
						list={models[ai.tasks[task].provider]}
						open={open === task}
						onToggle={() => onOpenChange(open === task ? null : task)}
						onChange={(patch) => onChangeTask(task, patch)}
					/>
				))}
			</SectionCard>
		</form>
	);
}
