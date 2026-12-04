import { ChevronDownIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { BlurSwap } from '@/components/blur-swap';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { WorkingLabel } from '@/components/working-label';
import type { JobListItem, StatusRow } from '../../../shared/api';

/**
 * The menu's order: the status right after the job's (by position) first when it is an open one,
 * the other open statuses, then the end statuses after a divider. A closed job promotes nothing.
 * Hidden ones and the job's own are left out.
 */
export function menuOrder(statuses: StatusRow[], current: StatusRow) {
	const visible = statuses.filter((s) => !s.hidden).sort((a, b) => a.position - b.position);
	// A closed job has no likely next step: nothing is promoted.
	const next = current.isEnd ? undefined : visible.find((s) => s.position > current.position);
	const others = visible.filter((s) => s.id !== current.id);
	let open = others.filter((s) => !s.isEnd);
	if (next && !next.isEnd) open = [next, ...open.filter((s) => s.id !== next.id)];
	return { open, end: others.filter((s) => s.isEnd) };
}

export function StatusMenu({
	job,
	statuses,
	onChoose,
	className,
	icon,
	pending = false,
	saving = false,
	size = 'default',
}: {
	job: JobListItem;
	statuses: StatusRow[];
	onChoose: (status: StatusRow) => void;
	/** Extra classes for the button, e.g. the Offer tone while the offer moment plays. */
	className?: string;
	/** Drawn before the label, e.g. the offer moment's flag. */
	icon?: ReactNode;
	/** A move is in flight: the button is disabled and says so. */
	pending?: boolean;
	/** A move shown early is saving: the button is disabled but keeps its (new) label. */
	saving?: boolean;
	/** A pipeline row's button is a big target on every screen; elsewhere it is smaller on desktop. */
	size?: 'row' | 'default';
}) {
	const { open, end } = menuOrder(statuses, job.status);
	const item = (s: StatusRow) => (
		<DropdownMenuItem key={s.id} className="min-h-11 md:min-h-8" onSelect={() => onChoose(s)}>
			{s.label}
		</DropdownMenuItem>
	);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					className={`h-11 shrink-0 transition-colors duration-200 ease-out ${size === 'row' ? 'min-w-36' : 'md:h-9'} ${className ?? ''}`}
					aria-label={`Change status for ${job.title}`}
					disabled={pending || saving}
					aria-busy={pending || saving || undefined}
				>
					{/* The label blur-crossfades as it changes; not while a moment plays its own steps. */}
					<BlurSwap swapKey={pending ? 'moving' : job.status.label} quiet={!!icon}>
						{pending ? (
							<WorkingLabel>Moving…</WorkingLabel>
						) : (
							<>
								{icon}
								{job.status.label}
							</>
						)}
					</BlurSwap>
					{!pending && <ChevronDownIcon aria-hidden />}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{open.map(item)}
				{open.length > 0 && end.length > 0 && <DropdownMenuSeparator />}
				{end.map(item)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
