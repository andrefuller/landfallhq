import { useCallback, useEffect, useState } from 'react';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard, SettingRow } from '@/components/section-card';
import { Tip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { navigate } from '@/lib/navigate';
import { getSettings } from '@/lib/settings';
import { todayIn } from '../../../shared/dates';

type BackupStatus = {
	enabled: boolean;
	lastRunAt: number | null;
	lastOutcome: 'ok' | 'skipped' | 'error' | null;
	lastError: string | null;
	lastFile: string | null;
	lastFileAt: number | null;
};

const OFF = "Nightly backups are off: BACKUP_DIR isn't set.";

const BACKUP_ERRORS: Record<string, string> = {
	busy: 'A backup is already running.',
	not_configured: OFF,
};

/** Settings → Data: the newest backup, Back up now, and one ZIP of everything. */
export function DataSettings() {
	const [status, setStatus] = useState<BackupStatus | null>(null);
	const [timeZone, setTimeZone] = useState<string | null>(null);
	const [loadError, setLoadError] = useState(false);
	const [running, setRunning] = useState(false);
	const [exportError, setExportError] = useState('');
	const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

	const refresh = () => api.get<BackupStatus>('/api/data/backup').then(setStatus, () => {});

	const load = useCallback(() => {
		setLoadError(false);
		Promise.all([api.get<BackupStatus>('/api/data/backup'), getSettings()]).then(
			([s, settings]) => {
				setStatus(s);
				setTimeZone(settings.dol.timeZone);
			},
			() => setLoadError(true),
		);
	}, []);
	useEffect(load, [load]);

	if (!status || !timeZone)
		return loadError ? <LoadError what="backup status" onRetry={load} /> : <Loading />;

	async function backUp() {
		setRunning(true);
		setResult(null);
		try {
			const { file } = await api.send<{ file: string }>('POST', '/api/data/backup');
			setResult({ ok: true, text: `Backed up to ${file}` });
			await refresh();
		} catch (e) {
			const code = e instanceof ApiError ? e.code : 'unknown';
			setResult({ ok: false, text: BACKUP_ERRORS[code] ?? "Couldn't back up." });
		}
		setRunning(false);
	}

	const last = status.lastFile
		? `Last backup ${todayIn(timeZone, new Date(status.lastFileAt ?? 0))} · ${status.lastFile}`
		: 'No backup yet';
	const exportAll = async () => {
		setExportError('');
		const expired = await api.get<{ authenticated: boolean }>('/api/auth/status').then(
			(s) => !s.authenticated,
			// Any other failure: let the download try; the browser reports it.
			(e) => e instanceof ApiError && e.status === 401,
		);
		if (expired) {
			setExportError('Your session has expired. Log in again, then export.');
			return;
		}
		navigate('/api/data/export');
	};
	const button = (
		<Button
			type="button"
			variant="outline"
			className={`h-11 md:h-9 ${status.enabled ? '' : 'pointer-events-none'}`}
			disabled={!status.enabled || running}
			aria-describedby={status.enabled ? undefined : 'data-backup-hint'}
			onClick={() => void backUp()}
		>
			Back up now
		</Button>
	);

	return (
		<SectionCard title="Data">
			<div className="divide-y divide-border">
				<SettingRow label="Backups">
					<div className="grid gap-g5 py-g13 text-body">
						<p>{last}</p>
						{status.lastOutcome === 'error' && status.lastError && (
							<p role="alert" className="text-destructive">
								Last run failed: {status.lastError}
							</p>
						)}
						{result && (
							<p
								role={result.ok ? 'status' : 'alert'}
								className={result.ok ? 'text-muted-foreground' : 'text-destructive'}
							>
								{result.text}
							</p>
						)}
					</div>
				</SettingRow>
				<SettingRow label="Back up now">
					{status.enabled ? (
						button
					) : (
						<>
							<Tip content={OFF}>
								{/* biome-ignore lint/a11y/noNoninteractiveTabindex: a disabled button can't take focus, so the wrapper carries the tip */}
								<span tabIndex={0} className="inline-flex rounded-md">
									{button}
								</span>
							</Tip>
							<span id="data-backup-hint" className="sr-only">
								{OFF}
							</span>
						</>
					)}
				</SettingRow>
				<SettingRow label="Export">
					<div className="grid gap-g5 py-g13 text-body">
						<Button
							type="button"
							variant="outline"
							className="h-11 md:h-9"
							onClick={() => void exportAll()}
						>
							Export everything
						</Button>
						{exportError && (
							<p role="alert" className="text-destructive">
								{exportError}
							</p>
						)}
					</div>
				</SettingRow>
				<p className="p-g21 text-muted-foreground text-small">
					Backups stay on this Mac. Copy them somewhere else yourself.
				</p>
			</div>
		</SectionCard>
	);
}
