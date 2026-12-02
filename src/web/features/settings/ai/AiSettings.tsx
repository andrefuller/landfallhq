import { cn } from 'cn';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LoadError, Loading } from '@/components/load-error';
import { api } from '@/lib/api';
import { getSettings } from '@/lib/settings';
import type { AiProvider, AiTask, AiTaskSetting, AiUsage, ModelList } from '../../../../shared/ai';
import { capsFor } from '../../../../shared/ai-caps';
import { AI_TASK_LABELS, AI_TASKS, badTaskField, KEY_SECRET } from '../../../../shared/ai-values';
import type { Settings } from '../../../../shared/api';
import { AiUsage as UsageCard } from './AiUsage';
import { ProviderKeys } from './ProviderKeys';
import { dirtyTasks, TaskModels } from './TaskModels';

type Ai = Settings['ai'];
type SecretStatus = { name: string; set: boolean; readable: boolean };

/** The first task the server would reject, with a message naming it; null when all are valid. */
function invalidTask(ai: Ai): { task: AiTask; message: string } | null {
	for (const task of AI_TASKS) {
		const field = badTaskField(ai.tasks[task]);
		if (field === null) continue;
		const label = AI_TASK_LABELS[task];
		const why =
			field === 'temperature'
				? 'temperature must be between 0 and 1.'
				: field === 'model' && ai.tasks[task].model.trim()
					? 'the model name is too long.'
					: field === 'model'
						? 'enter a model.'
						: 'choose a provider.';
		return { task, message: `${label}: ${why}` };
	}
	return null;
}

/**
 * What Save sends: model ids trimmed, and a temperature the model doesn't take clamped to 0–1, so
 * a value left over from another model never blocks Save. The server ignores it for that model.
 */
function toSave(ai: Ai, models: Partial<Record<AiProvider, ModelList>>): Ai {
	const tasks = { ...ai.tasks };
	for (const task of AI_TASKS) {
		const t = tasks[task];
		const model = t.model.trim();
		const listed = models[t.provider]?.models.find((m) => m.id === model);
		const temperature = capsFor(t.provider, model, listed).temperature
			? t.temperature
			: Math.min(1, Math.max(0, Number.isFinite(t.temperature) ? t.temperature : 0));
		tasks[task] = { ...t, model, temperature };
	}
	return { ...ai, tasks };
}

/**
 * Provider keys (stored encrypted, never shown), per-task provider and model, and this month's
 * token totals. Each task says where its data goes.
 */
export function AiSettings({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
	const [ai, setAi] = useState<Ai | null>(null);
	// The last saved object. `ai` holds the edits on top of it.
	const [saved, setSaved] = useState<Ai | null>(null);
	const [secrets, setSecrets] = useState<SecretStatus[] | null>(null);
	// A failed first load keeps `secrets` null: the rows show nothing, never a false "Not set". A
	// failed reload keeps the last list, with what this page just saved or removed applied to it.
	const [keysLoadError, setKeysLoadError] = useState(false);
	const [models, setModels] = useState<Partial<Record<AiProvider, ModelList>>>({});
	const requested = useRef(new Set<AiProvider>());
	const [usage, setUsage] = useState<AiUsage | null>(null);
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	// One request at a time: a key, the Ollama address or the task save. Their buttons disable
	// meanwhile. The ref holds it at once, so a second click in the same tick can't slip past.
	const [busy, setBusyState] = useState(false);
	const busyRef = useRef(false);
	const setBusy = (b: boolean) => {
		busyRef.current = b;
		setBusyState(b);
	};
	const [refreshing, setRefreshing] = useState(false);
	const [open, setOpen] = useState<AiTask | null>(null);
	const [loadError, setLoadError] = useState(false);
	// Key and Ollama errors show by the keys card; task-save errors in the Models footer.
	const [keysError, setKeysError] = useState('');
	const [saveError, setSaveError] = useState('');

	const loadKeys = useCallback(async () => {
		try {
			setSecrets((await api.get<{ secrets: SecretStatus[] }>('/api/settings/secrets')).secrets);
			setKeysLoadError(false);
		} catch {
			setKeysLoadError(true);
		}
	}, []);
	/** What a save or remove that worked did, so a failed reload still shows it. */
	const markKey = (p: AiProvider, set: boolean) => {
		const name = KEY_SECRET[p];
		if (name)
			setSecrets(
				(list) => list && [...list.filter((x) => x.name !== name), { name, set, readable: true }],
			);
	};

	const loadModels = useCallback(async (provider: AiProvider, refresh = false) => {
		requested.current.add(provider);
		try {
			const list = await api.get<ModelList>(
				`/api/ai/models?provider=${provider}${refresh ? '&refresh=1' : ''}`,
			);
			setModels((m) => ({ ...m, [provider]: list }));
		} catch {
			// A failed request keeps the list already shown.
			setModels((m) =>
				m[provider]
					? m
					: { ...m, [provider]: { provider, models: [], fetchedAt: null, error: 'unavailable' } },
			);
		}
	}, []);

	const loadSettings = useCallback(() => {
		setLoadError(false);
		getSettings().then(
			(s) => {
				setAi(s.ai);
				setSaved(s.ai);
			},
			() => setLoadError(true),
		);
	}, []);
	useEffect(() => {
		loadSettings();
		api.get<AiUsage>('/api/ai/usage').then(setUsage, () => {});
		void loadKeys();
	}, [loadSettings, loadKeys]);

	// Each provider a task uses gets its model list once; "Refresh model lists" re-fetches them.
	useEffect(() => {
		if (!ai) return;
		for (const t of Object.values(ai.tasks))
			if (!requested.current.has(t.provider)) void loadModels(t.provider);
	}, [ai, loadModels]);

	const dirty = ai && saved ? dirtyTasks(saved, ai).length : 0;
	// A save in flight finishes even if you leave, so leaving then doesn't ask.
	const unsaved = dirty > 0 && state !== 'saving';
	useEffect(() => {
		onDirtyChange?.(unsaved);
	}, [unsaved, onDirtyChange]);
	useEffect(() => {
		if (dirty === 0) return;
		const warn = (e: BeforeUnloadEvent) => {
			e.preventDefault();
			// Older browsers only prompt when returnValue is set.
			e.returnValue = '';
		};
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	}, [dirty]);

	if (!ai) return loadError ? <LoadError what="AI settings" onRetry={loadSettings} /> : <Loading />;

	const changeTask = (task: AiTask, patch: Partial<AiTaskSetting>) => {
		setAi((a) => a && { ...a, tasks: { ...a.tasks, [task]: { ...a.tasks[task], ...patch } } });
		setState('idle');
	};

	const discard = () => {
		if (busyRef.current) return;
		setAi((a) => a && saved && { ...a, tasks: saved.tasks });
		setSaveError('');
	};

	const refresh = () => {
		setRefreshing(true);
		const providers = new Set(Object.values(ai.tasks).map((t) => t.provider));
		void Promise.all([...providers].map((p) => loadModels(p, true))).finally(() =>
			setRefreshing(false),
		);
	};

	// null while the keys load or if they failed to: the row then shows no status.
	const isSet = (p: AiProvider) =>
		secrets ? secrets.some((s) => s.name === KEY_SECRET[p] && s.set) : null;

	async function saveKey(p: AiProvider, value: string): Promise<boolean> {
		if (busyRef.current) return false;
		setBusy(true);
		setKeysError('');
		let ok = false;
		try {
			await api.send('PUT', `/api/settings/secrets/${KEY_SECRET[p]}`, { value });
			ok = true;
			markKey(p, true);
			void loadModels(p);
		} catch {
			setKeysError("Couldn't save the key.");
		}
		await loadKeys();
		setBusy(false);
		return ok;
	}

	async function saveOllama(ollamaBaseUrl: string): Promise<boolean> {
		if (!saved || busyRef.current) return false;
		setBusy(true);
		setKeysError('');
		try {
			// The last saved object with only the URL changed: unsaved task edits stay unsaved.
			await api.send('PUT', '/api/settings', { ai: { ...saved, ollamaBaseUrl } });
		} catch {
			setKeysError("Couldn't save the Ollama address.");
			return false;
		} finally {
			setBusy(false);
		}
		setSaved((s) => s && { ...s, ollamaBaseUrl });
		setAi((a) => a && { ...a, ollamaBaseUrl });
		void loadModels('ollama', true);
		return true;
	}

	async function removeKey(p: AiProvider) {
		if (busyRef.current) return;
		setBusy(true);
		setKeysError('');
		try {
			await api.send('DELETE', `/api/settings/secrets/${KEY_SECRET[p]}`);
			markKey(p, false);
			void loadModels(p);
		} catch {
			setKeysError("Couldn't remove the key.");
		}
		await loadKeys();
		setBusy(false);
	}

	async function save(e: React.FormEvent) {
		e.preventDefault();
		if (!ai || busyRef.current) return;
		const sent = toSave(ai, models);
		// Closed rows don't render their inputs, so the browser can't check them: check every task here.
		const bad = invalidTask(sent);
		if (bad) {
			setOpen(bad.task);
			setSaveError(bad.message);
			return;
		}
		setSaveError('');
		setState('saving');
		setBusy(true);
		try {
			// The whole object: a partial `ai` would reset the other tasks to their defaults.
			await api.send('PUT', '/api/settings', { ai: sent });
			setSaved(sent);
			// Show what was saved (trimmed ids), unless more edits came in meanwhile.
			setAi((a) => (a === ai ? sent : a));
			setState('saved');
		} catch {
			setSaveError("Couldn't save AI settings.");
			setState('idle');
		} finally {
			setBusy(false);
		}
	}

	return (
		// While dirty on phones the Models footer floats over the page end: leave room for it.
		<section aria-labelledby="set-ai" className={cn('grid gap-g13', dirty > 0 && 'max-md:pb-20')}>
			<h2 id="set-ai" className="text-sub font-semibold">
				AI
			</h2>
			<ProviderKeys
				ollamaBaseUrl={ai.ollamaBaseUrl}
				isSet={isSet}
				busy={busy}
				onSaveKey={saveKey}
				onRemoveKey={(p) => void removeKey(p)}
				onSaveOllama={saveOllama}
			/>
			{keysError && (
				<p role="alert" className="text-body text-destructive">
					{keysError}
				</p>
			)}
			{keysLoadError && <LoadError what="your keys" onRetry={() => void loadKeys()} />}
			<TaskModels
				ai={ai}
				models={models}
				dirty={dirty}
				state={state}
				busy={busy}
				refreshing={refreshing}
				open={open}
				onOpenChange={setOpen}
				error={saveError}
				onChangeTask={changeTask}
				onRefresh={refresh}
				onDiscard={discard}
				onSave={save}
			/>
			{usage && <UsageCard usage={usage} />}
		</section>
	);
}
