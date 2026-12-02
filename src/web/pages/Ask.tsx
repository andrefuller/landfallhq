import { ChevronLeftIcon, HistoryIcon, PlusIcon } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { Head, IconButton } from '../features/ask/AskPanel';
import { ChatView } from '../features/ask/ChatView';
import { PastChats } from '../features/ask/PastChats';

/**
 * The phone chat (spec §5): full screen, at `/ask` for a new chat and `/ask/:id` for a saved one,
 * with Past chats at `?past=1`, so the back gesture works throughout.
 */
export function Ask() {
	const { id } = useParams();
	const [params] = useSearchParams();
	const navigate = useNavigate();
	const { key, state } = useLocation();
	// The page the chat was opened from (AppShell's Ask link), kept while moving inside the chat.
	const from = (state as { from?: unknown } | null)?.from;
	const page = typeof from === 'string' ? from : undefined;
	const keep = { state };
	const chatId = id && /^\d+$/.test(id) ? Number(id) : null;
	const past = params.has('past');
	// Opened straight from a link, there is no page to go back to: go to Today.
	const back = () => (key === 'default' ? navigate(past ? '/ask' : '/') : navigate(-1));
	const open = (to: string) => navigate(to, { replace: past, ...keep });
	const backButton = (
		<IconButton label="Back" onClick={back}>
			<ChevronLeftIcon aria-hidden />
		</IconButton>
	);

	// A portal: the page's animated wrapper would otherwise pin `fixed` to itself.
	return createPortal(
		<section
			aria-label="Ask"
			className="fixed inset-0 z-40 flex flex-col bg-background pt-[env(safe-area-inset-top)]"
		>
			<div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
				{past ? (
					<>
						<Head title="Past chats" back={backButton} />
						<PastChats onNew={() => open('/ask')} onPick={(c) => open(`/ask/${c}`)} />
					</>
				) : (
					<ChatView
						chatId={chatId}
						suggestions
						page={page}
						onChatId={(c) => navigate(`/ask/${c}`, { replace: true, ...keep })}
						head={(title) => (
							<Head title={title} back={backButton}>
								<IconButton
									label="Past chats"
									onClick={() =>
										navigate(`${chatId === null ? '/ask' : `/ask/${chatId}`}?past=1`, keep)
									}
								>
									<HistoryIcon aria-hidden />
								</IconButton>
								<IconButton label="New chat" onClick={() => navigate('/ask', keep)}>
									<PlusIcon aria-hidden />
								</IconButton>
							</Head>
						)}
					/>
				)}
			</div>
		</section>,
		document.body,
	);
}
