import { useCallback, useEffect, useState } from 'react';
import { Field, selectCls } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import { getSettings } from '@/lib/settings';
import type { Settings } from '../../../shared/api';

type Dol = Settings['dol'];
type IdKind = Dol['idKind'];

const ZONES = Intl.supportedValuesOf('timeZone');

/** The WS5 prints the ID only as exactly this many digits (src/server/dol/ws5.ts). */
const ID = {
	nys_id: { secret: 'dol_nys_id', label: 'NYS ID number', digits: 9 },
	ssn_last4: { secret: 'dol_ssn_last4', label: 'SSN last 4', digits: 4 },
} as const;

type SecretStatus = { name: string; set: boolean; readable: boolean };

/**
 * DOL week settings and the identity printed on the WS5. The NYS ID or SSN digits are stored
 * encrypted through the secrets API and never sent back: the field only says Saved or Not set.
 */
export function DolSettings() {
	const [dol, setDol] = useState<Dol | null>(null);
	const [toggling, setToggling] = useState(false);
	const [secrets, setSecrets] = useState<SecretStatus[]>([]);
	const [idValue, setIdValue] = useState('');
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [error, setError] = useState('');
	const [loadFailed, setLoadFailed] = useState(false);
	const nav = useDol();

	const loadSecrets = useCallback(async () => {
		try {
			setSecrets((await api.get<{ secrets: SecretStatus[] }>('/api/settings/secrets')).secrets);
		} catch {
			setSecrets([]);
		}
	}, []);

	const loadSettings = useCallback(() => {
		setLoadFailed(false);
		getSettings().then(
			(s) => {
				setDol(s.dol);
			},
			() => setLoadFailed(true),
		);
	}, []);

	useEffect(() => {
		loadSettings();
		void loadSecrets();
	}, [loadSettings, loadSecrets]);

	if (!dol)
		return loadFailed ? <LoadError what="DOL settings" onRetry={loadSettings} /> : <Loading />;

	const id = dol.idKind === 'none' ? null : ID[dol.idKind];
	const stored = id ? secrets.find((s) => s.name === id.secret) : undefined;
	const change = (patch: Partial<Dol>) => {
		setDol({ ...dol, ...patch });
		setState('idle');
	};

	async function save(e: React.FormEvent) {
		e.preventDefault();
		if (!dol) return;
		const digits = idValue.replace(/[\s-]/g, '');
		if (id && digits && !new RegExp(`^\\d{${id.digits}}$`).test(digits)) {
			setError(`Enter exactly ${id.digits} digits.`);
			return;
		}
		setError('');
		setState('saving');
		try {
			await api.send('PUT', '/api/settings', { dol });
			if (id && digits) {
				await api.send('PUT', `/api/settings/secrets/${id.secret}`, { value: digits });
				setIdValue('');
			}
			await loadSecrets();
			setState('saved');
		} catch {
			setError("Couldn't save DOL settings.");
			setState('idle');
		}
	}

	// Saves at once, and only the switch: edits still sitting in the form are neither saved nor lost.
	async function toggle(on: boolean) {
		if (toggling) return;
		setError('');
		setToggling(true);
		try {
			// The server keeps the other saved fields.
			await api.send('PUT', '/api/settings', { dol: { enabled: on } });
			setDol((d) => (d ? { ...d, enabled: on } : d));
			nav.setEnabled(on);
		} catch {
			setError("Couldn't change DOL tracking.");
		} finally {
			setToggling(false);
		}
	}

	async function removeId() {
		if (!id) return;
		setError('');
		try {
			await api.send('DELETE', `/api/settings/secrets/${id.secret}`);
		} catch {
			setError("Couldn't remove the saved ID.");
		}
		await loadSecrets();
	}

	return (
		<SectionCard title="DOL">
			<div className="grid gap-g13 p-g21">
				<div>
					<label className="flex min-h-11 items-center justify-between gap-g13 text-body">
						Track NY DOL work search
						<input
							type="checkbox"
							role="switch"
							aria-label="Track NY DOL work search"
							aria-checked={dol.enabled}
							checked={dol.enabled}
							disabled={toggling}
							aria-describedby="dol-switch-help"
							onChange={(e) => void toggle(e.target.checked)}
							className="size-6 shrink-0 accent-primary"
						/>
					</label>
					<p id="dol-switch-help" className="text-small text-muted-foreground">
						For New York unemployment claims: log the three work search activities a week and fill
						the WS 5.
					</p>
				</div>
				<form onSubmit={save} className="grid gap-g13 sm:grid-cols-2">
					{dol.enabled && (
						<Field
							label="Activities required per week"
							id="dol-required"
							type="number"
							min={1}
							max={10}
							required
							value={dol.required}
							onChange={(e) => change({ required: Number(e.target.value) })}
						/>
					)}
					<div className="grid gap-g8 sm:col-span-2">
						<Label htmlFor="dol-tz">Time zone</Label>
						<select
							id="dol-tz"
							className={selectCls}
							value={dol.timeZone}
							onChange={(e) => change({ timeZone: e.target.value })}
						>
							{(ZONES.includes(dol.timeZone) ? ZONES : [dol.timeZone, ...ZONES]).map((z) => (
								<option key={z} value={z}>
									{z}
								</option>
							))}
						</select>
					</div>
					{dol.enabled && (
						<>
							<Field
								label="Laid off on"
								id="dol-laid-off"
								type="date"
								value={dol.laidOffOn ?? ''}
								onChange={(e) => change({ laidOffOn: e.target.value || null })}
							/>
							<div className="grid gap-g8">
								<Label htmlFor="dol-id-kind">ID on the form</Label>
								<select
									id="dol-id-kind"
									className={selectCls}
									value={dol.idKind}
									onChange={(e) => {
										change({ idKind: e.target.value as IdKind });
										setIdValue('');
										setError('');
									}}
								>
									<option value="none">None (leave blank)</option>
									<option value="nys_id">NYS ID number</option>
									<option value="ssn_last4">Last 4 of SSN</option>
								</select>
							</div>
							{id && (
								<div className="grid gap-g8">
									<div className="flex items-center justify-between gap-g8">
										<Label htmlFor="dol-id">{id.label}</Label>
										<span className="text-small text-muted-foreground">
											{stored?.set
												? stored.readable
													? 'Saved'
													: 'Saved, but unreadable'
												: 'Not set'}
										</span>
									</div>
									<div className="flex gap-g8">
										<Input
											id="dol-id"
											type="password"
											inputMode="numeric"
											autoComplete="off"
											className="h-11 md:h-9"
											placeholder={
												stored?.set ? 'Enter a new value to replace it' : `${id.digits} digits`
											}
											value={idValue}
											onChange={(e) => {
												setIdValue(e.target.value);
												setState('idle');
											}}
										/>
										{stored?.set && (
											<Button
												type="button"
												variant="ghost"
												className="h-11 md:h-9"
												onClick={() => void removeId()}
											>
												Remove
											</Button>
										)}
									</div>
								</div>
							)}
						</>
					)}
					{dol.enabled && (
						<p className="text-small text-muted-foreground sm:col-span-2">
							The WS5 prints your name from Profile → Contact details, and the ID from here. The ID
							is stored encrypted and is never shown again after you save it.
						</p>
					)}
					<p className="text-small text-muted-foreground sm:col-span-2">
						The time zone applies to the whole app. Weeks run Monday to Sunday, as NY DOL weeks do.
					</p>
					{error && (
						<p role="alert" className="text-body text-destructive sm:col-span-2">
							{error}
						</p>
					)}
					<div className="flex items-center gap-g13 sm:col-span-2">
						<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
							Save DOL settings
						</Button>
						{state === 'saved' && (
							<span role="status" className="text-body text-muted-foreground">
								DOL settings saved.
							</span>
						)}
					</div>
				</form>
			</div>
		</SectionCard>
	);
}
