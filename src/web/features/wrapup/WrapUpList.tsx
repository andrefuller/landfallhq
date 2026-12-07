import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import type {
	WrapUp,
	WrapUpApplyBody,
	WrapUpApplyResponse,
	WrapUpItemKey,
} from '../../../shared/api';

/** The week's WS5, as the DOL page's Export menu links it. */
const ws5Url = (weekStart: string) => `/api/dol/weeks/${weekStart}/ws5.pdf`;

/** Why the WS5 didn't come: try again (offline, signed out), or the server couldn't make it. */
const WS5_RETRY = "Couldn't download this week's DOL form. Try again.";
const WS5_BROKEN =
	"The app couldn't make this week's DOL form, so it isn't marked done. Try again later.";

/**
 * Fetches the week's WS5 and saves it through an object URL. Returns '' when it downloaded, or
 * the error to show, so the wrap-up doesn't mark a form done that never arrived.
 */
async function downloadWs5(weekStart: string): Promise<string> {
	let blob: Blob;
	try {
		const res = await fetch(ws5Url(weekStart), { credentials: 'same-origin' });
		if (!res.ok) return res.status >= 500 ? WS5_BROKEN : WS5_RETRY;
		blob = await res.blob();
	} catch {
		return WS5_RETRY;
	}
	const href = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = href;
	a.download = `ws5-${weekStart}.pdf`;
	document.body.append(a);
	a.click();
	a.remove();
	// Revoked later, not at once: Safari can still be reading it after the click.
	setTimeout(() => URL.revokeObjectURL(href), 60_000);
	return '';
}

const jobs = (n: number) => `${n} job${n === 1 ? '' : 's'}`;

/** "Withdrew 4 jobs, paused matches." from what the apply did; skipped jobs named after it. */
export function resultLine(res: WrapUpApplyResponse, sent: WrapUpApplyBody): string {
	const parts: string[] = [];
	if (res.withdrew > 0) parts.push(`withdrew ${jobs(res.withdrew)}`);
	if (sent.pause && res.paused) parts.push('paused matches');
	if (sent.dol) parts.push("downloaded this week's DOL form");
	const done = parts.length
		? `${parts.join(', ').replace(/^./, (c) => c.toUpperCase())}.`
		: 'Nothing changed.';
	if (res.skipped.length === 0) return done;
	const names = res.skipped.map((s) => s.title || 'a job that no longer exists').join(', ');
	return `${done} Skipped ${names}: changed since this list loaded.`;
}

const row = 'flex min-h-11 items-center gap-g13 text-body';
const check = 'size-4 shrink-0 accent-primary';

/**
 * The wrap-up to-do list (spec §4.4), shared by Landfall and the Today card. Every item starts
 * unticked; nothing happens until something is ticked and **Wrap up** pressed. Done items show
 * as done. `aside` sits beside Wrap up (Not now in the dialog, Dismiss on Today).
 */
export function WrapUpList({
	item,
	labelledBy,
	aside,
	onClosed,
	loud = true,
}: {
	item: WrapUp;
	labelledBy: string;
	aside?: ReactNode;
	/** Wrap up is filled (its dialog's main action); on Today it's outlined. */
	loud?: boolean;
	/** The apply left every item done and the server closed the row; gets the result line. */
	onClosed?: (result: string) => void;
}) {
	const [done, setDone] = useState<WrapUpItemKey[]>(item.done);
	const [ticked, setTicked] = useState<Record<WrapUpItemKey, boolean>>({
		withdraw: false,
		pause: false,
		dol: false,
	});
	const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
	const [showJobs, setShowJobs] = useState(false);
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState('');
	const [error, setError] = useState('');

	const dol = useDol().enabled;
	const n = item.open.length;
	const isDone = (k: WrapUpItemKey) => done.includes(k);
	const withdrawing = ticked.withdraw ? item.open.filter((j) => !left.has(j.id)) : [];
	const body: WrapUpApplyBody = {
		...(withdrawing.length > 0 && {
			withdraw: withdrawing.map((j) => ({ jobId: j.id, statusId: j.statusId })),
		}),
		...(ticked.pause && { pause: true }),
		...(ticked.dol && { dol: true }),
	};
	const ready = Object.keys(body).length > 0;

	const tick = (k: WrapUpItemKey, on: boolean) => {
		setTicked((t) => ({ ...t, [k]: on }));
		// Ticking Withdraw ticks every job under it again.
		if (k === 'withdraw' && on) setLeft(new Set());
	};
	const tickJob = (id: number, on: boolean) => {
		if (on && !ticked.withdraw) {
			// A job ticked on its own: Withdraw on, with only that job.
			setTicked((t) => ({ ...t, withdraw: true }));
			setLeft(new Set(item.open.filter((j) => j.id !== id).map((j) => j.id)));
			return;
		}
		setLeft((s) => {
			const next = new Set(s);
			if (on) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	async function apply() {
		setBusy(true);
		setError('');
		setResult('');
		// The form first: the DOL item is marked done only once the PDF actually downloaded.
		let sent = body;
		const failed = sent.dol ? await downloadWs5(item.weekStart) : '';
		if (failed) {
			const { dol: _dol, ...rest } = sent;
			sent = rest;
		}
		if (Object.keys(sent).length === 0) {
			setError(failed);
			setBusy(false);
			return;
		}
		try {
			const res = await api.send<WrapUpApplyResponse>('POST', `/api/wrapup/${item.id}/apply`, sent);
			if (res.closed && onClosed) {
				onClosed(resultLine(res, sent));
				return;
			}
			setDone(res.done);
			// A failed download leaves the DOL item ticked, ready to try again.
			setTicked({ withdraw: false, pause: false, dol: failed !== '' });
			setShowJobs(false);
			setResult(resultLine(res, sent));
			setError(failed);
		} catch (err) {
			const why =
				err instanceof ApiError && err.code === 'no_withdrawn_status'
					? "Couldn't withdraw: there's no status with the Withdrawn role. Set one in Settings, then try again."
					: "Couldn't wrap up. Try again.";
			// Both failed: say both, the download's first.
			setError(failed ? `${failed} ${why}` : why);
		} finally {
			setBusy(false);
		}
	}

	const label = (k: WrapUpItemKey, text: string) => (
		<label className={`${row} cursor-pointer has-disabled:cursor-default`}>
			<input
				type="checkbox"
				className={check}
				checked={isDone(k) || ticked[k]}
				disabled={isDone(k) || busy}
				onChange={(e) => tick(k, e.target.checked)}
			/>
			<span className={isDone(k) ? 'text-muted-foreground' : undefined}>{text}</span>
			{/* The space keeps "Done" a separate word in the checkbox's name. */}
			{isDone(k) && (
				<>
					{' '}
					<span className="ml-auto font-semibold text-ok text-small">Done</span>
				</>
			)}
		</label>
	);

	const showWithdraw = n > 0 || isDone('withdraw');
	return (
		<div className="grid gap-g13">
			<ul aria-labelledby={labelledBy} className="divide-y divide-border border-border border-y">
				{showWithdraw && (
					<li>
						<div className="flex items-center gap-g8">
							<div className="min-w-0 flex-1">
								{label(
									'withdraw',
									n > 0
										? `Withdraw from your ${n} other open job${n === 1 ? '' : 's'}`
										: 'Withdraw from your other open jobs',
								)}
							</div>
							{n > 0 && !isDone('withdraw') && (
								<Button
									type="button"
									variant="link"
									className="h-11 px-g8 md:h-9"
									aria-expanded={showJobs}
									onClick={() => setShowJobs((s) => !s)}
								>
									{showJobs ? 'Hide' : 'Show'}
								</Button>
							)}
						</div>
						{showJobs && !isDone('withdraw') && (
							<ul className="mb-g8 ml-7 grid">
								{item.open.map((j) => (
									<li key={j.id}>
										<label className={`${row} cursor-pointer`}>
											<input
												type="checkbox"
												className={check}
												checked={ticked.withdraw && !left.has(j.id)}
												disabled={busy}
												onChange={(e) => tickJob(j.id, e.target.checked)}
											/>
											<span className="min-w-0">
												{j.title}
												<span className="text-muted-foreground">
													{' '}
													· {j.company} · {j.status}
												</span>
											</span>
										</label>
									</li>
								))}
							</ul>
						)}
					</li>
				)}
				<li>{label('pause', 'Pause new matches')}</li>
				{dol && <li>{label('dol', "Download this week's DOL form")}</li>}
			</ul>
			{result && (
				<p role="status" className="text-body">
					{result}
				</p>
			)}
			{error && (
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-g8">
				<Button
					type="button"
					variant={loud ? 'default' : 'outline'}
					className="h-11 md:h-9"
					disabled={!ready || busy}
					onClick={() => void apply()}
				>
					Wrap up
				</Button>
				{aside}
			</div>
		</div>
	);
}
