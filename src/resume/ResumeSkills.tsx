import type { ResumeSkillGroup } from '../shared/resume.js';
import { ResumeSection } from './ResumeSection.js';

interface ResumeSkillsProps {
	groups: ResumeSkillGroup[];
}

export function ResumeSkills({ groups }: ResumeSkillsProps) {
	return (
		<ResumeSection title="Skills">
			<dl className="resume-skills">
				{groups.map((group) => (
					<div key={group.label} className="resume-skill-group">
						<dt className="resume-skill-label">{group.label}</dt>
						<dd className="resume-skill-values">{group.skills.join(' · ')}</dd>
					</div>
				))}
			</dl>
		</ResumeSection>
	);
}
