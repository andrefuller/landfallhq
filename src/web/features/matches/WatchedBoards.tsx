import { useCallback, useEffect, useState } from 'react';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api } from '@/lib/api';
import type { BoardKind, WatchedBoardItem } from '../../../shared/matches';

const KIND: Record<BoardKind, string> = {
	greenhouse: 'Greenhouse',
	lever: 'Lever',
	ashby: 'Ashby',
};

type CheckCounts = { boards: number; failed: number; added: number; merged: number; gone: number };

const md = (ms: number, timeZone: string) =>
	new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone });
const mdt = (ms: number, timeZone: string) =>
	`${md(ms, timeZone)}, ${new Date(ms).toLocaleTimeString('en-US', {
		hour: 'numeric',
		minute: '2-digit',
		timeZone,
	})}`;

/** Settings → Matches → Watched boards: add, rename, remove, and check the company boards. */
export function WatchedBoards({ timeZone }: { timeZone: string }) {
	const [boards, setBoards] = useState<WatchedBoardItem[] | null>(null);
	const [url, setUrl] = useState('');
	const [adding, setAdding] = useState(false);
	const [addError, setAddError] = useState('');
	const [checking, setChecking] = useState(false);
	const [checked, setChecked] = useState('');
	const [error, setError] = useState('');

	const load = useCallback(async () => {
		try {
			setBoards((await api.get<{ boards: WatchedBoardItem[] }>('/api/boards')).boards);
		} catch {
			setError("Couldn't load the boards.");
		}
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	async function add(e: React.FormEvent) {
		e.preventDefault();
		if (!url.trim()) return;
		setAddError('');
		setAdding(true);
		try {
			await api.send('POST', '/api/boards', { url: url.trim() });
			setUrl('');
			await load();
		} catch (err) {
			const body = err instanceof ApiError ? (err.body as { message?: string } | undefined) : null;
			if (err instanceof ApiError && err.status === 409)
				setAddError('You already watch that board.');
			else if (err instanceof ApiError && (err.status === 400 || err.status === 422))
				setAddError(body?.message ?? "Couldn't read that board.");
			else setAddError("Couldn't add the board.");
		} finally {
			setAdding(false);
		}
	}

	async function checkNow() {
		setError('');
		setChecked('');
		setChecking(true);
		try {
			const c = await api.send<CheckCounts>('POST', '/api/boards/check');
			setChecked(
				`Checked ${c.boards}: ${c.added} added, ${c.merged} merged, ${c.gone} gone, ${c.failed} failed.`,
			);
			await load();
		} catch (err) {
			const paused = err instanceof ApiError && err.body?.error === 'matches_paused';
			setError(
				paused
					? 'Matches are paused. Resume them on Review to check.'
					: err instanceof ApiError && err.status === 409
						? 'A check is already running'
						: "Couldn't check the boards.",
			);
		} finally {
			setChecking(false);
		}
	}

	async function remove(b: WatchedBoardItem) {
		if (!window.confirm(`Stop watching ${b.company}? Its new matches are removed.`)) return;
		try {
			await api.send('DELETE', `/api/boards/${b.id}`);
			await load();
		} catch {
			setError("Couldn't remove the board.");
		}
	}

	async function rename(b: WatchedBoardItem, company: string) {
		const next = company.trim();
		if (!next || next === b.company) return;
		try {
			await api.send('PATCH', `/api/boards/${b.id}`, { company: next });
			await load();
		} catch {
			setError("Couldn't rename the board.");
			await load();
		}
	}

	return (
		<SectionCard
			title="Watched boards"
			info="Greenhouse, Lever and Ashby boards are read once a day. Roles close to your target titles are added to Matches."
			actions={
				<Button
					type="button"
					variant="outline"
					className="h-11 md:h-9"
					disabled={checking || !boards?.length}
					onClick={checkNow}
				>
					Check now
				</Button>
			}
		>
			<form onSubmit={add} className="grid gap-g8 p-g21">
				<Label htmlFor="board-url">Board link</Label>
				<div className="grid grid-cols-[minmax(0,1fr)_auto] gap-g8">
					<Input
						id="board-url"
						className="h-11 md:h-9"
						placeholder="https://boards.greenhouse.io/company"
						value={url}
						maxLength={2000}
						onChange={(e) => setUrl(e.target.value)}
					/>
					<Button type="submit" className="h-11 md:h-9" disabled={adding}>
						Add
					</Button>
				</div>
				{addError && (
					<p role="alert" className="text-body text-destructive">
						{addError}
					</p>
				)}
			</form>
			{(error || checked) && (
				<p
					role={error ? 'alert' : 'status'}
					className={
						error
							? 'px-g21 py-g13 text-body text-destructive'
							: 'px-g21 py-g13 text-body text-muted-foreground'
					}
				>
					{error || checked}
				</p>
			)}
			{boards && boards.length === 0 && (
				<p className="px-g21 py-g13 text-body text-muted-foreground">No boards yet.</p>
			)}
			{boards && boards.length > 0 && (
				<div className="overflow-x-auto">
					<table className="w-full min-w-[40rem] text-body">
						<thead>
							<tr className="text-left text-muted-foreground text-small">
								<th className="px-g21 py-g8 font-normal">Company</th>
								<th className="px-g8 py-g8 font-normal">Board</th>
								<th className="px-g8 py-g8 text-right font-normal">Open roles</th>
								<th className="px-g8 py-g8 text-right font-normal">Match you</th>
								<th className="px-g8 py-g8 font-normal">Checked</th>
								<th className="px-g21 py-g8" />
							</tr>
						</thead>
						<tbody className="divide-y divide-border">
							{boards.map((b) => (
								<tr key={b.id}>
									<td className="px-g21 py-g5">
										<Input
											aria-label={`Company for ${b.slug}`}
											className="h-11 md:h-9"
											defaultValue={b.company}
											maxLength={120}
											onBlur={(e) => rename(b, e.target.value)}
											onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
										/>
									</td>
									<td className="px-g8">
										<a href={b.url} target="_blank" rel="noreferrer" className="underline">
											{KIND[b.kind]}
										</a>
									</td>
									{b.lastError && b.lastFailedAt ? (
										<td colSpan={2} className="px-g8 text-destructive">
											{`Couldn't read the board on ${md(b.lastFailedAt, timeZone)}`}
										</td>
									) : (
										<>
											<td className="px-g8 text-right tabular-nums">{b.openRoles}</td>
											<td className="px-g8 text-right tabular-nums">{b.matching}</td>
										</>
									)}
									<td className="px-g8 text-muted-foreground">
										{b.lastCheckedAt ? mdt(b.lastCheckedAt, timeZone) : 'Not yet'}
									</td>
									<td className="px-g21 text-right">
										<Button
											type="button"
											variant="ghost"
											className="h-11 md:h-9"
											aria-label={`Remove ${b.company}`}
											onClick={() => remove(b)}
										>
											Remove
										</Button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</SectionCard>
	);
}
