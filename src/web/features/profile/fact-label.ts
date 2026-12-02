import type { FactDraft, FactRow } from '../../../shared/api';

/** A fact's dates as "2020–present", or '' when it has none. */
export const years = (f: FactRow) => {
	if (!f.startYear && !f.endYear && !f.isCurrent) return '';
	return `${f.startYear ?? ''}–${f.isCurrent ? 'present' : (f.endYear ?? '')}`;
};

/** One line naming a fact, for lists and button labels. */
export const factLabel = (f: FactRow | FactDraft) =>
	f.kind === 'role' || f.kind === 'education' || f.kind === 'project'
		? [f.title, f.company].filter(Boolean).join(' · ') || f.text || f.kind
		: f.text || f.kind;
