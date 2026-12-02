import { m, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { DolProvider } from '@/lib/dol';
import { useServerTheme } from '@/lib/theme';
import { AskPanel } from '../../features/ask/AskPanel';
import { AskProvider } from '../../features/ask/AskProvider';
import { ReconnectBanner } from '../../features/google/ReconnectBanner';
import { Announcer } from '../../features/moments/announce';
import { ImportPill } from '../../features/profile/ImportStatus';
import { ImportJobProvider } from '../../features/profile/import-job';
import { Wordmark } from '../brand/Wordmark';
import { MenuSheet } from './MenuSheet';
import { PasteBox } from './PasteBox';
import { Sidebar } from './Sidebar';
import { TabBar } from './TabBar';

export function AppShell({ children }: { children: ReactNode }) {
	const { pathname, search } = useLocation();
	const still = useReducedMotion();
	useServerTheme();
	return (
		<DolProvider>
			<ImportJobProvider>
				{/* One polite live region for every moment's announcement. */}
				<Announcer>
					<AskProvider>
						<div className="flex min-h-dvh">
							<Sidebar />
							<div className="flex min-w-0 flex-1 flex-col">
								{/* Sticky on every width, so the phone header and its ☰ never scroll away. */}
								<header className="sticky top-0 z-30 flex min-h-g55 items-center gap-g21 border-b bg-background/90 px-g21 py-g5 backdrop-blur md:px-g34 md:py-g13">
									<Link
										to="/"
										aria-label="landfallHQ, go to Today"
										className="-ml-1 flex min-h-11 items-center rounded-md px-g5 md:hidden"
									>
										<Wordmark className="h-6 text-foreground" />
									</Link>
									<div className="flex-1 md:hidden" />
									<Link
										to="/ask"
										// The chat takes the page it was opened from, for questions about it.
										state={{ from: pathname + search }}
										className="-mr-2 flex min-h-11 items-center gap-g5 rounded-md px-g8 text-body font-medium text-muted-foreground hover:text-foreground md:hidden"
									>
										<span aria-hidden>✦</span>
										Ask
									</Link>
									<MenuSheet />
									<div className="hidden flex-1 md:block">
										<PasteBox />
									</div>
								</header>
								{/* Outside the keyed main, so it is read once per page load, not per route. */}
								<ReconnectBanner />
								<m.main
									// One key for every chat path, so /ask → /ask/:id doesn't remount the chat.
									key={/^\/ask(?:\/|$)/.test(pathname) ? '/ask' : pathname}
									initial={still ? false : { opacity: 0, y: 8 }}
									animate={{ opacity: 1, y: 0 }}
									transition={{ duration: 0.2, ease: 'easeOut' }}
									className="flex-1 px-g21 pt-g34 pb-28 md:px-g34 md:pb-g34"
								>
									{children}
								</m.main>
							</div>
							<TabBar />
							<ImportPill />
						</div>
						{/* The desktop chat panel; the phone opens /ask instead. */}
						<AskPanel />
					</AskProvider>
				</Announcer>
			</ImportJobProvider>
		</DolProvider>
	);
}
