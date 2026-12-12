import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Wordmark } from '@/components/brand/Wordmark';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api } from '@/lib/api';
import type { AuthStatus } from '../../shared/api';

function message(e: unknown): ReactNode {
	if (!(e instanceof ApiError)) return 'Could not reach LandfallHQ. Is it running?';
	if (e.code === 'invalid_credentials') return 'Wrong username or password.';
	if (e.code === 'bad_setup_code')
		return "That setup code doesn't match. Check the app's log; the code changes when the app restarts.";
	if (e.code === 'user_exists') return 'An account already exists. Log in instead.';
	if (e.code === 'bad_request' && e.body?.message) return e.body.message;
	if (e.code === 'rate_limited') {
		// Short waits after the first few misses; up to 15 min after many.
		const sec = Math.max(1, e.retryAfterSec ?? 60);
		return `Too many attempts. Try again in ${sec < 60 ? `${sec} s` : `${Math.ceil(sec / 60)} min`}.`;
	}
	if (e.code === 'bad_origin')
		return `This address (${window.location.origin}) isn't allowed to sign in. Open LandfallHQ at its usual address, or add this one to ALLOWED_ORIGINS in .env.`;
	return 'Something went wrong. Try again.';
}

/**
 * Where the guard says the visitor was going, if it's a path inside this app. Else the home page. A tab, CR
 * or LF is refused: browsers drop them from a URL, so `/\t/evil.example` would read as `//evil…`.
 */
function returnTo(state: unknown): string {
	const from = (state as { from?: unknown } | null)?.from;
	return typeof from === 'string' &&
		from.startsWith('/') &&
		!/[\t\r\n]/.test(from) &&
		!from.startsWith('//') &&
		!from.startsWith('/\\') &&
		from !== '/login' &&
		!from.startsWith('/login?') &&
		!from.startsWith('/login#')
		? from
		: '/';
}

export function Login() {
	const navigate = useNavigate();
	const location = useLocation();
	const [error, setError] = useState<ReactNode>(null);
	const [busy, setBusy] = useState(false);
	const [mode, setMode] = useState<'login' | 'setup'>('login');

	useEffect(() => {
		api.get<AuthStatus>('/api/auth/status').then(
			(s) => !s.hasUser && setMode('setup'),
			(e) => setError(message(e)),
		);
	}, []);

	async function onSubmit(ev: FormEvent<HTMLFormElement>) {
		ev.preventDefault();
		const form = new FormData(ev.currentTarget);
		setError(null);
		if (mode === 'setup' && form.get('password') !== form.get('repeat')) {
			setError("The passwords don't match.");
			return;
		}
		setBusy(true);
		try {
			if (mode === 'setup')
				await api.send('POST', '/api/auth/setup', {
					username: form.get('username'),
					password: form.get('password'),
					code: form.get('code'),
				});
			else
				await api.send('POST', '/api/auth/login', {
					username: form.get('username'),
					password: form.get('password'),
				});
			navigate(returnTo(location.state), { replace: true });
		} catch (e) {
			if (e instanceof ApiError && e.code === 'no_user') setMode('setup');
			else if (e instanceof ApiError && e.code === 'user_exists') setMode('login');
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}

	const setup = mode === 'setup';

	return (
		<main className="grid min-h-dvh place-items-center p-g21">
			<form
				onSubmit={onSubmit}
				className="grid w-full max-w-sm gap-g21 rounded-xl border bg-card p-g21"
			>
				<Wordmark className="h-9 justify-self-center text-foreground" />
				{setup && <h1 className="text-sub font-semibold">Create your account</h1>}
				{setup && (
					<p className="text-body text-muted-foreground">
						No account yet. Choose a username and password. The setup code is in the app's log: run{' '}
						<code className="font-mono text-foreground">docker compose logs app</code> (or{' '}
						<code className="font-mono text-foreground">pnpm dc logs app</code> on a Mac with the
						Keychain key).
					</p>
				)}
				<div className="grid gap-g8">
					<Label htmlFor="username">Username</Label>
					<Input
						id="username"
						name="username"
						autoComplete="username"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
						required
					/>
				</div>
				<div className="grid gap-g8">
					<Label htmlFor="password">Password</Label>
					<Input
						id="password"
						name="password"
						type="password"
						autoComplete={setup ? 'new-password' : 'current-password'}
						minLength={setup ? 12 : undefined}
						required
					/>
				</div>
				{setup && (
					<>
						<div className="grid gap-g8">
							<Label htmlFor="repeat">Repeat password</Label>
							<Input
								id="repeat"
								name="repeat"
								type="password"
								autoComplete="new-password"
								required
							/>
						</div>
						<div className="grid gap-g8">
							<Label htmlFor="code">Setup code</Label>
							<Input
								id="code"
								name="code"
								autoComplete="off"
								autoCapitalize="characters"
								autoCorrect="off"
								spellCheck={false}
								required
							/>
						</div>
					</>
				)}
				<p role="alert" className="min-h-5 text-body text-warn">
					{error}
				</p>
				<Button type="submit" disabled={busy} className="h-11">
					{setup ? 'Create account' : 'Log in'}
				</Button>
			</form>
		</main>
	);
}
