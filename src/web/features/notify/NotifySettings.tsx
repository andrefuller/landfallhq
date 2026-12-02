import { useCallback, useEffect, useState } from 'react';
import { selectCls } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard, SettingRow } from '@/components/section-card';
import { Tip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import { getSettings } from '@/lib/settings';
import type { Settings } from '../../../shared/api';
import { LEAD_MINUTE_OPTIONS } from './lead-options';

type Notify = Settings['notify'];
type SecretStatus = { name: string; set: boolean; readable: boolean };

// Listed Monday first whatever the DOL week's start day setting; values match Date.getDay (Sunday = 0).
const WEEKDAYS = [
	{ value: 1, label: 'Monday' },
	{ value: 2, label: 'Tuesday' },
	{ value: 3, label: 'Wednesday' },
	{ value: 4, label: 'Thursday' },
	{ value: 5, label: 'Friday' },
	{ value: 6, label: 'Saturday' },
	{ value: 0, label: 'Sunday' },
];

const NOT_READY = 'Add a topic and token first';
const SECRETS_FAILED = "Couldn't load your notification settings.";

const TEST_ERRORS: Record<string, string> = {
	unreachable: "Couldn't reach ntfy. Is the notify profile running?",
	rejected: 'ntfy refused the token.',
	not_configured: NOT_READY,
};

function Switch({
	label,
	checked,
	onChange,
}: {
	label: string;
	checked: boolean;
	onChange: (on: boolean) => void;
}) {
	return (
		// The label is the hit area: 44px below md.
		<label className="-m-2 inline-flex min-h-11 min-w-11 items-center justify-center md:m-0 md:min-h-0 md:min-w-0">
			<input
				type="checkbox"
				role="switch"
				aria-label={label}
				aria-checked={checked}
				checked={checked}
				onChange={(e) => onChange(e.target.checked)}
				className="size-6 accent-primary"
			/>
		</label>
	);
}

/** Settings → Notifications: ntfy topic and token, what to push, and when. The token is never shown. */
export function NotifySettings() {
	const dol = useDol().enabled;
	const [notify, setNotify] = useState<Notify | null>(null);
	const [savedTopic, setSavedTopic] = useState('');
	// null while the secrets load (or if they failed to): no status shows, never a false "Not set".
	const [tokenSet, setTokenSet] = useState<boolean | null>(null);
	const [secretsFailed, setSecretsFailed] = useState(false);
	const [token, setToken] = useState('');
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [testing, setTesting] = useState(false);
	const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
	const [error, setError] = useState('');
	const [loadFailed, setLoadFailed] = useState(false);

	const loadSecrets = useCallback(async () => {
		try {
			const { secrets } = await api.get<{ secrets: SecretStatus[] }>('/api/settings/secrets');
			setTokenSet(secrets.some((s) => s.name === 'ntfy_token' && s.set));
			setSecretsFailed(false);
		} catch {
			setTokenSet(null);
			setSecretsFailed(true);
		}
	}, []);

	const loadSettings = useCallback(() => {
		setLoadFailed(false);
		getSettings().then(
			(s) => {
				setNotify(s.notify);
				setSavedTopic(s.notify.topic);
			},
			() => setLoadFailed(true),
		);
	}, []);

	useEffect(() => {
		loadSettings();
		void loadSecrets();
	}, [loadSettings, loadSecrets]);

	if (!notify)
		return loadFailed ? (
			<LoadError what="notification settings" onRetry={loadSettings} />
		) : (
			<Loading />
		);

	const change = (patch: Partial<Notify>) => {
		setNotify({ ...notify, ...patch });
		setState('idle');
	};
	const field = 'h-11 md:h-9';
	const ready = savedTopic !== '' && tokenSet === true && !secretsFailed;
	// Why Send test is off, by the id of text on the page; none while the secrets load.
	const hintId = ready
		? undefined
		: secretsFailed
			? 'notify-secrets-error'
			: tokenSet === null
				? undefined
				: 'notify-test-hint';

	async function save(e: React.FormEvent) {
		e.preventDefault();
		if (!notify) return;
		setError('');
		setState('saving');
		try {
			// The whole object: a partial `notify` would reset the other fields to their defaults.
			await api.send('PUT', '/api/settings', { notify });
			setSavedTopic(notify.topic);
			if (token) {
				await api.send('PUT', '/api/settings/secrets/ntfy_token', { value: token });
				setToken('');
			}
			await loadSecrets();
			setState('saved');
		} catch {
			setError("Couldn't save notification settings.");
			setState('idle');
		}
	}

	async function removeToken() {
		setError('');
		try {
			await api.send('DELETE', '/api/settings/secrets/ntfy_token');
		} catch {
			setError("Couldn't remove the token.");
		}
		await loadSecrets();
	}

	async function sendTest() {
		setTesting(true);
		setTest(null);
		try {
			await api.send('POST', '/api/notify/test');
			setTest({ ok: true, text: 'Sent. Check your phone.' });
		} catch (e) {
			const code = e instanceof ApiError ? e.code : 'unknown';
			setTest({ ok: false, text: TEST_ERRORS[code] ?? "Couldn't send the test." });
		} finally {
			setTesting(false);
		}
	}

	const sendButton = (
		<Button
			type="button"
			variant="outline"
			className={`${field} ${ready ? '' : 'pointer-events-none'}`}
			disabled={!ready || testing || secretsFailed}
			aria-describedby={hintId}
			onClick={() => void sendTest()}
		>
			Send test
		</Button>
	);

	return (
		<SectionCard title="Notifications">
			<form onSubmit={save} className="divide-y divide-border">
				<SettingRow label="Topic">
					<Input
						id="notify-topic"
						aria-label="Topic"
						className={field}
						maxLength={64}
						pattern="[A-Za-z0-9_\-]*"
						autoComplete="off"
						value={notify.topic}
						onChange={(e) => change({ topic: e.target.value })}
					/>
				</SettingRow>
				<SettingRow
					label={
						<span className="flex flex-col">
							<label htmlFor="notify-token">Access token</label>
							{secretsFailed ? (
								<span className="flex flex-wrap items-center gap-x-g8">
									<span
										id="notify-secrets-error"
										role="alert"
										className="text-destructive text-small"
									>
										{SECRETS_FAILED}
									</span>
									<Button
										type="button"
										variant="link"
										className="h-auto min-h-11 px-g8 py-0 text-small md:min-h-0 md:px-0"
										onClick={() => void loadSecrets()}
									>
										Try again
									</Button>
								</span>
							) : (
								tokenSet !== null && (
									<span className="text-muted-foreground text-small">
										{tokenSet ? 'Set' : 'Not set'}
									</span>
								)
							)}
						</span>
					}
					actions={
						(tokenSet || secretsFailed) && (
							<Button
								type="button"
								variant="ghost"
								className={field}
								disabled={secretsFailed}
								onClick={() => void removeToken()}
							>
								Remove token
							</Button>
						)
					}
				>
					<Input
						id="notify-token"
						type="password"
						autoComplete="off"
						className={field}
						placeholder={tokenSet ? 'Enter a new value to replace it' : ''}
						value={token}
						onChange={(e) => {
							setToken(e.target.value);
							setState('idle');
						}}
					/>
				</SettingRow>
				<SettingRow label="Interview reminders">
					<Switch
						label="Interview reminders"
						checked={notify.interviews}
						onChange={(interviews) => change({ interviews })}
					/>
				</SettingRow>
				<SettingRow label={<label htmlFor="notify-evening">Evening before at</label>}>
					<Input
						id="notify-evening"
						type="time"
						required
						className={`${field} w-32`}
						value={notify.eveningTime}
						onChange={(e) => change({ eveningTime: e.target.value })}
					/>
				</SettingRow>
				<SettingRow label={<label htmlFor="notify-lead">Also before it starts</label>}>
					<select
						id="notify-lead"
						className={selectCls}
						value={notify.leadMinutes}
						onChange={(e) => change({ leadMinutes: Number(e.target.value) })}
					>
						{LEAD_MINUTE_OPTIONS.map((o) => (
							<option key={o.value} value={o.value}>
								{o.label}
							</option>
						))}
					</select>
				</SettingRow>
				{dol && (
					<>
						<SettingRow label="DOL shortfall">
							<Switch
								label="DOL shortfall"
								checked={notify.dolShortfall}
								onChange={(dolShortfall) => change({ dolShortfall })}
							/>
						</SettingRow>
						<SettingRow label={<label htmlFor="notify-dol-day">Check on</label>}>
							<select
								id="notify-dol-day"
								className={selectCls}
								value={notify.dolDay}
								onChange={(e) => change({ dolDay: Number(e.target.value) })}
							>
								{WEEKDAYS.map((d) => (
									<option key={d.value} value={d.value}>
										{d.label}
									</option>
								))}
							</select>
						</SettingRow>
						<SettingRow label={<label htmlFor="notify-dol-time">at</label>}>
							<Input
								id="notify-dol-time"
								type="time"
								required
								className={`${field} w-32`}
								value={notify.dolTime}
								onChange={(e) => change({ dolTime: e.target.value })}
							/>
						</SettingRow>
					</>
				)}
				<div className="grid gap-g13 p-g21">
					<p className="text-muted-foreground text-small">
						iPhone pushes wake through ntfy.sh, which sees only a hash of the topic and the message
						ID, never the text.
					</p>
					{error && (
						<p role="alert" className="text-destructive text-body">
							{error}
						</p>
					)}
					{test && (
						<p
							role={test.ok ? 'status' : 'alert'}
							className={test.ok ? 'text-muted-foreground text-body' : 'text-destructive text-body'}
						>
							{test.text}
						</p>
					)}
					<div className="flex flex-wrap items-center gap-g13">
						<Button type="submit" className={field} disabled={state === 'saving'}>
							Save notifications
						</Button>
						{!hintId ? (
							sendButton
						) : (
							<>
								<Tip content={secretsFailed ? SECRETS_FAILED : NOT_READY}>
									{/* biome-ignore lint/a11y/useSemanticElements: a fieldset is a form section, not an inline wrapper round one button */}
									<span
										// biome-ignore lint/a11y/noNoninteractiveTabindex: a disabled button can't take focus, so the wrapper carries the tip
										tabIndex={0}
										role="group"
										// Named by why Send test is off, so focus on the wrapper says so.
										aria-label={secretsFailed ? SECRETS_FAILED : NOT_READY}
										className="inline-flex rounded-md"
									>
										{sendButton}
									</span>
								</Tip>
								{hintId === 'notify-test-hint' && (
									<span id="notify-test-hint" className="sr-only">
										{NOT_READY}
									</span>
								)}
							</>
						)}
						{state === 'saved' && (
							<span role="status" className="text-muted-foreground text-body">
								Notifications saved.
							</span>
						)}
					</div>
				</div>
			</form>
		</SectionCard>
	);
}
