import { Plus } from 'lucide-react';
import { useState } from 'react';
import { NavLink } from 'react-router';
import { useDol } from '@/lib/dol';
import { PasteDialog } from '../../features/paste/PasteDialog';
import { type NavItem, navFor, TABS_LEFT } from './nav';

const tab =
	'flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-g3 text-small text-muted-foreground aria-[current=page]:text-foreground';

const Tab = ({ label, to, icon: Icon }: NavItem) => (
	<NavLink to={to} end={to === '/'} className={tab}>
		<Icon className="size-5" aria-hidden />
		{label}
	</NavLink>
);

/** The phone tab bar: two tabs, Add a job in the centre, two tabs. The rest is under ☰. */
export function TabBar() {
	const [adding, setAdding] = useState(false);
	const { tabsRight } = navFor(useDol().enabled);
	return (
		<>
			<nav
				aria-label="Tabs"
				className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 flex h-16 items-center rounded-2xl border bg-card/90 px-g5 shadow-lg backdrop-blur md:hidden"
			>
				{TABS_LEFT.map((i) => (
					<Tab key={i.to} {...i} />
				))}
				<div className="flex flex-1 justify-center">
					<button
						type="button"
						aria-label="Add a job"
						onClick={() => setAdding(true)}
						className="-mt-7 grid size-12 place-items-center rounded-xl bg-primary text-primary-foreground shadow-lg"
					>
						<Plus className="size-6" aria-hidden />
					</button>
				</div>
				{tabsRight.map((i) => (
					<Tab key={i.to} {...i} />
				))}
			</nav>
			<PasteDialog open={adding} initial="" onOpenChange={setAdding} />
		</>
	);
}
