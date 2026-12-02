import { ArrowUpIcon } from 'lucide-react';
import {
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from 'react';
import { Link } from 'react-router';
import { LoadError, Loading } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import { useDol } from '@/lib/dol';
import { composing } from '@/lib/keys';
import type { AiProvider } from '../../../shared/ai';
import { PROVIDER_NAMES } from '../../../shared/ai-values';
import {
	type ChatDetail,
	type ChatError,
	type ChatMessage,
	chatTitle,
	MAX_QUESTION,
} from '../../../shared/ask';
import { useAnnounce } from '../moments/announce';
import { AnswerText } from './AnswerText';
import { useAskSettings } from './use-ask-settings';

const SUGGESTIONS = ['DOL left this week?', 'Quiet 2+ weeks?'];
const DOL_SUGGESTION = SUGGESTIONS[0];

/** The copy for an answer that failed, and whether it points at Settings → AI. */
export function errorCopy(
	error: ChatError,
	provider?: AiProvider,
): { text: string; settingsLink: boolean } {
	if (error === 'unchecked')
		return { text: "Couldn't check this answer against your data.", settingsLink: false };
	if (error === 'ai_no_tools')
		return {
			text: "This model couldn't look things up. Pick another in Settings → AI.",
			settingsLink: true,
		};
	return (
		aiErrorMessage({ code: error, body: { provider } }) ?? {
			text: "Couldn't answer this. Try again.",
			settingsLink: false,
		}
	);
}

/** Why a question didn't reach the server (not an AI error: those come back saved). */
function sendProblem(e: unknown): string {
	if (e instanceof ApiError && e.code === 'busy') return 'Still answering your last question.';
	if (e instanceof ApiError && e.status === 404) return 'This chat was deleted. Start a new one.';
	return "Couldn't send that. Try again.";
}

export type ChatViewHandle = {
	send(question: string): void;
	/** Loads the chat again in place, for changes made in another tab. Skipped while answering. */
	reload(): void;
};

/** How often a chat the server is still answering elsewhere is checked again. */
export const STILL_ANSWERING_POLL = 3000;

type Load = 'ok' | 'loading' | 'error' | 'gone';
/** The question on its way (null for a retry), shown until the answer arrives. */
type Pending = { question: string | null };

/**
 * One chat: messages, source chips, the composer and its footer (spec §5). Used by the desktop
 * panel and the phone screen; `head` draws their own header with the chat's title.
 */
export function ChatView({
	chatId,
	onChatId,
	head,
	suggestions = false,
	page,
	ref,
}: {
	chatId: number | null;
	/** Called with the new chat's id once its first answer is saved. */
	onChatId(id: number): void;
	head?: (title: string) => ReactNode;
	suggestions?: boolean;
	/** The app page the chat is asked from (path and query), sent so the answer can use it. */
	page?: string;
	ref?: Ref<ChatViewHandle>;
}) {
	const say = useAnnounce();
	const dol = useDol().enabled;
	const settings = useAskSettings();
	const [detail, setDetail] = useState<ChatDetail | null>(null);
	const [load, setLoad] = useState<Load>('ok');
	const [pending, setPending] = useState<Pending | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [draft, setDraft] = useState('');
	/** The chat on screen; a reply for any other is dropped. */
	const shown = useRef<number | null>(null);
	/** Bumped on every switch of chat, so a late reply knows it is stale. */
	const gen = useRef(0);
	const busy = useRef(false);
	const scroller = useRef<HTMLDivElement>(null);
	const latest = useRef({ onChatId, provider: settings?.provider, page });
	latest.current = { onChatId, provider: settings?.provider, page };

	/** Loads the chat. With `sent`, a question whose send failed: back to the draft unless saved. */
	const fetchChat = useCallback((id: number, sent?: string) => {
		const g = gen.current;
		const giveBack = () => sent && setDraft((d) => d || sent);
		setLoad('loading');
		api.get<ChatDetail>(`/api/ask/chats/${id}`).then(
			(d) => {
				if (g !== gen.current) return;
				setDetail(d);
				setLoad('ok');
				const last = d.messages.at(-1);
				if (!(last?.role === 'user' && last.text === sent)) giveBack();
			},
			(e) => {
				if (g !== gen.current) return;
				setLoad(e instanceof ApiError && e.status === 404 ? 'gone' : 'error');
				giveBack();
			},
		);
	}, []);

	/** Loads the chat on screen again without the loading state; only a deletion is shown. */
	const reload = useCallback(() => {
		const id = shown.current;
		if (id === null || busy.current) return;
		const g = gen.current;
		api.get<ChatDetail>(`/api/ask/chats/${id}`).then(
			(d) => {
				if (g !== gen.current) return;
				setDetail(d);
				setLoad('ok');
			},
			(e) => {
				if (g !== gen.current || !(e instanceof ApiError && e.status === 404)) return;
				setDetail(null);
				setLoad('gone');
			},
		);
	}, []);

	useEffect(() => {
		if (chatId === shown.current) return;
		gen.current++;
		shown.current = chatId;
		busy.current = false;
		setPending(null);
		setProblem(null);
		setDetail(null);
		if (chatId === null) setLoad('ok');
		else fetchChat(chatId);
	}, [chatId, fetchChat]);
	// A reply after the view is gone is dropped.
	useEffect(
		() => () => {
			gen.current++;
		},
		[],
	);

	/** Runs one request that ends in a saved answer, with the waiting state around it. */
	const run = useCallback(
		async (p: Pending, call: () => Promise<ChatDetail>) => {
			if (busy.current) {
				if (p.question) setDraft(p.question);
				return;
			}
			busy.current = true;
			// Drops a load still under way, so it can't replace the answer.
			const g = ++gen.current;
			const wasNew = shown.current === null;
			setPending(p);
			setProblem(null);
			setDraft('');
			try {
				const d = await call();
				if (g !== gen.current) return;
				shown.current = d.id;
				setDetail(d);
				const last = d.messages.at(-1);
				say(last?.error ? errorCopy(last.error, latest.current.provider).text : 'Answer ready.');
				if (wasNew) latest.current.onChatId(d.id);
			} catch (e) {
				if (g !== gen.current) return;
				setProblem(sendProblem(e));
				// The server may have saved the question before failing: show the chat as saved, with
				// Try again on a question left without an answer. Busy means it saved nothing.
				const id = shown.current;
				if (id !== null && !(e instanceof ApiError && e.code === 'busy'))
					fetchChat(id, p.question ?? undefined);
				else if (p.question) setDraft(p.question);
			} finally {
				if (g === gen.current) {
					busy.current = false;
					setPending(null);
				}
			}
		},
		[say, fetchChat],
	);

	const send = useCallback(
		(text: string) => {
			const question = text.trim();
			if (!question) return;
			const id = shown.current;
			const body = { question, page: latest.current.page };
			void run({ question }, () =>
				id === null
					? api.send<ChatDetail>('POST', '/api/ask/chats', body)
					: api.send<ChatDetail>('POST', `/api/ask/chats/${id}/messages`, body),
			);
		},
		[run],
	);
	const retry = () => {
		const id = shown.current;
		const { page } = latest.current;
		if (id !== null)
			void run({ question: null }, () =>
				api.send<ChatDetail>('POST', `/api/ask/chats/${id}/retry`, page ? { page } : undefined),
			);
	};
	useImperativeHandle(ref, () => ({ send, reload }), [send, reload]);

	const messages = detail?.messages ?? [];
	const count = messages.length + (pending ? 1 : 0);
	// Keep the newest message in view.
	useEffect(() => {
		const el = scroller.current;
		if (el && count) el.scrollTop = el.scrollHeight;
	}, [count]);

	const title = detail?.title ?? (pending?.question ? chatTitle(pending.question) : 'New chat');
	const lastIndex = messages.length - 1;
	const stranded = !pending && load === 'ok' && messages.at(-1)?.role === 'user';
	// Another tab, or a request whose reply was lost, is still answering: wait for it.
	const elsewhere = stranded && !!detail?.answering;
	const unanswered = stranded && !elsewhere;
	useEffect(() => {
		if (!elsewhere) return;
		const t = setInterval(reload, STILL_ANSWERING_POLL);
		return () => clearInterval(t);
	}, [elsewhere, reload]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			{head?.(title)}
			<div ref={scroller} className="flex min-h-0 flex-1 flex-col gap-g13 overflow-y-auto p-g21">
				{load === 'loading' && <Loading />}
				{load === 'error' && chatId !== null && (
					<LoadError what="this chat" onRetry={() => fetchChat(chatId)} />
				)}
				{load === 'gone' && (
					<p className="text-body text-muted-foreground">This chat was deleted.</p>
				)}
				{messages.map((m, i) =>
					m.role === 'user' ? (
						<Question key={m.id} text={m.text} />
					) : // While retrying, the waiting line takes the failed answer's place.
					pending && i === lastIndex ? null : (
						<Answer
							key={m.id}
							m={m}
							provider={settings?.provider}
							onRetry={i === lastIndex && m.error && !pending ? retry : undefined}
						/>
					),
				)}
				{unanswered && (
					<div className="flex flex-wrap items-center gap-g13 text-body">
						<p className="text-muted-foreground">This question wasn't answered.</p>
						<Button type="button" variant="outline" className="h-11 md:h-8" onClick={retry}>
							Try again
						</Button>
					</div>
				)}
				{elsewhere && (
					<p className="text-body text-muted-foreground">Still answering this question…</p>
				)}
				{pending?.question && <Question text={pending.question} />}
				{pending && <p className="text-body text-muted-foreground">Looking through your search…</p>}
			</div>
			<form
				className="border-t px-g21 pt-g13 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
				onSubmit={(e) => {
					e.preventDefault();
					send(draft);
				}}
			>
				{suggestions && count === 0 && load === 'ok' && (
					<div className="mb-g8 flex flex-wrap gap-g5">
						{SUGGESTIONS.filter((s) => dol || s !== DOL_SUGGESTION).map((s) => (
							<button
								key={s}
								type="button"
								onClick={() => send(s)}
								className="min-h-11 rounded-full border border-dashed px-g13 text-body text-muted-foreground hover:text-foreground"
							>
								{s}
							</button>
						))}
					</div>
				)}
				{problem && (
					<p role="alert" className="mb-g8 text-body text-destructive">
						{problem}
					</p>
				)}
				<div className="flex items-end gap-g8">
					<Textarea
						aria-label="Ask about your search"
						placeholder="Ask about your search…"
						rows={1}
						maxLength={MAX_QUESTION}
						value={draft}
						disabled={!!pending}
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => {
							// Enter sends; Shift+Enter (and Enter while composing an IME word) adds a line.
							if (e.key !== 'Enter' || e.shiftKey || composing(e)) return;
							e.preventDefault();
							send(draft);
						}}
						className="max-h-40 min-h-11 resize-none rounded-xl bg-background py-g8 md:min-h-10"
					/>
					<Button
						type="submit"
						size="icon"
						aria-label="Send"
						disabled={!!pending || !draft.trim()}
						className="size-11 rounded-xl md:size-10"
					>
						<ArrowUpIcon aria-hidden />
					</Button>
				</div>
				{settings && (
					<p className="mt-g5 text-small text-muted-foreground">
						Answers use your jobs, rounds, tasks, {dol && 'DOL '}and offers, through{' '}
						{PROVIDER_NAMES[settings.provider]}. Never your email bodies. Change it in{' '}
						<Link to="/settings/ai" className="underline underline-offset-2">
							Settings → AI
						</Link>
						.
					</p>
				)}
			</form>
		</div>
	);
}

function Question({ text }: { text: string }) {
	return (
		<p className="max-w-[85%] self-end rounded-2xl rounded-br-sm bg-primary px-g13 py-g8 text-body whitespace-pre-wrap text-primary-foreground [overflow-wrap:anywhere]">
			{text}
		</p>
	);
}

const chip =
	'inline-flex min-h-11 items-center rounded-full border px-g13 text-small md:min-h-7 md:px-g8';

function Answer({
	m,
	provider,
	onRetry,
}: {
	m: ChatMessage;
	provider?: AiProvider;
	onRetry?: () => void;
}) {
	const failed = m.error ? errorCopy(m.error, provider) : null;
	return (
		<div className="text-body">
			{failed ? (
				<div className="flex flex-wrap items-center gap-g13">
					{failed.settingsLink ? (
						<Link to="/settings/ai" className="text-destructive underline underline-offset-2">
							{failed.text}
						</Link>
					) : (
						<p className="text-destructive">{failed.text}</p>
					)}
					{onRetry && (
						<Button type="button" variant="outline" className="h-11 md:h-8" onClick={onRetry}>
							Try again
						</Button>
					)}
				</div>
			) : (
				<AnswerText text={m.text} />
			)}
			{m.sources.length > 0 && (
				<ul aria-label="Sources" className="mt-g8 flex flex-wrap gap-g5">
					{m.sources.map((s, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the same source can repeat
						<li key={`${s.kind}-${s.id}-${i}`}>
							{s.href ? (
								<Link to={s.href} className={`${chip} hover:bg-accent`}>
									{s.label}
								</Link>
							) : (
								<span className={`${chip} text-muted-foreground`}>{s.label}</span>
							)}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
