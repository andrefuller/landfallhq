import { cn } from 'cn';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useState } from 'react';
import { NavLink } from 'react-router';
import { useDol } from '@/lib/dol';
import { ImportDot } from '../../features/profile/ImportStatus';
import { Wordmark } from '../brand/Wordmark';
import { type NavItem, navFor, SIDEBAR_BOTTOM } from './nav';

const KEY = 'landfallhq.sidebar';

// Browser storage can be blocked; the sidebar then just opens expanded each visit.
const readExpanded = () => {
	try {
		return localStorage.getItem(KEY) !== 'collapsed';
	} catch {
		return true;
	}
};
const saveExpanded = (expanded: boolean) => {
	try {
		localStorage.setItem(KEY, expanded ? 'expanded' : 'collapsed');
	} catch {}
};

const row =
	'flex h-g34 items-center gap-g13 rounded-md px-g13 text-muted-foreground hover:bg-accent hover:text-foreground';

const Link = ({
	item: { label, to, icon: Icon },
	expanded,
}: {
	item: NavItem;
	expanded: boolean;
}) => (
	<NavLink
		to={to}
		end={to === '/'}
		aria-label={label}
		title={expanded ? undefined : label}
		className={cn(
			row,
			'aria-[current=page]:bg-accent aria-[current=page]:text-foreground',
			!expanded && 'w-g34 justify-center px-0',
		)}
	>
		<span className="relative shrink-0">
			<Icon className="size-5" aria-hidden />
			{to === '/profile' && <ImportDot />}
		</span>
		{expanded && <span className="truncate text-body">{label}</span>}
	</NavLink>
);

export function Sidebar() {
	const [expanded, setExpanded] = useState(readExpanded);
	const { sidebarTop } = navFor(useDol().enabled);
	const toggle = () => {
		saveExpanded(!expanded);
		setExpanded(!expanded);
	};
	const Toggle = expanded ? PanelLeftClose : PanelLeftOpen;
	return (
		<nav
			aria-label="Sidebar"
			className={cn(
				'sticky top-0 hidden h-dvh shrink-0 flex-col gap-g5 border-r py-g21 md:flex',
				expanded ? 'w-52 px-g13' : 'w-14 items-center',
			)}
		>
			<div className={cn('mb-g21 flex items-center justify-center gap-g8', expanded && 'px-g5')}>
				{/* Expanded: the full lockup (its first l is the mark); collapsed: just the app icon. */}
				{expanded ? (
					<Wordmark className="h-7 max-w-full shrink-0 text-foreground" />
				) : (
					<img src="/icons/favicon.svg" alt="LandfallHQ" className="size-8 shrink-0 rounded-lg" />
				)}
			</div>
			{sidebarTop.map((i) => (
				<Link key={i.to} item={i} expanded={expanded} />
			))}
			<div className="flex-1" />
			{SIDEBAR_BOTTOM.map((i) => (
				<Link key={i.to} item={i} expanded={expanded} />
			))}
			<button
				type="button"
				onClick={toggle}
				aria-expanded={expanded}
				aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
				title={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
				className={cn(row, !expanded && 'w-g34 justify-center px-0')}
			>
				<Toggle className="size-5 shrink-0" aria-hidden />
				{expanded && <span className="text-body">Collapse</span>}
			</button>
		</nav>
	);
}
