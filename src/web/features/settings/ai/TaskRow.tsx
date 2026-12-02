import { cn } from 'cn';
import { ChevronDownIcon, CloudIcon, LaptopIcon, TriangleAlertIcon } from 'lucide-react';
import { useId } from 'react';
import { Segmented } from '@/components/segmented';
import { InfoTip, Tip } from '@/components/tip';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { AiProvider, AiTask, AiTaskSetting, ModelList } from '../../../../shared/ai';
import { capsFor } from '../../../../shared/ai-caps';
import {
	AI_PROVIDERS,
	AI_TASK_LABELS,
	PROVIDER_LABELS,
	PROVIDER_NAMES,
} from '../../../../shared/ai-values';
import { ModelCombobox } from './ModelCombobox';
import { ProviderMark } from './ProviderMark';

const DESTINATION: Record<AiProvider, string> = {
	anthropic: 'Anthropic',
	openai: 'OpenAI',
	openrouter: 'Via OpenRouter',
	ollama: 'This machine',
};

/** The quiet amber note after a task's model, short on the row and in full in its tooltip. */
export function chipFor(
	t: AiTaskSetting,
	list: ModelList | undefined,
): { short: string; full: string } | null {
	if (!list) return null;
	const name = PROVIDER_NAMES[t.provider];
	if (list.error === 'ai_no_key')
		return { short: 'No key', full: `Add your ${name} key in Provider keys above.` };
	if (list.error === 'ai_bad_key')
		return { short: 'Check key', full: `Check your ${name} key in Settings` };
	if (list.error || list.models.length === 0 || list.models.some((m) => m.id === t.model))
		return null;
	return {
		short: t.provider === 'ollama' ? 'Not installed' : `Not in ${name}'s list`,
		full: `${t.model} isn't in ${name}'s model list. It will still be sent as typed.`,
	};
}

const PROVIDER_OPTIONS = AI_PROVIDERS.map((p) => ({ value: p, label: PROVIDER_NAMES[p] }));

// A small tooltip trigger inside the row. Its 44px phone tap area overhangs without adding height.
const tipTrigger =
	'relative inline-flex shrink-0 items-center gap-g5 rounded text-small after:absolute after:-inset-y-3 after:inset-x-0 md:after:hidden';

/**
 * One task: name, provider mark, model and where its data goes, always visible. The toggle is a
 * button; the chip and destination sit beside it as their own tooltip triggers.
 */
export function TaskRow({
	task,
	setting: t,
	list,
	open,
	onToggle,
	onChange,
}: {
	task: AiTask;
	setting: AiTaskSetting;
	list: ModelList | undefined;
	open: boolean;
	onToggle: () => void;
	onChange: (patch: Partial<AiTaskSetting>) => void;
}) {
	const panelId = useId();
	const summaryId = useId();
	const label = AI_TASK_LABELS[task];
	const chip = chipFor(t, list);
	const local = t.provider === 'ollama';
	const listed = list?.models.find((m) => m.id === t.model);
	return (
		<div data-task-row className="group">
			{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the toggle button inside is the keyboard control; this makes the rest of the row clickable */}
			<div
				onClick={onToggle}
				className="grid min-h-13 cursor-pointer grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-g13 px-g21 py-g8 hover:bg-accent/40 md:flex md:py-0"
			>
				<button
					type="button"
					aria-expanded={open}
					// The panel exists only while open.
					aria-controls={open ? panelId : undefined}
					aria-label={label}
					aria-describedby={summaryId}
					className="row-span-2 row-start-1 flex min-w-0 flex-col items-start gap-g3 rounded text-left md:flex-1 md:flex-row md:items-center md:gap-g13"
				>
					<span className="font-medium text-body md:w-44 md:shrink-0">{label}</span>
					<span className="flex min-w-0 max-w-full items-center gap-g8">
						<ProviderMark provider={t.provider} />
						<span className="truncate font-mono text-body">{t.model}</span>
					</span>
				</button>
				<span id={summaryId} hidden>
					{`${t.model} · ${DESTINATION[t.provider]}`}
				</span>
				{/* Phones: the second line's end, after the model. Desktop: columns after the toggle. */}
				<span
					className={cn(
						'flex shrink-0 items-center gap-g8 text-muted-foreground md:self-auto',
						// With a chip there is no room beside the model on a phone: the chips take a third line.
						chip
							? 'col-start-1 row-start-3 mt-g5 justify-self-start md:mt-0'
							: 'col-start-2 row-start-2 self-end',
					)}
				>
					<span aria-hidden className={cn('md:hidden', chip && 'hidden')}>
						·
					</span>
					{chip && (
						<Tip content={chip.full}>
							<button
								type="button"
								onClick={(e) => e.stopPropagation()}
								className={cn(tipTrigger, 'rounded-full bg-warn/5 px-g8 py-g3 text-warn')}
							>
								<TriangleAlertIcon aria-hidden className="size-3" />
								{chip.short}
							</button>
						</Tip>
					)}
					<Tip content={PROVIDER_LABELS[t.provider]}>
						<button
							type="button"
							onClick={(e) => e.stopPropagation()}
							className={cn(tipTrigger, 'md:w-32', local ? 'text-ok' : 'text-muted-foreground')}
						>
							{local ? (
								<LaptopIcon aria-hidden className="size-3.5" />
							) : (
								<CloudIcon aria-hidden className="size-3.5" />
							)}
							{DESTINATION[t.provider]}
						</button>
					</Tip>
				</span>
				<ChevronDownIcon
					data-testid="chevron"
					aria-hidden
					className={cn(
						'col-start-3 row-start-1 size-4 shrink-0 text-muted-foreground transition-transform',
						chip ? 'row-span-3' : 'row-span-2',
						open && 'rotate-180',
					)}
				/>
			</div>
			{open && (
				<div
					id={panelId}
					className="grid grid-cols-1 gap-x-g21 gap-y-g8 px-g21 pt-g5 pb-g21 md:grid-cols-[7rem_minmax(0,1fr)] md:items-center md:gap-y-g13 md:pl-[12.25rem]"
				>
					<span className="font-medium text-body">Provider</span>
					<Segmented
						label="Provider"
						value={t.provider}
						options={PROVIDER_OPTIONS}
						onChange={(provider) => onChange({ provider })}
						className="grid grid-cols-2 md:inline-flex md:w-fit"
					/>
					<ModelCombobox
						id={`ai-${task}-model`}
						label="Model"
						value={t.model}
						models={list?.models ?? []}
						onChange={(model) => onChange({ model })}
					/>
					{capsFor(t.provider, t.model, listed).temperature && (
						<>
							<div className="flex items-center gap-g5">
								<Label htmlFor={`ai-${task}-temp`}>Temperature</Label>
								<InfoTip label="About temperature">
									Lower is more consistent. Only shown for models that accept it.
								</InfoTip>
							</div>
							<Input
								id={`ai-${task}-temp`}
								type="number"
								min={0}
								max={1}
								step={0.1}
								required
								className="h-11 w-24 md:h-9"
								value={t.temperature}
								onChange={(e) => onChange({ temperature: Number(e.target.value) })}
							/>
						</>
					)}
				</div>
			)}
		</div>
	);
}
