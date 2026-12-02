import type { ResumeProject } from '../shared/resume.js';
import { ResumeSection } from './ResumeSection.js';

interface ResumeProjectsProps {
	projects: ResumeProject[];
}

/** Optional: nothing renders when the resume shows no projects. */
export function ResumeProjects({ projects }: ResumeProjectsProps) {
	if (projects.length === 0) return null;
	return (
		<ResumeSection title="Projects">
			<ul className="resume-project-list">
				{projects.map((p) => (
					<li key={p.name} className="resume-project">
						<h3 className="resume-project-name">{p.name}</h3>
						<p className="resume-project-description">{p.description}</p>
					</li>
				))}
			</ul>
		</ResumeSection>
	);
}
