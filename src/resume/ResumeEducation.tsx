import type { ResumeEducation as EducationEntry } from '../shared/resume.js';
import { ResumeSection } from './ResumeSection.js';

interface ResumeEducationProps {
	entries: EducationEntry[];
}

export function ResumeEducation({ entries }: ResumeEducationProps) {
	return (
		<ResumeSection title="Education">
			<ul className="resume-education-list">
				{entries.map((entry) => (
					<li key={entry.institution} className="resume-education-entry">
						<div className="resume-education-header">
							<h3 className="resume-education-institution">{entry.institution}</h3>
							{entry.period && <span className="resume-education-period">{entry.period}</span>}
						</div>
						<p className="resume-education-degree">
							{entry.degree}
							{entry.location ? ` · ${entry.location}` : ''}
						</p>
					</li>
				))}
			</ul>
		</ResumeSection>
	);
}
