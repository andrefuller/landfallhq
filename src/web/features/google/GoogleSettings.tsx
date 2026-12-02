import { XIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { CopyButton } from '@/components/copy-button';
import { Field, selectCls } from '@/components/form';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import { composing } from '@/lib/keys';
import { getSettings } from '@/lib/settings';
import { getGoogleStatus } from '@/lib/shared-read';
import type { Settings } from '../../../shared/api';
import type { GoogleConnectError, GoogleStatus, RunSummary } from '../../../shared/google';
import { foundCounts } from '../../../shared/google-values';
import type { AutoKind, SkipReason } from '../../../shared/mail';
import { MailProgressLine, useMailProgress } from '../mail/MailProgress';
import { HiddenMail } from './HiddenMail';

type Google = Settings['google'];

const CONNECT_ERRORS: Record<GoogleConnectError, string> = {
	state: 'That sign-in link expired or was already used. Connect again.',
	denied: 'Google sign-in was cancelled.',
	exchange:
		"Google didn't finish the connection. Check the client ID and secret, then connect again.",
	scopes: 'Google needs both Gmail and Calendar access. Connect again and leave both boxes ticked.',
	profile: "Connected, but Gmail didn't answer. Connect again.",
	logged_out: 'You were logged out. Log in, then press Connect again.',
};

function Alert({ children }: { children: React.ReactNode }) {
	return (
		<p role="alert" className="text-body text-destructive">
			{children}
		</p>
	);
}

/**
 * Settings → Google: the setup guide for their own OAuth client (spec §4), Connect, Disconnect,
 * Reconnect, and the From address and calendar the app uses. Tokens never reach the page.
 */
export function GoogleSettings() {
	const [params] = useSearchParams();
	const [status, setStatus] = useState<GoogleStatus | null>(null);
	const [google, setGoogle] = useState<Google | null>(null);
	const [timeZone, setTimeZone] = useState('America/New_York');
	const [failed, setFailed] = useState(false);

	const load = useCallback(async () => {
		try {
			const [s, settings] = await Promise.all([getGoogleStatus(), getSettings()]);
			setStatus(s);
			setGoogle(settings.google);
			setTimeZone(settings.dol.timeZone);
		} catch {
			setFailed(true);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	if (!status || !google)
		return failed ? <LoadError what="Google settings" onRetry={() => void load()} /> : <Loading />;

	const errorKey = params.get('error');
	// Only our own codes: `?error=__proto__` must not reach the lookup.
	const connectError =
		errorKey && Object.hasOwn(CONNECT_ERRORS, errorKey)
			? CONNECT_ERRORS[errorKey as GoogleConnectError]
			: null;
	return (
		<div className="grid gap-g21">
			{connectError && <Alert>{connectError}</Alert>}
			{params.get('connected') === '1' && status.connected && !status.needsReconnect && (
				<p role="status" className="text-body text-muted-foreground">
					Google connected.
				</p>
			)}
			<Connection status={status} onChange={load} />
			{status.connected && !status.needsReconnect && (
				<MailAndCalendar google={google} email={status.email ?? ''} onSaved={setGoogle} />
			)}
			{status.connected && !status.needsReconnect && (
				<WhenEmailArrives google={google} onSaved={setGoogle} />
			)}
			{status.connected && !status.needsReconnect && (
				<JobAlerts google={google} timeZone={timeZone} onSaved={setGoogle} />
			)}
			{/* Backups and reminders run without Google, so their errors show whenever anything has run. */}
			{(status.connected || status.lastRuns.length > 0) && (
				<BackgroundRuns
					runs={status.lastRuns}
					dailyTime={google.dailyTime}
					timeZone={timeZone}
					onChange={load}
				/>
			)}
			{/* Mail the AI found isn't about jobs: out of the way, but findable (only when there is some). */}
			{status.connected && <HiddenMail timeZone={timeZone} />}
			<Setup status={status} clientId={google.clientId} onSaved={load} />
		</div>
	);
}

function Connection({ status, onChange }: { status: GoogleStatus; onChange: () => void }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');

	async function connect() {
		setError('');
		setBusy(true);
		try {
			const { url } = await api.send<{ url: string }>('POST', '/api/google/connect');
			window.location.assign(url);
		} catch {
			setError("Couldn't start the Google sign-in.");
			setBusy(false);
		}
	}

	async function disconnect() {
		setError('');
		setBusy(true);
		try {
			await api.send('POST', '/api/google/disconnect');
			onChange();
		} catch {
			setError("Couldn't disconnect.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<SectionCard title="Google account">
			<div className="grid gap-g13 p-g21">
				{status.connected ? (
					<p className="text-body">
						Connected as <span className="font-medium">{status.email}</span>
					</p>
				) : (
					<p className="text-body text-muted-foreground">
						{status.configured
							? 'Not connected.'
							: 'Set up your Google client below, then connect.'}
					</p>
				)}
				{status.needsReconnect && (
					<p className="text-body text-destructive">
						Google stopped accepting this connection, so Gmail and Calendar features are paused
						until you reconnect.
					</p>
				)}
				{error && <Alert>{error}</Alert>}
				<div className="flex flex-wrap gap-g8">
					{status.needsReconnect && (
						<Button className="h-11 md:h-9" disabled={busy} onClick={() => void connect()}>
							Reconnect Google
						</Button>
					)}
					{!status.connected && status.configured && (
						<Button className="h-11 md:h-9" disabled={busy} onClick={() => void connect()}>
							Connect Google account
						</Button>
					)}
					{status.connected && (
						<Button
							variant="outline"
							className="h-11 md:h-9"
							disabled={busy}
							onClick={() => void disconnect()}
						>
							Disconnect
						</Button>
					)}
				</div>
			</div>
		</SectionCard>
	);
}

function MailAndCalendar({
	google,
	email,
	onSaved,
}: {
	google: Google;
	email: string;
	onSaved: (g: Google) => void;
}) {
	const [fromAddress, setFrom] = useState(google.fromAddress);
	const [calendarId, setCalendarId] = useState(google.calendarId);
	const [addresses, setAddresses] = useState<string[] | null>(null);
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [error, setError] = useState('');

	useEffect(() => {
		api.get<{ addresses: string[] }>('/api/google/send-as').then(
			(r) => setAddresses(r.addresses),
			() => setAddresses([]),
		);
	}, []);

	const others = (addresses ?? []).filter((a) => a.toLowerCase() !== email.toLowerCase());
	const unknownFrom =
		addresses !== null && fromAddress !== '' && !others.includes(fromAddress) ? fromAddress : null;

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setError('');
		setState('saving');
		try {
			// The whole object: a partial `google` would reset the other fields to their defaults.
			const next = { ...google, fromAddress, calendarId: calendarId.trim() || 'primary' };
			await api.send('PUT', '/api/settings', { google: next });
			onSaved(next);
			setState('saved');
		} catch {
			setError("Couldn't save.");
			setState('idle');
		}
	}

	return (
		<SectionCard title="Drafts and calendar">
			<form onSubmit={save} className="grid gap-g13 p-g21">
				<div className="grid gap-g8">
					<Label htmlFor="google-from">From address</Label>
					<select
						id="google-from"
						className={selectCls}
						value={fromAddress}
						onChange={(e) => {
							setFrom(e.target.value);
							setState('idle');
						}}
					>
						<option value="">
							{email ? `Your Gmail address (${email})` : 'Your Gmail address'}
						</option>
						{others.map((a) => (
							<option key={a} value={a}>
								{a}
							</option>
						))}
						{unknownFrom && (
							<option
								value={unknownFrom}
							>{`${unknownFrom} (not in Gmail's Send mail as list)`}</option>
						)}
					</select>
					<p className="text-small text-muted-foreground">
						Other addresses appear here once they're set up in Gmail under Settings → Accounts →
						Send mail as.
					</p>
				</div>
				<Field
					label="Calendar ID"
					id="google-calendar"
					value={calendarId}
					maxLength={300}
					onChange={(e) => {
						setCalendarId(e.target.value);
						setState('idle');
					}}
				/>
				{error && <Alert>{error}</Alert>}
				<div className="flex items-center gap-g13">
					<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
						Save
					</Button>
					{state === 'saved' && (
						<span role="status" className="text-body text-muted-foreground">
							Saved.
						</span>
					)}
				</div>
			</form>
		</SectionCard>
	);
}

/** Settings → Google → When an email arrives: apply each kind of change on its own, or ask first. */
const ARRIVES: { kind: AutoKind; label: string; hint: string }[] = [
	{
		kind: 'contact',
		label: 'New people',
		hint: 'A person the email names who is not on the job yet.',
	},
	{
		kind: 'interview',
		label: 'New rounds',
		hint: 'An interview the email schedules that you have not got.',
	},
	{ kind: 'task', label: 'Tasks', hint: 'Something the email asks you to do.' },
	{
		kind: 'prep',
		label: 'Prep tips',
		hint: "Interview advice, saved to the round's notes, or to the job's notes when there's no round.",
	},
];

function WhenEmailArrives({ google, onSaved }: { google: Google; onSaved: (g: Google) => void }) {
	const [prefs, setPrefs] = useState(google.whenEmailArrives);
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [error, setError] = useState('');

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setError('');
		setState('saving');
		try {
			// The whole object: a partial `google` would reset the other fields to their defaults.
			const next = { ...google, whenEmailArrives: prefs };
			await api.send('PUT', '/api/settings', { google: next });
			onSaved(next);
			setState('saved');
		} catch {
			setError("Couldn't save.");
			setState('idle');
		}
	}

	return (
		<SectionCard
			title="When an email arrives"
			info="Linking an email to its round, filling in a known person's missing details and adding a known person to a round always happen on their own, and each has Undo. Choose what else the app may do without asking."
		>
			<form onSubmit={save} className="grid gap-g21 p-g21">
				{ARRIVES.map(({ kind, label, hint }) => (
					<div key={kind} className="grid gap-g5">
						<Label htmlFor={`arrives-${kind}`}>{label}</Label>
						<select
							id={`arrives-${kind}`}
							className={selectCls}
							value={prefs[kind]}
							onChange={(e) => {
								setPrefs({ ...prefs, [kind]: e.target.value as 'ask' | 'auto' });
								setState('idle');
							}}
						>
							<option value="ask">Ask first</option>
							<option value="auto">Automatic</option>
						</select>
						<p className="text-small text-muted-foreground">{hint}</p>
					</div>
				))}
				<p className="text-body">
					<b className="font-semibold">Status changes</b> (Rejected, Offer): always asks first.
				</p>
				{error && <Alert>{error}</Alert>}
				<div className="flex items-center gap-g13">
					<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
						Save
					</Button>
					{state === 'saved' && (
						<span role="status" className="text-body text-muted-foreground">
							Saved.
						</span>
					)}
				</div>
			</form>
		</SectionCard>
	);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Settings → Google → Job alerts: who alerts come from, an optional Gmail label, the daily list time. */
function JobAlerts({
	google,
	timeZone,
	onSaved,
}: {
	google: Google;
	timeZone: string;
	onSaved: (g: Google) => void;
}) {
	const [senders, setSenders] = useState(google.alertSenders);
	const [draft, setDraft] = useState('');
	const [label, setLabel] = useState(google.alertLabel);
	const [time, setTime] = useState(google.dailyTime);
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [addError, setAddError] = useState('');
	const [error, setError] = useState('');
	const touch = () => setState('idle');

	/** Adds the typed address; returns the new list, or null when it isn't an address. */
	function add(): string[] | null {
		const address = draft.trim().toLowerCase();
		if (!EMAIL.test(address)) {
			setAddError('Enter an email address, like alerts@example.com.');
			return null;
		}
		setAddError('');
		const next = senders.includes(address) ? senders : [...senders, address];
		setSenders(next);
		setDraft('');
		touch();
		return next;
	}

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setError('');
		// A sender typed but not Added is saved too.
		const typed = draft.trim() ? add() : senders;
		if (!typed) return;
		if (typed.length === 0 && !label.trim()) {
			setError('Add at least one sender or a Gmail label so alerts can be found.');
			return;
		}
		if (!TIME.test(time)) {
			setError('Enter the time as HH:MM, from 00:00 to 23:59.');
			return;
		}
		setState('saving');
		try {
			// The whole object: a partial `google` would reset the other fields to their defaults.
			const next = { ...google, alertSenders: typed, alertLabel: label.trim(), dailyTime: time };
			await api.send('PUT', '/api/settings', { google: next });
			onSaved(next);
			setState('saved');
		} catch {
			setError("Couldn't save.");
			setState('idle');
		}
	}

	return (
		<SectionCard
			title="Job alerts"
			info="Emails from these senders are read as job alerts. The Gmail label is a second way to find them."
		>
			<form onSubmit={save} noValidate className="grid gap-g21 p-g21">
				<div className="grid gap-g8">
					<Label htmlFor="alert-sender">Alert senders</Label>
					{senders.length > 0 && (
						<ul className="flex flex-wrap gap-g8">
							{senders.map((a) => (
								<li
									key={a}
									className="flex min-h-11 max-w-full items-center gap-g5 rounded-full border border-border bg-muted pl-g13 text-body md:min-h-8"
								>
									<span className="min-w-0 break-all">{a}</span>
									<button
										type="button"
										aria-label={`Remove ${a}`}
										className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground md:size-8"
										onClick={() => {
											setSenders(senders.filter((x) => x !== a));
											touch();
										}}
									>
										<XIcon className="size-4" aria-hidden="true" />
									</button>
								</li>
							))}
						</ul>
					)}
					<div className="grid grid-cols-[minmax(0,1fr)_auto] gap-g8">
						<Input
							id="alert-sender"
							className="h-11 md:h-9"
							type="email"
							placeholder="alerts@example.com"
							value={draft}
							maxLength={300}
							onChange={(e) => setDraft(e.target.value)}
							onKeyDown={(e) => {
								// Not an Enter that picks a word in an input method (Japanese, Chinese…).
								if (e.key === 'Enter' && !composing(e)) {
									e.preventDefault();
									add();
								}
							}}
						/>
						<Button type="button" variant="outline" className="h-11 md:h-9" onClick={add}>
							Add
						</Button>
					</div>
					{addError && <Alert>{addError}</Alert>}
				</div>
				<div className="grid gap-g8">
					<Label htmlFor="alert-label">Gmail label (optional)</Label>
					<Input
						id="alert-label"
						className="h-11 md:h-9"
						placeholder="e.g. Job alerts"
						value={label}
						maxLength={200}
						onChange={(e) => {
							setLabel(e.target.value);
							touch();
						}}
					/>
					<p className="text-small text-muted-foreground">
						Also reads alerts with this label, from any sender.
					</p>
				</div>
				<div className="grid gap-g8">
					<Label htmlFor="alert-daily">Daily list at</Label>
					<Input
						id="alert-daily"
						className="h-11 max-w-36 md:h-9"
						inputMode="numeric"
						placeholder="07:00"
						value={time}
						maxLength={5}
						onChange={(e) => {
							setTime(e.target.value);
							touch();
						}}
					/>
					<p className="text-small text-muted-foreground">
						{timeZone}. Makes the Matches list and checks for follow-ups.
					</p>
				</div>
				{error && <Alert>{error}</Alert>}
				<div className="flex items-center gap-g13">
					<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
						Save
					</Button>
					{state === 'saved' && (
						<span role="status" className="text-body text-muted-foreground">
							Saved.
						</span>
					)}
				</div>
			</form>
		</SectionCard>
	);
}

/** Each prefilter skip reason, in words: `31 from unknown senders`. */
const SKIP_PHRASES: Record<SkipReason, string> = {
	promotions: 'promotions',
	social: 'social',
	alert_sender: 'from alert senders',
	own_address: 'from you',
	no_reply: 'from no-reply senders',
	newsletter: 'newsletters',
	calendar_notice: 'calendar notices',
	no_job_words: 'not about a job',
	unknown_sender: 'from unknown senders',
};

/** "31 from unknown senders, 14 promotions", most first; '' with none. */
function skipReasons(counts: Record<string, number>): string {
	return Object.entries(counts)
		.filter(([k, n]) => k.startsWith('skipped_') && n > 0)
		.map(([k, n]) => {
			const reason = k.slice('skipped_'.length);
			const phrase = Object.hasOwn(SKIP_PHRASES, reason)
				? SKIP_PHRASES[reason as SkipReason]
				: reason.replace(/_/g, ' ');
			return { n, text: `${n} ${phrase}` };
		})
		.sort((a, b) => b.n - a.n)
		.map((x) => x.text)
		.join(', ');
}

const COUNT_PHRASES: Record<string, string> = {
	parsed: 'alert emails read',
	archived: 'archived',
	failed: 'failed',
	pending: 'alerts waiting',
	replies: 'replies',
	unmatched: 'unmatched',
	triaged: 'read by AI',
	replies_pending: 'waiting on Ollama',
	replies_failed: "replies it couldn't read",
	outreach: 'new outreach',
	outreach_pending: 'outreach waiting on Ollama',
	attachments_backfilled: 'older emails checked for attachments',
	deleted: 'old matches removed',
};

/** "12 replies, 4 read by AI": the counts that aren't zero, skips left to their own line. */
const countsLine = (counts: Record<string, number>) =>
	foundCounts(counts)
		.map(([k, n]) => `${n} ${COUNT_PHRASES[k] ?? k.replace(/_/g, ' ')}`)
		.join(', ');

const shortTime = (at: number, timeZone: string) =>
	new Date(at).toLocaleString('en-US', {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		timeZone,
	});

const JOB_LABELS: Record<string, { label: string; every?: string }> = {
	mail: { label: 'Mail check', every: 'every 10 min' },
	daily: { label: 'Daily list' },
	calendar: { label: 'Calendar sync', every: 'every 10 min' },
	followups: { label: 'Follow-ups and thank-yous' },
	reminders: { label: 'Interview reminders' },
	dol_shortfall: { label: 'DOL shortfall check' },
	backup: { label: 'Nightly backup' },
	boards: { label: 'Watched boards' },
};

const OUTCOMES: Record<NonNullable<RunSummary['outcome']>, string> = {
	ok: 'OK',
	error: 'Failed',
	skipped: 'Skipped',
};

/**
 * The scheduled jobs' last runs (spec §5), with Run now, and the running mail check's progress.
 * The audit scan isn't listed: it lives on the DOL page.
 */
function BackgroundRuns({
	runs,
	dailyTime,
	timeZone,
	onChange,
}: {
	runs: RunSummary[];
	dailyTime: string;
	timeZone: string;
	onChange: () => void;
}) {
	const { progress, refresh } = useMailProgress(onChange);
	const [error, setError] = useState('');
	const dol = useDol().enabled;
	const mailRunning = progress?.running === true && progress.kind === 'check';
	const shown = runs.filter(
		(r) => Object.hasOwn(JOB_LABELS, r.job) && (dol || r.job !== 'dol_shortfall'),
	);

	async function runNow(job: string) {
		setError('');
		try {
			await api.send('POST', `/api/google/run/${job}`);
			if (job === 'mail') void refresh();
			else onChange();
		} catch {
			setError("Couldn't start it. It may already be running.");
		}
	}

	return (
		<SectionCard title="Background runs" meta="while the app is open">
			<MailProgressLine progress={progress} />
			{shown.length === 0 && (
				<p className="px-g21 py-g13 text-muted-foreground text-body">Nothing has run yet.</p>
			)}
			{shown.map((r) => {
				const { label, every } = JOB_LABELS[r.job] ?? { label: r.job };
				const when = every ?? (r.job === 'daily' ? dailyTime : undefined);
				const counts = countsLine(r.counts);
				const skips = r.job === 'mail' ? skipReasons(r.counts) : '';
				const busy = r.job === 'mail' && mailRunning;
				return (
					<div key={r.job} className="flex items-start gap-g13 px-g21 py-g13">
						<div className="grid min-w-0 flex-1 gap-g3">
							<div className="text-body">
								<b className="font-semibold">{label}</b>
								{when && <span className="text-muted-foreground"> · {when}</span>}
							</div>
							<div className="text-muted-foreground text-small">
								{[
									r.lastRunAt === null ? 'Not run yet' : shortTime(r.lastRunAt, timeZone),
									r.outcome && OUTCOMES[r.outcome],
									r.outcome === 'error'
										? r.error
										: r.outcome === 'ok'
											? counts || 'nothing new'
											: counts,
								]
									.filter(Boolean)
									.join(' · ')}
							</div>
							{skips && (
								<div className="text-muted-foreground text-small">{`Skipped ${skips}`}</div>
							)}
							{r.lastFound && r.lastFound.at !== r.lastRunAt && (
								<div className="text-muted-foreground text-small">
									{`Last found something ${shortTime(r.lastFound.at, timeZone)} · ${countsLine(r.lastFound.counts)}`}
								</div>
							)}
						</div>
						<Button
							type="button"
							variant="outline"
							className="h-11 shrink-0 md:h-9"
							disabled={busy}
							onClick={() => void runNow(r.job)}
						>
							{busy ? 'Running…' : 'Run now'}
						</Button>
					</div>
				);
			})}
			{error && (
				<div className="px-g21 py-g13">
					<Alert>{error}</Alert>
				</div>
			)}
		</SectionCard>
	);
}

function Setup({
	status,
	clientId: savedId,
	onSaved,
}: {
	status: GoogleStatus;
	clientId: string;
	onSaved: () => void;
}) {
	const [clientId, setClientId] = useState(savedId);
	const [clientSecret, setSecret] = useState('');
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [error, setError] = useState('');

	async function save(e: React.FormEvent) {
		e.preventDefault();
		if (!clientId.trim()) {
			setError('Enter the client ID.');
			return;
		}
		setError('');
		setState('saving');
		try {
			await api.send('PUT', '/api/google/client', {
				clientId: clientId.trim(),
				...(clientSecret.trim() && { clientSecret: clientSecret.trim() }),
			});
			setSecret('');
			setState('saved');
			onSaved();
		} catch {
			setError("Couldn't save the client.");
			setState('idle');
		}
	}

	return (
		<SectionCard title="Set up your Google client">
			<div className="grid gap-g13 p-g21 text-body">
				<p className="text-muted-foreground">
					The app uses your own Google Cloud client, so nobody else's app touches your mail.
					One-time setup in the Google Cloud console. Each link opens the project picked at the top
					of the console, so check it shows yours.
				</p>
				<ol className="grid list-decimal gap-g8 pl-g21">
					<li>
						<ConsoleLink path="projectcreate">Create a project</ConsoleLink>.
					</li>
					<li>
						Enable the <ConsoleLink path="apis/library/gmail.googleapis.com">Gmail API</ConsoleLink>{' '}
						and the{' '}
						<ConsoleLink path="apis/library/calendar-json.googleapis.com">
							Google Calendar API
						</ConsoleLink>
						.
					</li>
					<li>
						Open <ConsoleLink path="auth/overview">Google Auth Platform</ConsoleLink> and click{' '}
						<span className="font-medium">Get started</span>: enter the app name and your email,
						choose External, add your email as contact, then Create.
					</li>
					<li>
						On <ConsoleLink path="auth/audience">Audience</ConsoleLink>, leave the app in Testing.
						Under Test users, click <span className="font-medium">Add users</span>, add your own
						Gmail address and save. In Testing, Google ends the sign-in every 7 days; when it does,
						click Reconnect Google here.
					</li>
					<li>
						On <ConsoleLink path="auth/clients">Clients</ConsoleLink>, click Create client, choose
						Web application, and add this authorized redirect URI:
						<div className="mt-g8 flex flex-wrap items-center gap-g8">
							<code className="break-all rounded bg-muted px-g8 py-g5 font-mono text-small">
								{status.redirectUri}
							</code>
							<CopyButton text={status.redirectUri} label="redirect address" />
						</div>
					</li>
					<li>Paste the client ID and secret below, save, then connect.</li>
				</ol>
				<form onSubmit={save} className="grid gap-g13">
					<Field
						label="Client ID"
						id="google-client-id"
						value={clientId}
						maxLength={300}
						autoComplete="off"
						onChange={(e) => {
							setClientId(e.target.value);
							setState('idle');
						}}
					/>
					<Field
						label="Client secret"
						id="google-client-secret"
						type="password"
						value={clientSecret}
						maxLength={1000}
						autoComplete="off"
						placeholder={status.configured ? 'Saved' : 'Not set'}
						onChange={(e) => {
							setSecret(e.target.value);
							setState('idle');
						}}
					/>
					{error && <Alert>{error}</Alert>}
					<div className="flex items-center gap-g13">
						<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
							Save client
						</Button>
						{state === 'saved' && (
							<span role="status" className="text-muted-foreground">
								Client saved.
							</span>
						)}
					</div>
				</form>
			</div>
		</SectionCard>
	);
}

function ConsoleLink({ path, children }: { path: string; children: React.ReactNode }) {
	return (
		<a
			href={`https://console.cloud.google.com/${path}`}
			target="_blank"
			rel="noreferrer"
			className="font-medium underline underline-offset-2"
		>
			{children}
		</a>
	);
}
