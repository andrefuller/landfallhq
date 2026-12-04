import { ChevronDownIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { WorkingLabel } from '@/components/working-label';
import type { JobListItem, StatusRow } from '../../../shared/api';

export function StatusMenu({
	job,
	statuses,
	onChoose,
	className,
	icon,
	pending = false,
	saving = false,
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
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					className={`h-11 shrink-0 transition-colors duration-200 ease-out md:h-9 ${className ?? ''}`}
					aria-label={`Change status for ${job.title}`}
					disabled={pending || saving}
					aria-busy={pending || saving || undefined}
				>
					{pending ? (
						<WorkingLabel>Moving…</WorkingLabel>
					) : (
						<>
							{icon}
							{job.status.label}
							<ChevronDownIcon aria-hidden />
						</>
					)}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{statuses
					.filter((s) => !s.hidden && s.id !== job.statusId)
					.map((s) => (
						<DropdownMenuItem
							key={s.id}
							className="min-h-11 md:min-h-8"
							onSelect={() => onChoose(s)}
						>
							{s.label}
						</DropdownMenuItem>
					))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
