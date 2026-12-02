import { ChevronLeftIcon, HistoryIcon, PlusIcon, XIcon } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { useAsk } from './AskProvider';
import { ChatView, type ChatViewHandle } from './ChatView';
import { PastChats } from './PastChats';

/**
 * The desktop chat: a 440px panel on the right, below the header and over the page, which stays
 * usable (not a modal). It stays open across page changes (spec §5). Once opened, closing only
 * hides it, so an answer still on its way lands in the chat.
 */
export function AskPanel() {
	const { open } = useAsk();
	const [opened, setOpened] = useState(open);
	if (open && !opened) setOpened(true);
	return opened ? <Panel /> : null;
}

function Panel() {
	const { open, chatId, openAsk, close, question, taken, saved } = useAsk();
	const [view, setView] = useState<'chat' | 'past'>('chat');
	const chat = useRef<ChatViewHandle>(null);
	const handled = useRef(0);
	// The panel sits over the page, so the page under it is where the question is asked from.
	const { pathname, search } = useLocation();

	// A question from the header box goes to the chat on screen.
	useEffect(() => {
		if (!question || question.n === handled.current) return;
		handled.current = question.n;
		setView('chat');
		chat.current?.send(question.text);
		taken();
	}, [question, taken]);

	// Reopening shows the chat as saved now: it may have changed in another tab.
	const wasOpen = useRef(open);
	useEffect(() => {
		if (open && !wasOpen.current) chat.current?.reload();
		wasOpen.current = open;
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			// A dialog over the page, or the header box's menu, takes its own Escape.
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			if (!document.querySelector('[role="dialog"]')) close();
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, [open, close]);

	const newChat = () => {
		openAsk({ chatId: null });
		setView('chat');
	};
	const closeButton = (
		<IconButton label="Close" onClick={close}>
			<XIcon aria-hidden />
		</IconButton>
	);

	return (
		<aside
			aria-label="Ask"
			hidden={!open}
			className={`fixed top-[65px] right-0 bottom-0 z-20 hidden w-[440px] flex-col border-l bg-card shadow-[-12px_0_30px_rgb(15_23_42/0.1)] ${open ? 'md:flex' : ''}`}
		>
			<div hidden={view !== 'chat'} className="flex min-h-0 flex-1 flex-col">
				<ChatView
					ref={chat}
					chatId={chatId}
					page={pathname + search}
					onChatId={saved}
					head={(title) => (
						<Head title={title}>
							<IconButton label="Past chats" onClick={() => setView('past')}>
								<HistoryIcon aria-hidden />
							</IconButton>
							<IconButton label="New chat" onClick={newChat}>
								<PlusIcon aria-hidden />
							</IconButton>
							{closeButton}
						</Head>
					)}
				/>
			</div>
			{view === 'past' && (
				<>
					<Head
						title="Past chats"
						back={
							<IconButton label="Back to the chat" onClick={() => setView('chat')}>
								<ChevronLeftIcon aria-hidden />
							</IconButton>
						}
					>
						{closeButton}
					</Head>
					<PastChats
						onNew={newChat}
						onPick={(id) => {
							openAsk({ chatId: id });
							setView('chat');
						}}
						onDeleted={(id) => id === chatId && openAsk({ chatId: null })}
					/>
				</>
			)}
		</aside>
	);
}

/** The chat header: back (phone, or the panel's past chats), the title, then its buttons. */
export function Head({
	title,
	back,
	children,
}: {
	title: string;
	back?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<div className="flex items-center gap-g5 border-b px-g13 py-g8 md:px-g21">
			{back}
			<h2 className="min-w-0 flex-1 truncate font-heading text-body font-bold">{title}</h2>
			{children}
		</div>
	);
}

export function IconButton({
	label,
	onClick,
	children,
}: {
	label: string;
	onClick(): void;
	children: ReactNode;
}) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="icon"
			aria-label={label}
			title={label}
			onClick={onClick}
			className="size-11 text-muted-foreground"
		>
			{children}
		</Button>
	);
}
