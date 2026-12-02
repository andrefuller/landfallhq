import { createContext, type ReactNode, useCallback, useContext, useState } from 'react';

const Say = createContext<(text: string) => void>(() => {});

/**
 * The app's one polite live region for moments (spec §5). Mounted once in AppShell; each new
 * message replaces the last, re-keyed so the same words are read again.
 */
export function Announcer({ children }: { children: ReactNode }) {
	const [said, setSaid] = useState({ text: '', n: 0 });
	const say = useCallback((text: string) => setSaid((s) => ({ text, n: s.n + 1 })), []);
	return (
		<Say.Provider value={say}>
			{children}
			<div aria-live="polite" role="status" data-testid="announcer" className="sr-only">
				{said.text && <span key={said.n}>{said.text}</span>}
			</div>
		</Say.Provider>
	);
}

/** Speaks text in the Announcer's live region; does nothing outside one. */
export const useAnnounce = () => useContext(Say);
