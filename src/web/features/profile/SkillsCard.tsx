import { RowActions } from '@/components/row-actions';
import { SectionCard } from '@/components/section-card';
import type { FactRow } from '../../../shared/api';
import { AddButton, dot, editDelete, Fact, type Handlers, OnResume } from './fact-card-parts';
import { factLabel } from './fact-label';

export function SkillsCard({
	skills,
	onAdd,
	...handlers
}: { skills: FactRow[]; onAdd: () => void } & Handlers) {
	// Groups in first-seen order; skills with no group go last under "Other skills".
	const groups = new Map<string, FactRow[]>();
	for (const f of skills) {
		const key = f.groupLabel?.trim() || '';
		groups.set(key, [...(groups.get(key) ?? []), f]);
	}
	const ordered = [...groups].sort(([a], [b]) => Number(a === '') - Number(b === ''));
	return (
		<SectionCard
			title="Skills"
			info="Fit scores and prep briefs check these against a job."
			actions={<AddButton label="Add skill" onClick={onAdd} />}
		>
			{ordered.map(([label, rows]) => (
				<div key={label} className="px-g21 py-g13">
					<h3 className="mb-g8 font-medium text-muted-foreground text-small">
						{label || 'Other skills'}
					</h3>
					<ul className="flex flex-wrap gap-g8">
						{rows.map((f) => (
							<Fact
								key={f.id}
								id={f.id}
								as="li"
								className="group flex items-center gap-g5 rounded-full border border-border bg-background py-g3 pr-g3 pl-g13 text-body"
							>
								{f.text}
								{dot(f)}
								{f.base && <OnResume />}
								<RowActions name={factLabel(f)} compact actions={editDelete(f, handlers)} />
							</Fact>
						))}
					</ul>
				</div>
			))}
		</SectionCard>
	);
}
