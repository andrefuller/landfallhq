import type { ResumeCompany } from '../shared/resume.js';
import { ResumeSection } from './ResumeSection.js';

interface ResumeExperienceProps {
	companies: ResumeCompany[];
}

export function ResumeExperience({ companies }: ResumeExperienceProps) {
	return (
		<ResumeSection title="Experience">
			<div className="resume-experience-list">
				{companies.map((company) => (
					<article key={company.company} className="resume-company">
						<header className="resume-company-header">
							<h3 className="resume-company-name">{company.company}</h3>
							<span className="resume-company-location">{company.location}</span>
						</header>
						{company.positioning && (
							<p className="resume-company-positioning">{company.positioning}</p>
						)}
						<div className="resume-role-list">
							{company.roles.map((role) => (
								<div key={role.title} className="resume-role">
									<div className="resume-role-header">
										<h4 className="resume-role-title">{role.title}</h4>
										<span className="resume-role-period">{role.period}</span>
									</div>
									<ul className="resume-role-bullets">
										{role.bullets.map((bullet) => (
											<li key={bullet}>{bullet}</li>
										))}
									</ul>
								</div>
							))}
						</div>
					</article>
				))}
			</div>
		</ResumeSection>
	);
}
