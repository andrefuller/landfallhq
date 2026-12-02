import { Menu } from 'lucide-react';
import { useState } from 'react';
import { NavLink } from 'react-router';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useDol } from '@/lib/dol';
import { ImportDot, ImportNavNote } from '../../features/profile/ImportStatus';
import { navFor } from './nav';

/** The ☰ in the phone header: the pages that don't fit in the tab bar. */
export function MenuSheet() {
	const [open, setOpen] = useState(false);
	const { more } = navFor(useDol().enabled);
	return (
		<>
			<button
				type="button"
				aria-label="Menu"
				onClick={() => setOpen(true)}
				className="relative -mr-2 grid size-11 place-items-center rounded-md text-muted-foreground hover:text-foreground md:hidden"
			>
				<Menu className="size-5" aria-hidden />
				<ImportDot />
			</button>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent side="right" className="w-72 pb-g34">
					<SheetHeader>
						<SheetTitle>Menu</SheetTitle>
					</SheetHeader>
					<nav aria-label="Menu" className="px-g21">
						<ul className="grid gap-g5">
							{more.map(({ label, to, icon: Icon }) => (
								<li key={to}>
									<NavLink
										to={to}
										onClick={() => setOpen(false)}
										className="flex min-h-11 items-center gap-g13 rounded-lg px-g13 hover:bg-accent aria-[current=page]:bg-accent"
									>
										<Icon className="size-5 text-muted-foreground" aria-hidden />
										{label}
										{to === '/profile' && <ImportNavNote />}
									</NavLink>
								</li>
							))}
						</ul>
					</nav>
				</SheetContent>
			</Sheet>
		</>
	);
}
