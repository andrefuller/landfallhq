import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import type { RunError } from '../../../shared/ai';
import type { VersionSummary } from '../../../shared/resume';
import { POLL_MS, same, withVersion } from './shared';

/** What GET /api/jobs/:id/cover and /answers have in common. */
type DocResponse<V> = {
	generating: boolean;
	error: RunError | null;
	noProfile: boolean;
	latest: V | null;
	versions: VersionSummary[];
};
type Busy = 'save' | 'approve' | 'draft' | 'fact' | 'restore' | null;

/**
 * The Cover letter and Answers tabs' shared state: reading the job's document (and polling while
 * a draft runs), the draft they edit, saving, approving, restoring and the versions panel. Their
 * edits stay local until they save or approve; the server is the gate on approval.
 */
export function useDocTab<
	V extends VersionSummary & { content: unknown },
	R extends DocResponse<V>,
	D,
>({
	url,
	what,
	toDraft,
	toContent,
	onShow,
	onEmpty,
	onDirty,
}: {
	/** /api/jobs/:id/cover or /answers. */
	url: string;
	/** "the cover letter", for "Couldn't load the cover letter." */
	what: string;
	/** The draft they edit, made from a version. */
	toDraft: (v: V) => D;
	/** The content a draft saves or approves. */
	toContent: (d: D) => unknown;
	/** Called with each version shown, to keep its review. */
	onShow?: (v: V) => void;
	/** The draft to show while there is no version yet (kept once shown). */
	onEmpty?: (r: R) => D;
	/** Told whenever the draft gains or loses unsaved edits, so closing can ask first. */
	onDirty?: (dirty: boolean) => void;
}) {
	const [data, setData] = useState<R | null>(null);
	const [view, setView] = useState<V | null>(null);
	const [draft, setDraft] = useState<D | null>(null);
	const [opened, setOpened] = useState<V | null>(null);
	const [showVersions, setShowVersions] = useState(false);
	const [busy, setBusy] = useState<Busy>(null);
	const [notice, setNotice] = useState('');
	const [problem, setProblem] = useState('');
	/** The last read failed; cleared by the next one that works (a poll, say). */
	const [loadFailed, setLoadFailed] = useState(false);
	const [startedAt, setStartedAt] = useState(() => Date.now());
	const viewId = useRef<number | null>(null);
	const alive = useRef(true);
	// The callbacks may be new each render; the reads below use the latest ones.
	const hooks = useRef({ toDraft, onShow, onEmpty, onDirty });
	hooks.current = { toDraft, onShow, onEmpty, onDirty };
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);

	const show = useCallback((v: V) => {
		viewId.current = v.id;
		setView(v);
		setDraft(hooks.current.toDraft(v));
		hooks.current.onShow?.(v);
	}, []);

	const load = useCallback(async () => {
		try {
			const r = await api.get<R>(url);
			if (!alive.current) return;
			setLoadFailed(false);
			setData(r);
			if (!r.latest) {
				const empty = hooks.current.onEmpty;
				if (empty) setDraft((d) => d ?? empty(r));
			} else if (r.latest.id !== viewId.current) {
				// A new version (a finished "Draft again") replaces an older one left open.
				if (viewId.current !== null) {
					setOpened(null);
					setShowVersions(false);
					setNotice(`v${r.latest.n} is ready`);
				}
				show(r.latest);
			} else {
				// The same version, freshly read (its stale state may have changed): their edits stay.
				setView(r.latest);
			}
		} catch {
			if (alive.current) setLoadFailed(true);
		}
	}, [url, show]);

	useEffect(() => {
		void load();
	}, [load]);

	const generating = !!data?.generating;
	useEffect(() => {
		if (!generating) return;
		const id = setInterval(() => void load(), POLL_MS);
		return () => clearInterval(id);
	}, [generating, load]);

	const working = generating || busy === 'draft';
	const dirty = !!draft && !!view && !same(toContent(draft), view.content);
	useEffect(() => hooks.current.onDirty?.(dirty), [dirty]);

	function landed(v: V, message: string) {
		show(v);
		setData((d) => d && { ...d, latest: v, versions: withVersion(d.versions, v) });
		setNotice(message);
		setShowVersions(false);
		setOpened(null);
	}

	function edit(fn: (d: D) => void) {
		setDraft((d) => {
			if (!d) return d;
			const next = structuredClone(d);
			fn(next);
			return next;
		});
	}

	/**
	 * Starts an AI draft with `body`; a draft already running is shown running. `onStart` runs
	 * once they have confirmed (with unsaved edits, a finished draft would replace them).
	 */
	async function startDraft(body: object, onStart?: () => void) {
		if (dirty && !window.confirm('Draft again? Your unsaved edits will be replaced.')) return;
		setBusy('draft');
		setProblem('');
		setNotice('');
		onStart?.();
		setStartedAt(Date.now());
		try {
			await api.send('POST', `${url}/draft`, body);
			setData((d) => d && { ...d, generating: true, error: null });
		} catch (err) {
			const code = err instanceof ApiError ? err.code : null;
			if (code === 'conflict') setData((d) => d && { ...d, generating: true });
			else if (code === 'no_profile') setData((d) => d && { ...d, noProfile: true });
			else setProblem("Couldn't start the draft. Try again.");
		}
		setBusy(null);
	}

	/** Saves their edits as a new version; that version, or null when it failed. */
	async function save(): Promise<V | null> {
		if (!view || !draft) return null;
		setBusy('save');
		setProblem('');
		let saved: V | null = null;
		try {
			saved = await api.send<V>('POST', `/api/versions/${view.id}/save`, {
				content: toContent(draft),
			});
			landed(saved, `Saved as v${saved.n}`);
		} catch {
			setProblem("Couldn't save your changes. Try again.");
		}
		setBusy(null);
		return saved;
	}

	/**
	 * Approves the draft. When the server's check blocks it (409 with its review), `onBlocked` gets
	 * that review and the content that was sent, and returns true once it has shown them.
	 */
	async function approve(onBlocked: (review: unknown, sent: unknown) => boolean) {
		if (!view || !draft) return;
		setBusy('approve');
		setProblem('');
		setNotice('');
		const sent = toContent(draft);
		try {
			const v = await api.send<V>('POST', `/api/versions/${view.id}/approve`, { content: sent });
			landed(v, `Approved v${v.n}`);
		} catch (err) {
			const review = err instanceof ApiError ? (err.body as { review?: unknown }).review : null;
			if (err instanceof ApiError && err.code === 'blocked' && review && onBlocked(review, sent))
				setProblem('Not approved. Resolve the issues marked below.');
			else setProblem("Couldn't approve. Try again.");
		}
		setBusy(null);
	}

	/** Adds `text` to their profile as a bullet; `cite` re-cites the part with the new fact. */
	async function itsTrue(text: string | undefined, cite: (d: D, factId: number) => void) {
		setBusy('fact');
		setProblem('');
		try {
			const fact = await api.send<{ id: number }>('POST', '/api/profile/facts', {
				draft: { kind: 'bullet', text },
			});
			edit((d) => cite(d, fact.id));
		} catch {
			setProblem("Couldn't add that to your profile. Try again.");
		}
		setBusy(null);
	}

	async function openVersion(id: number) {
		setProblem('');
		// The version being edited isn't opened read-only: Edit goes back to it.
		if (id === view?.id) {
			setOpened(null);
			setShowVersions(false);
			return;
		}
		try {
			setOpened(await api.get<V>(`/api/versions/${id}`));
		} catch {
			setProblem("Couldn't open that version.");
		}
	}

	async function restore(id: number) {
		setBusy('restore');
		setProblem('');
		try {
			const v = await api.send<V>('POST', `/api/versions/${id}/restore`, {});
			landed(v, `Restored as v${v.n}`);
		} catch {
			setProblem("Couldn't restore that version. Try again.");
		}
		setBusy(null);
	}

	/** Throws their unsaved edits away: the version shown, as saved. */
	function discard() {
		if (view) show(view);
	}

	/** A PDF was made or uploaded: the shown version gains it; their unsaved edits stay. */
	function pdfLanded(v: V) {
		if (v.id === viewId.current) setView(v);
		setData((d) => d && { ...d, versions: withVersion(d.versions, v) });
	}

	return {
		reload: load,
		data,
		setData,
		view,
		draft,
		setDraft,
		edit,
		opened,
		setOpened,
		showVersions,
		setShowVersions,
		busy,
		setBusy,
		notice,
		setNotice,
		problem,
		setProblem,
		loadError: loadFailed ? `Couldn't load ${what}.` : '',
		startedAt,
		working,
		dirty,
		versions: data?.versions ?? [],
		landed,
		startDraft,
		save,
		discard,
		approve,
		itsTrue,
		openVersion,
		restore,
		pdfLanded,
	};
}
