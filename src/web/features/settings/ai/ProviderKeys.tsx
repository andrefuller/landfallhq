import { PencilIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import type { AiProvider } from '../../../../shared/ai';
import { AI_PROVIDERS, KEY_SECRET, PROVIDER_NAMES } from '../../../../shared/ai-values';
import { ActionMenu } from '../../../components/action-menu';
import { SectionCard, SettingRow } from '../../../components/section-card';
import { InfoTip } from '../../../components/tip';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { useCanHover } from '../../../lib/use-can-hover';
import { ProviderMark } from './ProviderMark';

const PLACEHOLDER: Partial<Record<AiProvider, string>> = {
	anthropic: 'sk-ant-…',
	openai: 'sk-…',
	openrouter: 'sk-or-…',
};

function RowLabel({ provider }: { provider: AiProvider }) {
	return (
		<span className="flex w-28 items-center gap-g8 font-medium">
			<ProviderMark provider={provider} />
			{PROVIDER_NAMES[provider]}
		</span>
	);
}

function KeyRow({
	provider,
	isSet,
	busy,
	onSave,
	onRemove,
}: {
	provider: AiProvider;
	isSet: boolean | null;
	busy: boolean;
	onSave: (value: string) => Promise<boolean>;
	onRemove: () => void;
}) {
	const canHover = useCanHover();
	const name = PROVIDER_NAMES[provider];
	const [editing, setEditing] = useState(false);
	const [value, setValue] = useState('');
	const open = () => setEditing(true);
	const close = () => {
		setEditing(false);
		setValue('');
	};
	const id = `ai-key-${provider}`;

	const save = () =>
		void onSave(value).then((ok) => {
			if (ok) close();
		});

	if (editing)
		return (
			<form
				className="flex flex-wrap items-center gap-g8 px-g21 py-g8"
				onSubmit={(e) => {
					e.preventDefault();
					if (value && !busy) save();
				}}
				onKeyDown={(e) => {
					if (e.key === 'Escape') {
						e.preventDefault();
						close();
					}
				}}
			>
				<RowLabel provider={provider} />
				<label htmlFor={id} className="sr-only">
					{name} API key
				</label>
				<Input
					id={id}
					type="password"
					autoComplete="off"
					autoFocus
					className="h-11 min-w-0 flex-1 md:h-9"
					placeholder={isSet ? 'Enter a new key to replace it' : PLACEHOLDER[provider]}
					value={value}
					onChange={(e) => setValue(e.target.value)}
				/>
				<Button
					type="submit"
					className="h-11 md:h-9"
					aria-label={`Save ${name} key`}
					disabled={!value || busy}
				>
					Save key
				</Button>
				<Button type="button" variant="ghost" className="h-11 md:h-9" onClick={close}>
					Cancel
				</Button>
			</form>
		);

	const menu = (withReplace: boolean) => (
		<ActionMenu
			label={`Actions for ${name} key`}
			title={`${name} key`}
			groups={[
				{
					items: [
						...(withReplace ? [{ label: 'Replace', icon: RefreshCwIcon, onSelect: open }] : []),
						{
							label: 'Remove',
							icon: Trash2Icon,
							destructive: true,
							disabled: busy,
							onSelect: onRemove,
						},
					],
				},
			]}
		/>
	);

	return (
		<SettingRow
			label={<RowLabel provider={provider} />}
			actions={
				isSet === null ? null : !isSet ? (
					<Button
						type="button"
						variant="ghost"
						className="h-11 md:h-9"
						aria-label={`Add key for ${name}`}
						onClick={open}
					>
						Add key
					</Button>
				) : canHover ? (
					<>
						<Button
							type="button"
							variant="ghost"
							className="h-11 md:h-9"
							aria-label={`Replace key for ${name}`}
							onClick={open}
						>
							Replace
						</Button>
						{menu(false)}
					</>
				) : (
					menu(true)
				)
			}
		>
			{isSet !== null && (
				<span className="flex items-center gap-g8 text-body">
					<span
						aria-hidden
						className={`size-2 rounded-full ${isSet ? 'bg-ok' : 'bg-muted-foreground/40'}`}
					/>
					<span className={isSet ? 'text-ok' : 'text-muted-foreground'}>
						{isSet ? 'Connected' : 'Not set'}
					</span>
				</span>
			)}
		</SettingRow>
	);
}

function OllamaRow({
	url,
	busy,
	onSave,
}: {
	url: string;
	busy: boolean;
	onSave: (url: string) => Promise<boolean>;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(url);
	const close = () => setEditing(false);

	if (editing)
		return (
			<form
				className="flex flex-wrap items-center gap-g8 px-g21 py-g8"
				onSubmit={(e) => {
					e.preventDefault();
					void onSave(draft).then((ok) => {
						if (ok) close();
					});
				}}
			>
				<RowLabel provider="ollama" />
				<label htmlFor="ai-ollama-url" className="sr-only">
					Ollama base URL
				</label>
				<Input
					id="ai-ollama-url"
					type="url"
					required
					autoFocus
					className="h-11 min-w-0 flex-1 font-mono md:h-9"
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
				/>
				<Button type="submit" className="h-11 md:h-9" disabled={busy}>
					Save
				</Button>
				<Button type="button" variant="ghost" className="h-11 md:h-9" onClick={close}>
					Cancel
				</Button>
			</form>
		);

	return (
		<SettingRow
			label={<RowLabel provider="ollama" />}
			actions={
				<Button
					type="button"
					variant="ghost"
					className="h-11 md:h-9"
					aria-label="Edit Ollama address"
					onClick={() => {
						setDraft(url);
						setEditing(true);
					}}
				>
					<PencilIcon aria-hidden />
					Edit
				</Button>
			}
		>
			<span className="flex items-center gap-g5 text-body">
				<span className="truncate font-mono">{url}</span>
				<InfoTip label="About the Ollama address">
					Runs on this machine. Needs no key, only the address of your Ollama server.
				</InfoTip>
			</span>
		</SettingRow>
	);
}

export function ProviderKeys({
	ollamaBaseUrl,
	isSet,
	busy,
	onSaveKey,
	onRemoveKey,
	onSaveOllama,
}: {
	ollamaBaseUrl: string;
	isSet: (p: AiProvider) => boolean | null;
	busy: boolean;
	onSaveKey: (p: AiProvider, value: string) => Promise<boolean>;
	onRemoveKey: (p: AiProvider) => void;
	onSaveOllama: (url: string) => Promise<boolean>;
}) {
	return (
		<SectionCard
			title="Provider keys"
			headingLevel={3}
			info="Keys are stored encrypted and never shown again after you save them."
		>
			{AI_PROVIDERS.map((p) =>
				KEY_SECRET[p] ? (
					<KeyRow
						key={p}
						provider={p}
						isSet={isSet(p)}
						busy={busy}
						onSave={(v) => onSaveKey(p, v)}
						onRemove={() => onRemoveKey(p)}
					/>
				) : (
					<OllamaRow key={p} url={ollamaBaseUrl} busy={busy} onSave={onSaveOllama} />
				),
			)}
		</SectionCard>
	);
}
