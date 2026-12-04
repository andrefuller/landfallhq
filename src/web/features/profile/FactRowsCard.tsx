import { RowActions } from '@/components/row-actions';
import { SectionCard } from '@/components/section-card';
import type { FactRow } from '../../../shared/api';
import { AddButton, dot, editDelete, Fact, type Handlers, OnResume } from './fact-card-parts';
import { factLabel, years } from './fact-label';

/** Education, Projects, and Summary and headline: one row per fact. */
export function FactRowsCard({
	title,
	info,
	rows,
	addLabel,
	onAdd,
	menu,
	showKind,
	...handlers
}: {
	title: string;
	info?: string;
	rows: FactRow[];
	addLabel?: string;
	onAdd?: () => void;
	/** A header menu in place of the single Add button. */
	menu?: React.ReactNode;
	/** Name each row's kind, for a card that mixes two. */
	showKind?: boolean;
} & Handlers) {
	return (
		<SectionCard
			title={title}
			info={info}
			actions={
				menu ?? (addLabel && onAdd ? <AddButton label={addLabel} onClick={onAdd} /> : undefined)
			}
		>
			{rows.map((f) => (
				<Fact key={f.id} id={f.id} className="group flex items-start gap-g8 px-g21 py-g13">
					<span className="min-w-0 flex-1">
						{showKind && (
							<span className="block text-muted-foreground text-small capitalize">{f.kind}</span>
						)}
						<span className="block text-body">{factLabel(f)}</span>
						{f.kind !== 'skill' && f.text && factLabel(f) !== f.text && (
							<span className="block text-muted-foreground text-body">{f.text}</span>
						)}
						{f.location && (
							<span className="block text-muted-foreground text-small">{f.location}</span>
						)}
						{years(f) && <span className="block text-muted-foreground text-small">{years(f)}</span>}
					</span>
					{dot(f)}
					{f.base && <OnResume />}
					<RowActions name={factLabel(f)} actions={editDelete(f, handlers)} />
				</Fact>
			))}
		</SectionCard>
	);
}
