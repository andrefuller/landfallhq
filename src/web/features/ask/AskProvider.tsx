import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react';

export type Ask = {
	open: boolean;
	chatId: number | null;
	/** Opens the panel. A question goes to the open chat, or starts one when the panel was closed. `chatId: null` starts a new chat. */
	openAsk(o?: { question?: string; chatId?: number | null }): void;
	close(): void;
};
type State = {
	open: boolean;
	chatId: number | null;
	question: { text: string; n: number } | null;
	/** Counts questions, so each one is told apart from the last even after it is taken. */
	asked: number;
};
/**
 * Plus the question waiting for the panel, which `taken` clears once sent, and `saved`, which
 * names the new chat once its first answer is in without opening the panel.
 */
type Inner = Ask & { question: State['question']; taken(): void; saved(chatId: number): void };

const AskContext = createContext<Inner | null>(null);

/** The desktop chat panel's state: open or not, and which chat. Kept in memory, so a reload closes it. */
export function AskProvider({ children }: { children: ReactNode }) {
	const [s, setS] = useState<State>({
		open: false,
		chatId: null,
		question: null,
		asked: 0,
	});
	const openAsk = useCallback<Ask['openAsk']>(
		(o = {}) =>
			setS((p) => ({
				open: true,
				// A question asked with the panel closed starts a new chat (spec §4).
				chatId:
					o.chatId !== undefined ? o.chatId : !p.open && o.question !== undefined ? null : p.chatId,
				question: o.question === undefined ? p.question : { text: o.question, n: p.asked + 1 },
				asked: o.question === undefined ? p.asked : p.asked + 1,
			})),
		[],
	);
	const close = useCallback(() => setS((p) => ({ ...p, open: false })), []);
	const taken = useCallback(() => setS((p) => ({ ...p, question: null })), []);
	const saved = useCallback((chatId: number) => setS((p) => ({ ...p, chatId })), []);
	const value = useMemo(
		() => ({ ...s, openAsk, close, taken, saved }),
		[s, openAsk, close, taken, saved],
	);
	return <AskContext.Provider value={value}>{children}</AskContext.Provider>;
}

/** The panel's state and controls. Only inside AskProvider. */
export function useAsk(): Inner {
	const ask = useContext(AskContext);
	if (!ask) throw new Error('useAsk outside AskProvider');
	return ask;
}
