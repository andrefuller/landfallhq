import { BadgeCheckIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { EditDot, FACT_EDIT } from '@/components/edit-dot';
import { Button } from '@/components/ui/button';
import type { FactRow } from '../../../shared/api';

export type Handlers = {
	onEdit: (f: FactRow) => void;
	onDelete: (f: FactRow) => void;
	/** A summary or headline: make it the one on resumes. */
	onUseOnResumes?: (f: FactRow) => void;
};

/** Edit and Delete, named for the fact; Use on resumes first for a summary or headline not in use. */
export const editDelete = (fact: FactRow, { onEdit, onDelete, onUseOnResumes }: Handlers) => [
	...(onUseOnResumes && !fact.base && (fact.kind === 'summary' || fact.kind === 'headline')
		? [{ label: 'Use on resumes', icon: BadgeCheckIcon, onSelect: () => onUseOnResumes(fact) }]
		: []),
	{ label: 'Edit', icon: PencilIcon, onSelect: () => onEdit(fact) },
	{ label: 'Delete', icon: Trash2Icon, destructive: true, onSelect: () => onDelete(fact) },
];

export const OnResume = () => (
	<span className="shrink-0 rounded-full bg-primary/10 px-g8 py-g3 text-primary text-small">
		On resume
	</span>
);
/** A role printed only when tailoring finds it helps the job. */
export const WhenRelevant = () => (
	<span className="shrink-0 rounded-full border border-primary/40 px-g8 py-g3 text-primary text-small">
		When relevant
	</span>
);
export const Swap = () => (
	<span className="shrink-0 rounded-full border border-border px-g8 py-g3 text-muted-foreground text-small">
		Swap-in candidate
	</span>
);

export const dot = (f: FactRow) => f.source === 'manual' && <EditDot text={FACT_EDIT} />;

export const AddButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
	<Button
		variant="outline"
		size="sm"
		className="h-11 max-md:w-11 max-md:px-0 md:h-8"
		aria-label={label}
		onClick={onClick}
	>
		<PlusIcon aria-hidden />
		<span className="hidden md:inline">Add</span>
	</Button>
);
