import { cn } from 'cn';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { LoadError, Loading } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useCanHover } from '@/lib/use-can-hover';
import type { ChatSummary } from '../../../shared/ask';
import { dateIn, todayIn } from '../../../shared/dates';
import { useSwipe } from '../matches/useSwipe';
import { useAskSettings } from './use-ask-settings';

/**
 * Saved chats, newest first: New chat, then Today and Earlier by the last message, in the DOL
 * time zone (spec §5). Delete shows on hover and focus, or after a swipe left on a touch screen.
 */
export function PastChats({
	onPick,
	onNew,
	onDeleted,
}: {
	onPick(id: number): void;
	onNew(): void;
	onDeleted?(id: number): void;
}) {
	const settings = useAskSettings();
	const [chats, setChats] = useState<ChatSummary[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);

	const load = () => {
		setFailed(false);
		api.get<{ chats: ChatSummary[] }>('/api/ask/chats').then(
			(r) => setChats(r.chats),
			() => setFailed(true),
		);
	};
	// Loads once on mount.
	useEffect(load, []);

	const remove = async (c: ChatSummary) => {
		setProblem(null);
		try {
			await api.send('DELETE', `/api/ask/chats/${c.id}`);
			setChats((cs) => cs?.filter((x) => x.id !== c.id) ?? null);
			onDeleted?.(c.id);
		} catch {
			setProblem(`Couldn't delete "${c.title}". Try again.`);
		}
	};

	// Without the settings (they failed to load), the browser's own zone is the next best.
	const tz = settings?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
	const today = todayIn(tz);
	const dayOf = (ms: number) => dateIn(new Date(ms).toISOString(), tz);
	const shortDay = (ms: number) =>
		new Date(ms).toLocaleDateString('en-US', {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			timeZone: tz,
		});
	const ready = chats && settings !== undefined;
	const groups = ready
		? [
				{ name: 'Today', rows: chats.filter((c) => dayOf(c.updatedAt) === today), dated: false },
				{ name: 'Earlier', rows: chats.filter((c) => dayOf(c.updatedAt) !== today), dated: true },
			]
		: [];

	return (
		<div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
			<div className="p-g21 pb-g8">
				<Button type="button" className="h-11 w-full" onClick={onNew}>
					<PlusIcon aria-hidden />
					New chat
				</Button>
			</div>
			{problem && (
				<p role="alert" className="px-g21 py-g8 text-body text-destructive">
					{problem}
				</p>
			)}
			{failed ? (
				<div className="px-g21 py-g8">
					<LoadError what="past chats" onRetry={load} />
				</div>
			) : !ready ? (
				<div className="px-g21 py-g8">
					<Loading />
				</div>
			) : chats.length === 0 ? (
				<p className="px-g21 py-g8 text-body text-muted-foreground">No saved chats yet.</p>
			) : (
				groups.map(
					(g) =>
						g.rows.length > 0 && (
							<Group key={g.name} name={g.name}>
								{g.rows.map((c) => (
									<Row
										key={c.id}
										c={c}
										meta={
											g.dated ? `${shortDay(c.updatedAt)} · ${c.firstQuestion}` : c.firstQuestion
										}
										onPick={() => onPick(c.id)}
										onDelete={() => remove(c)}
									/>
								))}
							</Group>
						),
				)
			)}
		</div>
	);
}

function Group({ name, children }: { name: string; children: ReactNode }) {
	const id = useId();
	return (
		<section>
			<h3
				id={id}
				className="px-g21 pt-g13 pb-g5 font-heading text-small font-semibold tracking-wide text-muted-foreground uppercase"
			>
				{name}
			</h3>
			<ul aria-labelledby={id}>{children}</ul>
		</section>
	);
}

function Row({
	c,
	meta,
	onPick,
	onDelete,
}: {
	c: ChatSummary;
	meta: string;
	onPick(): void;
	onDelete(): void;
}) {
	const canHover = useCanHover();
	const [revealed, setRevealed] = useState(false);
	const { ref, dx } = useSwipe({
		onLeft: () => setRevealed(true),
		onRight: revealed ? () => setRevealed(false) : undefined,
	});
	return (
		<li
			ref={ref}
			data-revealed={revealed || undefined}
			className="group relative flex touch-pan-y touch-pinch-zoom items-center overflow-hidden border-b"
		>
			<button
				type="button"
				onClick={onPick}
				style={{ transform: dx ? `translateX(${dx}px)` : undefined }}
				className="min-h-11 min-w-0 flex-1 px-g21 py-g8 text-left hover:bg-accent"
			>
				<span className="block truncate font-semibold">{c.title}</span>
				<span className="block truncate text-small text-muted-foreground">{meta}</span>
			</button>
			<Button
				type="button"
				variant={revealed ? 'destructive' : 'ghost'}
				aria-label={`Delete ${c.title}`}
				onClick={onDelete}
				className={cn(
					'mr-g8 h-11 shrink-0',
					revealed
						? 'px-g21'
						: canHover
							? 'w-11 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
							: 'sr-only focus-visible:not-sr-only',
				)}
			>
				{revealed ? 'Delete' : <Trash2Icon aria-hidden />}
			</Button>
		</li>
	);
}
