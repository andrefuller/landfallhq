import { LoaderCircleIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { MailProgressResponse } from '../../../shared/mail';

export const POLL_MS = 2_000;

/**
 * The mail run's progress (Global Constraints, "Progress"): read once on mount, then every 2 s only
 * while a run is going. Stops when it finishes (calling `onDone`) or the component unmounts. A
 * failed read during a run is tried again at the next tick; a hidden tab doesn't poll, and the
 * tab reads it again whenever it is shown, so a run that started meanwhile shows too. `refresh()` reads it again, e.g. right after Run now.
 */
export function useMailProgress(onDone?: () => void) {
	const [progress, setProgress] = useState<MailProgressResponse | null>(null);
	const done = useRef(onDone);
	done.current = onDone;
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const alive = useRef(true);
	const wasRunning = useRef(false);
	// Only the latest read schedules the next one, so a refresh never starts a second poll loop.
	const gen = useRef(0);

	const refresh = useCallback(async () => {
		clearTimeout(timer.current);
		const mine = ++gen.current;
		const next = () => {
			// Hidden: no timer; the visibility listener reads again when the tab is shown.
			if (!document.hidden) timer.current = setTimeout(() => void refresh(), POLL_MS);
		};
		let p: MailProgressResponse;
		try {
			p = await api.get<MailProgressResponse>('/api/mail/progress');
		} catch {
			// One failed read mid-run doesn't end the polling.
			if (alive.current && mine === gen.current && wasRunning.current) next();
			return;
		}
		if (!alive.current || mine !== gen.current) return;
		setProgress(p);
		if (p.running) next();
		else if (wasRunning.current) done.current?.();
		wasRunning.current = p.running;
	}, []);

	useEffect(() => {
		alive.current = true;
		void refresh();
		const onVisible = () => {
			// Shown again: read now, so a run that started meanwhile shows too.
			if (document.hidden) clearTimeout(timer.current);
			else void refresh();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			alive.current = false;
			clearTimeout(timer.current);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, [refresh]);

	return { progress, refresh };
}

/** `Checking mail: 3 of 12 · 7 skipped` while a mail check runs; nothing otherwise. */
export function MailProgressLine({ progress }: { progress: MailProgressResponse | null }) {
	if (!progress?.running || progress.kind !== 'check') return null;
	return (
		<div
			role="status"
			className="flex items-center gap-g8 border-border border-b bg-primary/5 px-g21 py-g8 text-muted-foreground text-body"
		>
			<LoaderCircleIcon className="size-4 shrink-0 animate-spin text-primary" aria-hidden />
			<span>
				{`Checking mail: ${progress.done} of ${progress.total} · ${progress.skipped} skipped`}
			</span>
		</div>
	);
}
